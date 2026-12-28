/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import type { IMetadataGraphStrings } from "./metadataGraphStrings";

export interface IMetadataGraphHtmlOptions {
    /** BCP 47 language tag of the localized strings. */
    language: string;
    cspSource: string;
    nonce: string;
    scriptUri: string;
    styleUri: string;
    strings: IMetadataGraphStrings;
}

/**
 * Builds the page that hosts the metadata graph. Strings are embedded as inert JSON, with `<` escaped so
 * that a translation can't close the script element.
 * @param options Localized strings and webview resource locations.
 * @returns HTML document.
 */
export function getMetadataGraphHtml(options: IMetadataGraphHtmlOptions): string {
    const { language, cspSource, nonce, scriptUri, styleUri, strings } = options;
    return `<!DOCTYPE html>
<html lang="${language}">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource}; script-src 'nonce-${nonce}';">
    <link rel="stylesheet" href="${styleUri}">
    <title>${strings.title.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</title>
</head>
<body>
    <script id="metadata-graph-strings" type="application/json">${JSON.stringify(strings).replace(/</g, "\\u003c")}</script>
    <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}
