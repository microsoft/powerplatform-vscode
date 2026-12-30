/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { IGraphElements } from "./graphFilter";
import { MetadataNodeType } from "./metadataTypes";

/** Items that show other items to visitors, so a change to what they use can change a page. */
const VISIBLE_TYPES: ReadonlySet<MetadataNodeType> = new Set<MetadataNodeType>([
    "pageTemplate", "webTemplate", "contentSnippet", "webFile", "basicForm", "advancedForm", "advancedFormStep", "list",
    "webLinkSet", "serverLogic"
]);

export interface IAffectedPage {
    pageId: string;
    /** Item that the page uses, when the page only reaches the changed item through others. */
    throughId?: string;
}

export interface IAffectedPages {
    pages: IAffectedPage[];
    /** True when the site's header or footer uses the item, so most other pages show it too. */
    isInHeaderOrFooter: boolean;
}

/**
 * Finds the pages that can look different when an item changes: pages that use the item, and pages that use it through
 * their page template, web templates, snippets, or forms.
 * @param graph All items and references of the site.
 * @param nodeId Item that changes.
 * @returns The closest pages first, or undefined for items that pages don't show, such as roles and other pages.
 */
export function findAffectedPages({ nodes, edges }: IGraphElements, nodeId: string): IAffectedPages | undefined {
    const types = new Map(nodes.map(node => [node.id, node.type]));
    const type = types.get(nodeId);
    if (!type || !VISIBLE_TYPES.has(type)) {
        return undefined;
    }
    const sourcesByTarget = new Map<string, string[]>();
    for (const { source, target } of edges) {
        const sources = sourcesByTarget.get(target);
        if (sources) {
            sources.push(source);
        } else {
            sourcesByTarget.set(target, [source]);
        }
    }

    const pages = new Map<string, IAffectedPage>();
    const reachedIds = new Set([nodeId]);
    let isInHeaderOrFooter = false;
    // The set grows while it's read, so closer items come first.
    for (const reachedId of reachedIds) {
        for (const sourceId of sourcesByTarget.get(reachedId) ?? []) {
            const sourceType = types.get(sourceId);
            if (sourceType === "webPage") {
                if (!pages.has(sourceId)) {
                    pages.set(sourceId, { pageId: sourceId, throughId: reachedId === nodeId ? undefined : reachedId });
                }
            } else if (sourceType === "website") {
                isInHeaderOrFooter = isInHeaderOrFooter || types.get(reachedId) === "webTemplate";
            } else if (sourceType && VISIBLE_TYPES.has(sourceType)) {
                reachedIds.add(sourceId);
            }
        }
    }
    return { pages: [...pages.values()], isInHeaderOrFooter };
}
