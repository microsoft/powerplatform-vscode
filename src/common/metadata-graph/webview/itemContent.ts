/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { IMetadataGraphNode } from "../metadataGraphModel";
import type { IMetadataGraphStrings } from "../metadataGraphStrings";
import { MetadataNodeType } from "../metadataTypes";
import { EMPTY_GRAPH, IRelatedItem, ReferenceEnd, SiteItems } from "../siteItems";
import { iconButton } from "./controls";
import { button, format, html, svg } from "./dom";

export interface IItemActions {
    /** Selects an item from outside a view, and moves the view to it. */
    goTo(nodeId: string): void;
    openFile(nodeId: string, shouldChoose: boolean): void;
    openReference(source: string, target: string): void;
}

/** Number of items of each type to name in a tooltip. */
const MAX_TOOLTIP_NAMES = 3;

/** Columns that say no more than the types of the two items. For example, a page refers to its page template. */
const OBVIOUS_COLUMNS: ReadonlySet<string> = new Set([
    "pageid", "pagetemplateid", "webtemplateid", "webpageid", "websiteid", "entityform", "webform", "entitylist"
]);
/** Columns that connect items and their web roles, such as `entitypermission_webrole`. */
const WEB_ROLE_COLUMN_PATTERN = /webrole$/;

/**
 * Creates the parts that describe items, so that every view shows them in the same way.
 */
export class ItemContent {
    public site = new SiteItems(EMPTY_GRAPH);

    constructor(public readonly strings: IMetadataGraphStrings, public readonly actions: IItemActions) { }

    public getTypeName(node: IMetadataGraphNode): string {
        const typeName = this.strings.typeNames[node.type];
        return node.missing ? format(this.strings.typeNotFound, typeName) : typeName;
    }

    /** Describes an item for screen readers. */
    public describe(node: IMetadataGraphNode): string {
        const { outgoing, incoming } = this.site.getCounts(node.id);
        return format(this.strings.nodeLabel, node.name, this.getTypeName(node), outgoing, incoming);
    }

    /** Creates the icon of a type. The type's name has to be nearby, because screen readers skip the icon. */
    public createGlyph(type: MetadataNodeType): SVGSVGElement {
        return svg("svg", { class: `glyph type-${type}`, viewBox: "0 0 32 32", "aria-hidden": "true" },
            svg("use", { href: `#icon-${type}` }));
    }

    /** Creates the labels of an item that needs attention. */
    public createBadges({ missing, unreferenced }: IMetadataGraphNode): Node[] {
        return [
            ...missing ? [html("span", { class: "badge missing" }, this.strings.notFound)] : [],
            ...unreferenced ? [html("span", { class: "badge" }, this.strings.unreferenced)] : []
        ];
    }

    /** Creates the address of an item, and what's wrong with it. */
    public createNotes(node: IMetadataGraphNode): HTMLElement[] {
        return [
            ...node.url ? [html("p", { class: "url" }, format(this.strings.url, node.url))] : [],
            ...node.missing ? [html("p", { class: "note" }, this.strings.notFoundDescription)] : [],
            ...node.unreferenced ? [html("p", { class: "note" }, this.strings.unreferencedDescription)] : []
        ];
    }

    public createFileButtons({ id, canOpen }: IMetadataGraphNode): HTMLElement[] {
        return canOpen
            ? [
                button(this.strings.openFile, () => this.actions.openFile(id, false), { class: "primary", "data-focus-key": "open-file" }),
                iconButton("files", this.strings.chooseFile, () => this.actions.openFile(id, true), { "data-focus-key": "choose-file" })
            ]
            : [];
    }

    /**
     * Creates the row of an item that's connected to another one.
     * @param item Connected item.
     * @param nodeId Item that it's connected to.
     * @param ownEnd End of the reference that the other item is at.
     * @param focusKey Prefix of the keys that identify the controls after the row is replaced.
     * @param options Whether a heading above the row has the item's type, and whether the row says how the item is used.
     */
    public createRow(
        item: IRelatedItem, nodeId: string, ownEnd: ReferenceEnd, focusKey: string, { isInGroup, hasLabels }: { isInGroup: boolean; hasLabels: boolean }
    ): HTMLElement {
        const { node, location } = item;
        const [source, target] = ownEnd === "source" ? [nodeId, node.id] : [node.id, nodeId];
        const row = this.createItemRow(node, `${focusKey}-${node.id}`, !isInGroup, ...hasLabels ? this.createLabels(item) : []);
        if (location) {
            row.append(this.createLocation(location.text, source, target, focusKey));
        }
        return row;
    }

