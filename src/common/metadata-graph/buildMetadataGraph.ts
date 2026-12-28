/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { findContentReferences, IContentReferences, INamedReference, ITemplateInclude } from "./contentReferences";
import { LiquidValue } from "./liquidScope";
import { IMetadataGraph, IMetadataGraphEdge, IMetadataGraphNode, ReferenceKind } from "./metadataGraphModel";
import { IMetadataRecord } from "./metadataRecord";
import {
    isChildRecordType,
    METADATA_NODE_TYPES,
    MetadataNodeType,
    MetadataRecordType,
    PARENT_TYPE_BY_CHILD_TYPE
} from "./metadataTypes";
import { runInSlices, Steps } from "./timeSlicing";

export interface IMetadataGraphOptions {
    /** Name to use when the records don't include the website. */
    siteName: string;
    /** Types that couldn't be loaded. References to them aren't reported as missing. */
    unavailableTypes?: ReadonlySet<MetadataRecordType>;
    /** Decides whether nodes of a type have files that can be opened. Defaults to all types. */
    canOpen?: (type: MetadataNodeType) => boolean;
}

export interface IMetadataGraphResult {
    graph: IMetadataGraph;
    /** IDs of the records that each node represents, including localized and child records. */
    recordIdsByNodeId: Map<string, string[]>;
}

