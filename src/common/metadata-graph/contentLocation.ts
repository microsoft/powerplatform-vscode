/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { IReferenceLocation } from "./metadataGraphModel";

/** Long enough for most lines of code. Lines in minified files can have millions of characters. */
const MAX_TEXT_LENGTH = 120;
/** Longer lines aren't trimmed, because that means reading all of them for each reference. */
const MAX_INDENTED_LENGTH = 1000;
/** How much of a long line to show before a reference. */
const TEXT_BEFORE_REFERENCE = 20;

/**
 * Finds the last number that isn't larger than a value.
 * @param numbers Ascending numbers. The first one must not be larger than the value.
 * @param value Value to look for.
 * @returns Index of the number.
 */
export function findLastAtMost(numbers: readonly number[], value: number): number {
    let low = 0;
    let high = numbers.length - 1;
    while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (numbers[middle] <= value) {
            low = middle;
        } else {
            high = middle - 1;
        }
    }
    return low;
}

function getLineStarts(content: string): number[] {
    const starts = [0];
    for (let index = content.indexOf("\n"); index >= 0; index = content.indexOf("\n", index + 1)) {
        starts.push(index + 1);
    }
    return starts;
}

/**
 * Creates a function that describes positions in content. Lines are only counted when it's first used.
 */
export function createLocator(content: string): (position: number) => IReferenceLocation {
    let lineStarts: number[] | undefined;
    return position => {
        lineStarts = lineStarts ?? getLineStarts(content);
        const line = findLastAtMost(lineStarts, position);
        const lineStart = lineStarts[line];
        const lineEnd = lineStarts[line + 1] ?? content.length;
        if (lineEnd - lineStart <= MAX_INDENTED_LENGTH) {
            const text = content.slice(lineStart, lineEnd).trim();
            if (text.length <= MAX_TEXT_LENGTH) {
                return { text, line };
            }
        }
        const start = Math.max(lineStart, position - TEXT_BEFORE_REFERENCE);
        return { text: content.slice(start, Math.min(start + MAX_TEXT_LENGTH, lineEnd)).trim(), line };
    };
}

/**
 * Finds a reference again in content that might have changed since it was located.
 * @param content Current content of a file.
 * @param location Code that makes the reference, and the line that it was on.
 * @returns Offset of the same code that's closest to that line, and how many lines away it is.
 */
export function findLocation(content: string, { text, line }: IReferenceLocation): { offset: number; distance: number } | undefined {
    let closest: { offset: number; distance: number } | undefined;
    const lineStarts = text && content.includes(text) ? getLineStarts(content) : [0];
    for (let offset = text ? content.indexOf(text) : -1; offset >= 0; offset = content.indexOf(text, offset + text.length)) {
        const distance = Math.abs(findLastAtMost(lineStarts, offset) - line);
        if (!closest || distance < closest.distance) {
            closest = { offset, distance };
        }
    }
    return closest;
}
