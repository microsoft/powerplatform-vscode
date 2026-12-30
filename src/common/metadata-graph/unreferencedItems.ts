/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { MetadataNodeType } from "./metadataTypes";

/**
 * Types that only have an effect when something refers to them. Pages have their own address, and Power Pages reads
 * site settings, roles, and permissions by itself, so those types aren't checked. Other code can use markers, link
 * sets, and server logic in ways that metadata doesn't show.
 */
export const REFERENCED_TYPES: readonly MetadataNodeType[] = [
    "pageTemplate", "webTemplate", "contentSnippet", "webFile", "basicForm", "advancedForm", "list"
];

/**
 * Names that Power Pages looks for by itself. They come with the site templates, and nothing in a site refers to them.
 * See https://learn.microsoft.com/power-pages/configure/customize-content-snippets
 */
const BUILT_IN_NAMES: Partial<Record<MetadataNodeType, ReadonlySet<string>>> = {
    webTemplate: new Set(["faceted search - main template", "power virtual agents"]),
    contentSnippet: new Set([
        "browser title suffix", "chat widget code", "footer", "header", "mobile header", "portal generic error",
        "profile form legend", "tracking code"
    ]),
    webFile: new Set([
        "bootstrap.min.css", "favicon.ico", "index.html", "portalbasictheme.css", "pwamanifest.json", "robots.txt", "theme.css"
    ])
};

/** Power Pages has hundreds of snippets for its own pages, and their names start with the feature that they belong to. */
const BUILT_IN_SNIPPET_PATTERN = new RegExp(`^(?:${[
    "(?:account|cases|entitylist|forums|head|header|home|login|polls|profile|search)/",
    "(?:blogs?|forum|help desk|ideas?)\\b",
    "(?:categor(?:y|ies)|knowledge management) - ",
    "home .*heading$",
    "navbar (?:left|right)$",
    "page (?:children|modified on|published on|related)\\b",
    "social share widget code\\b"
].join("|")})`);

/**
 * Checks whether Power Pages uses an item by itself because of its name.
 */
export function isBuiltInName(type: MetadataNodeType, name: string): boolean {
    const key = name.trim().toLowerCase();
    return BUILT_IN_NAMES[type]?.has(key) === true || (type === "contentSnippet" && BUILT_IN_SNIPPET_PATTERN.test(key));
}