const GUID_PATTERN = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi;
const LIQUID_MARKUP_PATTERN = /\{[{%]/;
/** Sites with several languages can start their URLs with one, such as `/en-US/about`. */
const LANGUAGE_PREFIX_PATTERN = /^\/[a-z]{2,3}-[a-z]{2,4}(?=\/|$)/;
/** Number of templates that a value is followed through, when each one includes the next. */
const MAX_INCLUDE_DEPTH = 5;
/** Limits the time that following values takes on very large sites, because each one means reading a template again. */
const MAX_PASSED_VALUE_READS = 2500;

/** Columns that hold page, template, snippet, or script source. */
const CONTENT_COLUMNS = new Set([
    "copy", "summary", "source", "value", "customcss", "customjavascript", "registerstartupscript"
]);

/** Lookups that nearly every record has. Drawing them would hide the references that matter. */
const IGNORED_LOOKUP_COLUMNS = new Set([
    "websiteid", "powerpagesiteid", "publishingstateid", "rootwebpageid", "websitelanguageid",
    "powerpagesitelanguageid", "webpagelanguageid", "contentsnippetlanguageid", "defaultlanguage"
]);

/**
 * Templates that Power Pages provides. A site can use them without having a matching web template.
 * @see https://learn.microsoft.com/power-pages/configure/web-templates#built-in-web-templates
 */
const BUILT_IN_TEMPLATES = new Set([
    "ad", "blogs", "breadcrumbs", "child_link_list_group", "entity_list", "events_upcoming", "forums", "layout_1_column",
    "layout_2_column_wide_left", "layout_2_column_wide_right", "layout_3_column_wide_middle", "page_copy",
    "page_header", "poll", "search", "side_navigation", "snippet", "top_navigation", "weblink_list_group"
]);

/**
 * Makes names comparable. Web templates can also be included by a simplified name, so that
 * `{% include 'page_header' %}` finds the template named "Page Header".
 */
function getNameKey(type: MetadataNodeType, name: string): string {
    const key = name.trim().toLowerCase();
    return `${type}:${type === "webTemplate" ? getTemplateKey(key) : key}`;
}

function getTemplateKey(name: string): string {
    return name.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "_");
}

function collectText(value: unknown): string[] {
    if (typeof value === "string") {
        return [value];
    }
    return value && typeof value === "object" ? Object.values(value).flatMap(collectText) : [];
}

function findIds(value: unknown): string[] {
    return collectText(value).flatMap(text => text.match(GUID_PATTERN) ?? []).map(id => id.toLowerCase());
}

/** An included template, and the record whose choices are followed into it. */
interface IPassedInclude {
    record: IMetadataRecord;
    include: ITemplateInclude;
    /** Templates that lead to this one. */
    parentIds: readonly string[];
}

function joinUrl(...segments: string[]): string {
    return `/${segments.flatMap(segment => segment.split("/")).filter(Boolean).join("/")}`.toLowerCase();
}

/**
 * Gets the path of a URL.
 * @param url URL that starts at the root of the site, or that's relative to a page.
 * @param pageUrl URL of the page that contains it, if there's only one.
 * @returns Path from the root of the site, or undefined when a relative URL can point to different places.
 */
function getUrlPath(url: string, pageUrl: string | undefined): string | undefined {
    let path = url.replace(/^~(?=\/)/, "").replace(/[?#].*$/, "");
    if (!path.startsWith("/")) {
        if (!path || pageUrl === undefined) {
            return undefined;
        }
        const segments = pageUrl.split("/").filter(Boolean);
        for (const segment of path.split("/")) {
            if (segment === "..") {
                segments.pop();
            } else if (segment !== ".") {
                segments.push(segment);
            }
        }
        path = segments.join("/");
    }
    try {
        return joinUrl(decodeURIComponent(path));
    } catch {
        return joinUrl(path);
    }
}

function getReferenceKey({ type, name }: INamedReference): string {
    return `${type}:${name}`;
}

class MetadataGraphBuilder {
    private readonly records = new Map<string, IMetadataRecord>();
    private readonly nodes = new Map<string, IMetadataGraphNode>();
    private readonly edges = new Map<string, IMetadataGraphEdge>();
    private readonly nodeIdByRecordId = new Map<string, string>();
    private readonly nodeIdByName = new Map<string, string>();
    /** Cloud flows by the ID in their URL, which isn't the ID of their record: `/_api/cloudflow/v1.0/trigger/<ID>`. */
    private readonly recordIdByFlowId = new Map<string, string>();
    /** Pages and web files by their path. */
    private readonly recordIdByUrl = new Map<string, string>();
    private readonly unknownNamesByTemplateId = new Map<string, ReadonlySet<string>>();
    private readonly referencesByContent = new Map<string, Map<string, IContentReferences>>();
    private readonly passedIncludes: IPassedInclude[] = [];
    private readonly websiteId: string | undefined;
    private passedValueReadCount = 0;

    constructor(records: readonly IMetadataRecord[], private readonly options: IMetadataGraphOptions) {
        records.forEach(record => this.records.set(record.id, record));
        this.websiteId = records.find(record => record.type === "website")?.id;
    }

    public *build(): Steps<IMetadataGraphResult> {
        yield* this.addNodes();
        yield* this.indexUrls();
        for (const record of this.records.values()) {
            yield* this.addReferences(record);
        }
        // The list grows while it's read. Templates that records include directly come first.
        for (const passedInclude of this.passedIncludes) {
            if (this.passedValueReadCount >= MAX_PASSED_VALUE_READS) {
                break;
            }
            yield* this.addPassedReferences(passedInclude);
        }

        const recordIdsByNodeId = new Map<string, string[]>();
        this.nodeIdByRecordId.forEach((nodeId, recordId) => {
            const recordIds = recordIdsByNodeId.get(nodeId);
            if (recordIds) {
                recordIds.push(recordId);
            } else {
                recordIdsByNodeId.set(nodeId, [recordId]);
            }
        });

        const website = this.records.get(this.websiteId ?? "");
        const nodes = [...this.nodes.values()].sort((first, second) =>
            METADATA_NODE_TYPES.indexOf(first.type) - METADATA_NODE_TYPES.indexOf(second.type)
            || first.name.localeCompare(second.name)
            || first.id.localeCompare(second.id));

        return {
            graph: { siteName: website?.name ?? this.options.siteName, nodes, edges: [...this.edges.values()] },
            recordIdsByNodeId
        };
    }

    private *addNodes(): Steps<void> {
        const childRecords: IMetadataRecord[] = [];
        for (const record of this.records.values()) {
            yield;
            const rootPageId = this.getRootPageId(record);
            if (rootPageId || isChildRecordType(record.type)) {
                childRecords.push(record);
                continue;
            }

            const nameKey = getNameKey(record.type, record.name);
            const sameNameId = this.nodeIdByName.get(nameKey);
            if (record.type === "contentSnippet" && sameNameId) {
                // Liquid refers to a snippet by name, so its translations are one item.
                this.nodeIdByRecordId.set(record.id, sameNameId);
                continue;
            }

            this.addNode({ id: record.id, type: record.type, name: record.name, missing: false });
            this.nodeIdByRecordId.set(record.id, record.id);
            findIds(record.fields.flowapiurl).forEach(flowId => this.recordIdByFlowId.set(flowId, record.id));
            if (!sameNameId) {
                this.nodeIdByName.set(nameKey, record.id);
            }
        }

        for (const record of childRecords) {
            yield;
            const parentId = this.getRootPageId(record) ?? this.getParentId(record);
            const parentNodeId = parentId && this.nodeIdByRecordId.get(parentId);
            if (parentNodeId) {
                this.nodeIdByRecordId.set(record.id, parentNodeId);
            } else {
                this.addNode({ id: record.id, type: "other", name: record.name, missing: false });
                this.nodeIdByRecordId.set(record.id, record.id);
            }
        }
    }

    private addNode(node: Omit<IMetadataGraphNode, "canOpen">): void {
        const canOpen = !node.missing && (this.options.canOpen?.(node.type) ?? true);
        this.nodes.set(node.id, { ...node, canOpen });
    }

    /** Gets the language-neutral page that a localized page belongs to. */
    private getRootPageId(record: IMetadataRecord): string | undefined {
        const rootPageId = record.type === "webPage" ? findIds(record.fields.rootwebpageid)[0] : undefined;
        return rootPageId !== record.id && this.records.get(rootPageId ?? "")?.type === "webPage" ? rootPageId : undefined;
    }

    private getParentId(record: IMetadataRecord): string | undefined {
        if (!isChildRecordType(record.type)) {
            return undefined;
        }
        const parentType = PARENT_TYPE_BY_CHILD_TYPE[record.type];
        return findIds(record.fields).find(id => this.records.get(id)?.type === parentType);
    }

    private *indexUrls(): Steps<void> {
        for (const record of this.records.values()) {
            yield;
            if (record.type === "webPage" && !this.getRootPageId(record)) {
                this.addUrl(record, this.getPageUrl(record.id));
            }
        }
        for (const record of this.records.values()) {
            yield;
            const partialUrl = record.type === "webFile" ? record.fields.partialurl : undefined;
            if (typeof partialUrl === "string") {
                const parentUrl = this.getPageUrl(findIds(record.fields.parentpageid)[0]);
                this.addUrl(record, joinUrl(parentUrl, partialUrl));
            }
        }
    }

    private addUrl(record: IMetadataRecord, url: string): void {
        this.recordIdByUrl.set(url, record.id);
        const node = this.nodes.get(record.id);
        if (node && this.isUrlComplete(record)) {
            node.url = url;
        }
    }

    /** Checks whether a page or web file, and every page above it, is available and has its part of the URL. */
    private isUrlComplete(record: IMetadataRecord): boolean {
        const visitedIds = new Set<string>();
        for (let current: IMetadataRecord | undefined = record; current; ) {
            if (visitedIds.has(current.id) || current.fields.partialurl === undefined) {
                return false;
            }
            visitedIds.add(current.id);
            const parentId: string | undefined = findIds(current.fields.parentpageid)[0];
            if (!parentId) {
                return true;
            }
            current = this.records.get(parentId);
        }
        return false;
    }

    private getPageUrl(pageId: string | undefined, visitedIds = new Set<string>()): string {
        const page = pageId ? this.records.get(pageId) : undefined;
        if (!page || visitedIds.has(page.id)) {
            return "/";
        }
        visitedIds.add(page.id);
        return joinUrl(
            this.getPageUrl(findIds(page.fields.parentpageid)[0], visitedIds),
            String(page.fields.partialurl ?? "")
        );
    }

    private *addReferences(record: IMetadataRecord): Steps<void> {
        yield;
        for (const [column, value] of Object.entries(record.fields)) {
            if (!CONTENT_COLUMNS.has(column) && !IGNORED_LOOKUP_COLUMNS.has(column)) {
                findIds(value).forEach(id => this.addReferenceById(record, id, "configuration", column));
            }
        }

        if (this.websiteId && record.type === "webPage" && !this.getRootPageId(record) && !findIds(record.fields.parentpageid).length) {
            this.addReferenceById(record, this.websiteId, "configuration", "websiteid");
        }

        for (const content of this.getContents(record)) {
            const references = yield* this.getContentReferences(content);
            this.addContentReferences(record, references);
            findIds(references.activeText).forEach(id =>
                this.addReferenceById(record, this.recordIdByFlowId.get(id) ?? id, "content", "id"));
            references.includes.forEach(include => this.passedIncludes.push({ record, include, parentIds: [] }));
        }
    }

    /** Gets all the text of a record that can contain Liquid, HTML, CSS, or JavaScript. */
    private getContents(record: IMetadataRecord): string[] {
        const contents = [...record.contents];
        for (const [column, value] of Object.entries(record.fields)) {
            if (record.type === "siteSetting" && column === "value") {
                // Setting values can be secrets, so nothing in the graph is derived from them.
                continue;
            }
            const texts = collectText(value);
            if (CONTENT_COLUMNS.has(column) || texts.some(text => LIQUID_MARKUP_PATTERN.test(text))) {
                contents.push(...texts);
            }
        }
        return contents;
    }

    /** Finds the references in content. Keeps the result, because templates can be included many times. */
    private *getContentReferences(content: string, variables?: ReadonlyMap<string, readonly LiquidValue[]>): Steps<IContentReferences> {
        const key = JSON.stringify([...variables ?? []]);
        const resultsByVariables = this.referencesByContent.get(content) ?? new Map<string, IContentReferences>();
        let references = resultsByVariables.get(key);
        if (!references) {
            references = yield* findContentReferences(content, variables);
            this.passedValueReadCount += variables ? 1 : 0;
            this.referencesByContent.set(content, resultsByVariables.set(key, references));
        }
        return references;
    }

    private addContentReferences(record: IMetadataRecord, { named, urls }: Pick<IContentReferences, "named" | "urls">): void {
        named.forEach(reference => this.addNamedReference(record, reference));
        const pageUrl = record.type === "webPage" ? this.getPageUrl(this.getRootPageId(record) ?? record.id) : undefined;
        for (const url of urls) {
            const path = getUrlPath(url, pageUrl);
            const targetId = path && (this.recordIdByUrl.get(path)
                ?? this.recordIdByUrl.get(joinUrl(path.replace(LANGUAGE_PREFIX_PATTERN, ""))));
            if (targetId) {
                this.addReferenceById(record, targetId, "content", "url");
            }
        }
    }

    /**
     * Connects a record to the items that it chooses for an included template. For example, a page that has
     * `{% include 'Card' title: 'Hours' %}` refers to the snippet "Hours" when the template Card has `{{ snippets[title] }}`.
     */
    private *addPassedReferences({ record, include, parentIds }: IPassedInclude): Steps<void> {
        const template = this.findTemplate(include.template);
        if (!template || parentIds.includes(template.id) || parentIds.length === MAX_INCLUDE_DEPTH) {
            return;
        }
        const unknownNames = yield* this.getUnknownNames(template);
        const variables = new Map([...include.variables].filter(([name]) => unknownNames.has(name)));
        if (!variables.size) {
            return;
        }

        for (const content of this.getContents(template)) {
            // What the template refers to by itself isn't the record's choice.
            const own = yield* this.getContentReferences(content);
            const ownNames = new Set(own.named.map(getReferenceKey));
            const all = yield* this.getContentReferences(content, variables);
            this.addContentReferences(record, {
                named: all.named.filter(reference => !ownNames.has(getReferenceKey(reference))),
                urls: all.urls.filter(url => !own.urls.includes(url))
            });
            for (const inner of all.includes) {
                const ownVariables = own.includes.find(candidate => candidate.template === inner.template)?.variables;
                const isPassed = ([name, values]: [string, readonly LiquidValue[]]) =>
                    JSON.stringify(values) !== JSON.stringify(ownVariables?.get(name));
                this.passedIncludes.push({
                    record,
                    include: { ...inner, variables: new Map([...inner.variables].filter(isPassed)) },
                    parentIds: [...parentIds, template.id]
                });
            }
        }
    }

    private findTemplate(name: string): IMetadataRecord | undefined {
        const id = this.nodeIdByRecordId.get(name.trim().toLowerCase()) ?? this.nodeIdByName.get(getNameKey("webTemplate", name));
        const record = this.records.get(id ?? "");
        return record?.type === "webTemplate" ? record : undefined;
    }

    /** Gets the variables that an including template can provide to a template or to the templates that it includes. */
    private *getUnknownNames(template: IMetadataRecord): Steps<ReadonlySet<string>> {
        let unknownNames = this.unknownNamesByTemplateId.get(template.id);
        if (!unknownNames) {
            const templates = new Set([template]);
            const names = new Set<string>();
            // The set grows while it's read, until every template that can be reached is in it.
            for (const reached of templates) {
                for (const content of this.getContents(reached)) {
                    const references = yield* this.getContentReferences(content);
                    references.unknownNames.forEach(name => names.add(name));
                    references.includes.forEach(include => {
                        const included = this.findTemplate(include.template);
                        if (included) {
                            templates.add(included);
                        }
                    });
                }
            }
            unknownNames = names;
            this.unknownNamesByTemplateId.set(template.id, unknownNames);
        }
        return unknownNames;
    }

    private addNamedReference(record: IMetadataRecord, reference: INamedReference): void {
        const { type, name, via, certain } = reference;
        const nameKey = getNameKey(type, name);
        let targetId = this.nodeIdByRecordId.get(name.trim().toLowerCase()) ?? this.nodeIdByName.get(nameKey);
        if (!targetId) {
            const isBuiltIn = type === "webTemplate" && BUILT_IN_TEMPLATES.has(getTemplateKey(name));
            if (!certain || !name.trim() || isBuiltIn || this.options.unavailableTypes?.has(type)) {
                return;
            }
            targetId = `missing:${nameKey}`;
            this.addNode({ id: targetId, type, name: name.trim(), missing: true });
            this.nodeIdByName.set(nameKey, targetId);
        }
        this.addEdge(this.nodeIdByRecordId.get(record.id), targetId, "content", via);
    }

    private addReferenceById(record: IMetadataRecord, targetId: string, kind: ReferenceKind, via: string): void {
        this.addEdge(this.nodeIdByRecordId.get(record.id), this.nodeIdByRecordId.get(targetId), kind, via);
    }

    private addEdge(source: string | undefined, target: string | undefined, kind: ReferenceKind, via: string): void {
        if (!source || !target || source === target) {
            return;
        }
        const key = `${source}|${target}|${kind}`;
        const edge = this.edges.get(key);
        if (!edge) {
            this.edges.set(key, { source, target, kind, via: [via] });
        } else if (!edge.via.includes(via)) {
            edge.via.push(via);
        }
    }
}

/**
 * Builds a graph of a site's metadata. The graph contains names, URLs, and references only. Other column values, such
 * as site setting values, are never copied into it. Large sites take a while, so other work can run in between.
 * @param records Metadata records of one site.
 * @param options Site name and host-specific behavior.
 * @returns The graph, and the records that each node represents.
 */
export async function buildMetadataGraph(
    records: readonly IMetadataRecord[],
    options: IMetadataGraphOptions
): Promise<IMetadataGraphResult> {
    return await runInSlices(new MetadataGraphBuilder(records, options).build()) as IMetadataGraphResult;
}
