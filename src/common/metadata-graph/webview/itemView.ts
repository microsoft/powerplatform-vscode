/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

export interface IItemViewCallbacks {
    /** Called to select an item and open its file, with a double-click, Ctrl+click, Cmd+click, or Enter. */
    onActivate(nodeId: string): void;
    /** Called to select an item, with a click or Space. */
    onSelect(nodeId: string): void;
    onClearSelection(): void;
    onExpansionChanged?(): void;
}

/**
 * A drawing of the site's items that people can move through, zoom, and select from.
 */
export interface IItemView {
    readonly element: Element;
    /** The item that's the tab stop. */
    readonly activeElement: HTMLElement | SVGElement | undefined;
    /** Moves the view to an item. */
    reveal(nodeId: string): void;
    zoomIn(): void;
    zoomOut(): void;
    fit(): void;
}

/**
 * Creates a handler that tells apart clicks that select an item from clicks that also open its file.
 * @param callbacks Actions to run.
 * @returns Handler for a click on an item, or on an empty area when there's no node ID.
 */
export function createClickHandler(
    { onActivate, onSelect, onClearSelection }: Pick<IItemViewCallbacks, "onActivate" | "onSelect" | "onClearSelection">
): (event: MouseEvent, nodeId: string | undefined) => void {
    let clickedId: string | undefined;
    return (event, nodeId) => {
        if (event.detail > 1) {
            // Selecting an item can move it, so the second click might be on a different item than the first one.
            if (event.detail === 2 && clickedId) {
                onActivate(clickedId);
            }
            return;
        }
        const shouldOpen = event.ctrlKey || event.metaKey;
        clickedId = shouldOpen ? undefined : nodeId;
        if (!nodeId) {
            onClearSelection();
        } else if (shouldOpen) {
            onActivate(nodeId);
        } else {
            onSelect(nodeId);
        }
    };
}
