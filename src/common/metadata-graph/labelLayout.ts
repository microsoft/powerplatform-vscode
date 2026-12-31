/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

/** Area that a label covers. */
export interface ILabelBox {
    id: string;
    left: number;
    top: number;
    width: number;
    height: number;
}

/**
 * Chooses the labels to show so that they don't cover each other.
 * @param boxes Labels, most important first. A label is left out when it would cover one that comes before it.
 * @returns IDs of the labels to show.
 */
export function findFittingLabels(boxes: readonly ILabelBox[]): Set<string> {
    const fittingIds = new Set<string>();
    // Labels only have to be compared with the ones in the same cells of a grid. Comparing all labels with each
    // other would take seconds for a site with thousands of items.
    const cellWidth = Math.max(1, average(boxes.map(({ width }) => width)));
    const cellHeight = Math.max(1, average(boxes.map(({ height }) => height)));
    const cells = new Map<string, ILabelBox[]>();
    for (const box of boxes) {
        const keys: string[] = [];
        for (let x = Math.floor(box.left / cellWidth); x <= Math.floor((box.left + box.width) / cellWidth); x++) {
            for (let y = Math.floor(box.top / cellHeight); y <= Math.floor((box.top + box.height) / cellHeight); y++) {
                keys.push(`${x},${y}`);
            }
        }
        if (keys.some(key => cells.get(key)?.some(other => areOverlapping(box, other)))) {
            continue;
        }
        fittingIds.add(box.id);
        keys.forEach(key => cells.set(key, [...cells.get(key) ?? [], box]));
    }
    return fittingIds;
}

function average(values: readonly number[]): number {
    return values.length ? values.reduce((total, value) => total + value, 0) / values.length : 0;
}

function areOverlapping(first: ILabelBox, second: ILabelBox): boolean {
    return first.left < second.left + second.width && second.left < first.left + first.width
        && first.top < second.top + second.height && second.top < first.top + first.height;
}
