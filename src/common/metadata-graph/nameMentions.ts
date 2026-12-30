/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { Steps } from "./timeSlicing";

const WORD_PATTERN = /[\p{L}\p{N}_]+/gu;
/** Characters that make a name part of a longer one, such as `app.js` in `my-app.js` and `Card` in `card-Card-2`. */
const NAME_CHARACTER_PATTERN = /[\p{L}\p{N}_-]/u;
const LETTERS_PATTERN = /^\p{L}+$/u;
/** Shorter names are in most scripts. */
const MIN_NAME_LENGTH = 3;
const QUOTE_PATTERN = /["'`]/;
/** Checking the time after every comparison would take longer than the comparison. */
const COMPARISONS_PER_STEP = 5000;

interface IName {
    id: string;
    text: string;
    /** Names like "Home" are in most text, so they only count in quotes. */
    needsQuotes: boolean;
}

/** A word of a name, and its position in the name. */
interface INameWord {
    name: IName;
    offset: number;
}

/**
 * Finds names in content. Looks at each word of the content once, however many names there are.
 */
export class NameFinder {
    private readonly names: IName[] = [];
    private wordIndex: Map<string, INameWord[]> | undefined;

    /**
     * Adds a name to look for.
     * @param id Identifies the item that has the name.
     * @param text Name to find. Uppercase and lowercase letters are different.
     */
    public add(id: string, text: string): void {
        if (text.length >= MIN_NAME_LENGTH) {
            this.names.push({ id, text, needsQuotes: LETTERS_PATTERN.test(text) });
            this.wordIndex = undefined;
        }
    }

    /**
     * @param content Content to search.
     * @returns Steps that find the first position of each item's name.
     */
    public *find(content: string): Steps<Map<string, number>> {
        const positions = new Map<string, number>();
        this.wordIndex = this.wordIndex ?? createWordIndex(this.names);
        let comparisonCount = 0;
        for (const word of this.wordIndex.size ? content.matchAll(WORD_PATTERN) : []) {
            const candidates = this.wordIndex.get(word[0]) ?? [];
            comparisonCount += 1 + candidates.length;
            if (comparisonCount >= COMPARISONS_PER_STEP) {
                comparisonCount = 0;
                yield;
            }
            for (const { name, offset } of candidates) {
                const start = word.index - offset;
                if (!positions.has(name.id) && isNameAt(content, start, name)) {
                    positions.set(name.id, start);
                }
            }
        }
        return positions;
    }
}

/**
 * Finds each name by the word that the fewest other names have. The files of a site often start with the same word, and
 * looking them all up each time that word is used would take too long.
 */
function createWordIndex(names: readonly IName[]): Map<string, INameWord[]> {
    const wordsByName = names.map(name =>
        [...name.text.matchAll(WORD_PATTERN)].map(match => ({ text: match[0], nameWord: { name, offset: match.index } })));
    const counts = new Map<string, number>();
    wordsByName.flat().forEach(({ text }) => counts.set(text, (counts.get(text) ?? 0) + 1));

    const index = new Map<string, INameWord[]>();
    for (const words of wordsByName.filter(({ length }) => length)) {
        const { text, nameWord } = words.reduce((rarest, word) =>
            (counts.get(word.text) ?? 0) < (counts.get(rarest.text) ?? 0) ? word : rarest);
        const nameWords = index.get(text);
        if (nameWords) {
            nameWords.push(nameWord);
        } else {
            index.set(text, [nameWord]);
        }
    }
    return index;
}

function isNameAt(content: string, start: number, { text, needsQuotes }: IName): boolean {
    if (start < 0 || !content.startsWith(text, start)) {
        return false;
    }
    const before = content.charAt(start - 1);
    const after = content.charAt(start + text.length);
    return needsQuotes
        ? QUOTE_PATTERN.test(before) && after === before
        : before !== "." && !NAME_CHARACTER_PATTERN.test(before) && !NAME_CHARACTER_PATTERN.test(after);
}
