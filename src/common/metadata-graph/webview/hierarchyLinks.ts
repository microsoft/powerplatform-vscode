/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { ReferenceKind } from "../metadataGraphModel";
import { svg } from "./dom";

export interface IHierarchyLink {
    /** Card of the item that holds the reference. */
    source: HTMLElement;
    /** Card of the item that it refers to. */
    target: HTMLElement;
    kind: ReferenceKind;
    isHighlighted: boolean;
}

interface IBox {
    left: number;
    right: number;
    middle: number;
}

const ARROW_LENGTH = 7;
const ARROW_WIDTH = 4;
/** How far a line between two cards in the same column goes to the side. */
const MIN_BULGE = 24;
const MAX_BULGE = 90;
const BULGE_RATIO = 0.15;

/**
 * Draws references that the tree doesn't show as curved lines between cards. The lines are decorative for
 * screen readers, because the details panel lists the same references.
 */
export class HierarchyLinks {
    // Not inside the element that's zoomed, so that lines keep their width, like the lines in the graph.
    public readonly element = svg("svg", { class: "connections", "aria-hidden": "true", width: 1, height: 1 });

    /**
     * @param container Element that scrolls. The lines are positioned from its top-left corner.
     */
    constructor(private readonly container: HTMLElement) { }

    public draw(links: readonly IHierarchyLink[]): void {
        const { left, top } = this.container.getBoundingClientRect();
        const offsetX = this.container.scrollLeft - left - this.container.clientLeft;
        const offsetY = this.container.scrollTop - top - this.container.clientTop;
        const boxes = new Map<HTMLElement, IBox>();
        const getBox = (card: HTMLElement): IBox => {
            let box = boxes.get(card);
            if (!box) {
                const rect = card.getBoundingClientRect();
                box = { left: rect.left + offsetX, right: rect.right + offsetX, middle: rect.top + rect.height / 2 + offsetY };
                boxes.set(card, box);
            }
            return box;
        };
        // Highlighted lines are last, so that they're on top.
        const sortedLinks = [...links].sort((first, second) => Number(first.isHighlighted) - Number(second.isHighlighted));
        this.element.replaceChildren(...sortedLinks.map(link => createLine(link, getBox(link.source), getBox(link.target))));
    }
}

function createLine({ kind, isHighlighted }: IHierarchyLink, source: IBox, target: IBox): SVGGElement {
    const isToRight = target.left > source.right;
    const isToLeft = target.right < source.left;
    const startX = isToLeft ? source.left : source.right;
    const endX = isToRight ? target.left : target.right;
    // The arrow points left when the line comes from the right, and right when it comes from the left.
    const side = isToRight ? -1 : 1;
    const lineEndX = endX + side * ARROW_LENGTH;
    const distance = isToRight || isToLeft
        ? Math.max(MIN_BULGE, Math.abs(lineEndX - startX) / 2)
        : Math.min(MAX_BULGE, MIN_BULGE + Math.abs(target.middle - source.middle) * BULGE_RATIO);
    const farX = Math.max(startX, lineEndX) + distance;
    const [startControlX, endControlX] = isToRight
        ? [startX + distance, lineEndX - distance]
        : isToLeft ? [startX - distance, lineEndX + distance] : [farX, farX];
    return svg("g", { class: `connection${isHighlighted ? " highlighted" : ""}` },
        svg("path", {
            class: `edge ${kind}`,
            d: `M${startX},${source.middle} C${startControlX},${source.middle} ${endControlX},${target.middle} ${lineEndX},${target.middle}`
        }),
        svg("path", {
            class: "connection-arrow",
            d: `M${endX},${target.middle} l${side * ARROW_LENGTH},${-ARROW_WIDTH} v${2 * ARROW_WIDTH} z`
        }));
}
