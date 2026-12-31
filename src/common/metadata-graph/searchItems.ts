/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { IMetadataGraphNode } from "./metadataGraphModel";

/** Characters that separate the words of a name, such as `Header/Logo` and `course-badges.js`. */
const WORD_START_PATTERN = /[\s/._-]/;

/**
 * Finds items by name. Names that start with the text come first, then names with a word that starts with it.
 * @param nodes Items to search, in the order to use for equally good matches.
 * @param query Text to find. Uppercase and lowercase letters are the same.
 */
export function searchItems(nodes: readonly IMetadataGraphNode[], query: string): IMetadataGraphNode[] {
    const text = query.trim().toLocaleLowerCase();
    if (!text) {
        return [];
    }
    const groups: IMetadataGraphNode[][] = [[], [], [], []];
    for (const node of nodes) {
        const name = node.name.toLocaleLowerCase();
        const index = name.indexOf(text);
        if (index < 0) {
            continue;
        }
        const startsWord = index === 0 || WORD_START_PATTERN.test(name.charAt(index - 1));
        groups[name === text ? 0 : index === 0 ? 1 : startsWord ? 2 : 3].push(node);
    }
    return groups.flat();
}