    /** Describes how the lookup columns of an item use another one, unless that's clear from the items' types. */
    public createLabels({ columns }: IRelatedItem): HTMLElement[] {
        return getMeaningfulColumns(columns).map(column => {
            const label = (this.strings.relationships as Readonly<Record<string, string | undefined>>)[column];
            return html("span", { class: "relationship" }, label ?? html("code", {}, column));
        });
    }

    /** Checks whether items are all used in the same way, so that a heading can say it once. */
    public haveSameLabels(items: readonly IRelatedItem[]): boolean {
        const [first, ...others] = items.map(({ columns }) => getMeaningfulColumns(columns).join());
        return others.length > 0 && first !== "" && others.every(columns => columns === first);
    }

    /** Creates a row with an item's name, and more about it below the name. */
    public createItemRow(node: IMetadataGraphNode, focusKey: string, hasGlyph: boolean, ...labels: Node[]): HTMLElement {
        const name = button("", () => this.actions.goTo(node.id), { class: "item-button", "data-node-id": node.id, "data-focus-key": focusKey });
        name.append(
            ...hasGlyph ? [this.createGlyph(node.type)] : [],
            html("span", { class: "item-text" },
                html("span", { class: "item-name" }, node.name),
                ...hasGlyph ? [" ", html("span", { class: "visually-hidden" }, this.strings.typeNames[node.type])] : [],
                ...labels.flatMap(label => [" ", label])),
            ...this.createBadges(node));
        return html("li", { class: "item-row" }, name);
    }

    /** Creates a button that shows more of a long list. */
    public createMoreButton(direction: "previous" | "next", itemCount: number, onClick: () => void, focusKey?: string): HTMLElement {
        return html("p", { class: "more-items" },
            button(direction === "next" ? this.strings.showMore : this.strings.showPrevious, onClick, { class: "link", "data-focus-key": focusKey }), " ",
            html("span", { class: "secondary" }, format(this.strings.itemsLeft, itemCount)));
    }

    /**
     * Describes an item. Everything in a tooltip is also in the details panel, which doesn't need a pointer.
     */
    public createTooltip(nodeId: string): Node[] {
        const node = this.site.get(nodeId);
        if (!node) {
            return [];
        }
        return [
            html("p", { class: "tooltip-name" }, this.createGlyph(node.type), html("span", {}, node.name)),
            html("p", { class: "secondary" }, this.getTypeName(node)),
            ...this.createNotes(node),
            ...this.createTooltipReferences(this.site.getRelatedItems(nodeId, "target"), this.strings.referencedBy),
            ...this.createTooltipReferences(this.site.getRelatedItems(nodeId, "source"), this.strings.references),
            ...this.createTooltipReferences(this.site.getMentions(nodeId), this.strings.mentionedIn)
        ];
    }

    private createTooltipReferences(items: readonly IRelatedItem[], heading: string): Node[] {
        const rows = [...groupByType(items)].map(([type, typeItems]) => {
            const shownNames = typeItems.slice(0, MAX_TOOLTIP_NAMES).map(({ node }) => node.name).join(", ");
            const moreCount = typeItems.length - MAX_TOOLTIP_NAMES;
            return html("li", {}, format(this.strings.typeWithNames, this.strings.typeNames[type],
                moreCount > 0 ? format(this.strings.moreNames, shownNames, moreCount) : shownNames));
        });
        return rows.length
            ? [html("p", { class: "tooltip-heading" }, format(heading, items.length)), html("ul", {}, ...rows)]
            : [];
    }

    /**
     * Shows the code that makes a reference. The code opens the file that it's in, if there is one.
     */
    private createLocation(text: string, source: string, target: string, focusKey: string): HTMLElement {
        const code = html("code", {}, text);
        if (!this.site.get(source)?.canOpen) {
            return html("div", { class: "location" }, code);
        }
        const label = format(this.strings.openReference, text);
        const element = button("", () => this.actions.openReference(source, target),
            { class: "location", "aria-label": label, "data-focus-key": `${focusKey}-location-${source}-${target}` });
        element.append(code);
        return element;
    }
}

function getMeaningfulColumns(columns: readonly string[]): string[] {
    return columns.filter(column => !OBVIOUS_COLUMNS.has(column) && !WEB_ROLE_COLUMN_PATTERN.test(column));
}

/** Groups items by type, in the order that the types first appear. */
export function groupByType<T extends { node: IMetadataGraphNode }>(items: readonly T[]): Map<MetadataNodeType, T[]> {
    const groups = new Map<MetadataNodeType, T[]>();
    for (const item of items) {
        const group = groups.get(item.node.type);
        if (group) {
            group.push(item);
        } else {
            groups.set(item.node.type, [item]);
        }
    }
    return groups;
}
