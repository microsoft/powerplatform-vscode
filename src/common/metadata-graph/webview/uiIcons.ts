/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { svg } from "./dom";

/**
 * Shapes of the icons on buttons, in a 16 by 16 box. They're drawn with lines that have the color of the text.
 */
const ICON_PATHS = {
    back: "M13 8H3.5M7.5 3.5 3 8l4.5 4.5",
    forward: "M3 8h9.5M8.5 3.5 13 8l-4.5 4.5",
    search: "M10.5 10.5 14 14M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9Z",
    connections: "M1.5 3h3v3h-3zM1.5 10h3v3h-3zM11.5 6.5h3v3h-3zM4.5 4.5h2.25v7H4.5M6.75 8h4.75",
    hierarchy: "M2 2.5h4v3H2zM9.5 6.5h4.5v3H9.5zM9.5 11.5h4.5v3H9.5zM4 5.5V13h5.5M4 8h5.5",
    graph: "M8 6.25a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM3.5 13.75a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM12.5 13.75a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM7 6 4.6 10M9 6l2.4 4M5.5 11.75h5",
    list: "M2 3.5h12M2 8h12M2 12.5h12",
    filter: "M2 3h12L9.5 8.5V13l-3 1V8.5z",
    follow: "M8 12.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9ZM8 1v2.5M8 12.5V15M1 8h2.5M12.5 8H15M8 8h.01",
    refresh: "M13.5 8a5.5 5.5 0 1 1-1.7-4M13.5 1.5V4.5h-3",
    help: "M8 14.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13ZM6 6.2c.1-1.2.9-1.9 2-1.9 1.2 0 2 .7 2 1.8 0 1.5-2 1.5-2 3.1M8 11.6h.01",
    close: "M3.5 3.5l9 9M12.5 3.5l-9 9",
    expandAll: "M4.5 6.5 8 3l3.5 3.5M4.5 9.5 8 13l3.5-3.5",
    collapseAll: "M4.5 3 8 6.5 11.5 3M4.5 13 8 9.5l3.5 3.5",
    lines: "M2 12.5C7 12.5 9 3.5 14 3.5M2 3.5c5 0 7 9 12 9",
    zoomIn: "M8 3v10M3 8h10",
    zoomOut: "M3 8h10",
    fit: "M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10",
    panLeft: "M10 3.5 5.5 8l4.5 4.5",
    panRight: "M6 3.5 10.5 8 6 12.5",
    panUp: "M3.5 10 8 5.5l4.5 4.5",
    panDown: "M3.5 6 8 10.5 12.5 6",
    file: "M4 1.5h5l3.5 3.5v9.5H4zM9 1.5V5h3.5",
    files: "M5.5 3.5V1.5h5L13.5 4.5v7h-2.5M2.5 4.5h5l3 3v7h-8zM7.5 4.5v3h3",
    sortUp: "M4.5 9.5 8 6l3.5 3.5",
    sortDown: "M4.5 6.5 8 10l3.5-3.5"
};

export type UiIcon = keyof typeof ICON_PATHS;

/**
 * Creates the icon of a button. Its meaning is in the button's name, so screen readers skip it.
 */
export function icon(name: UiIcon): SVGSVGElement {
    return svg("svg", { class: "ui-icon", viewBox: "0 0 16 16", "aria-hidden": "true" }, svg("path", { d: ICON_PATHS[name] }));
}
