/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

/** Scripts, styles, and summaries that support an item's main content. They're often empty. */
const SUPPORTING_FILE_PATTERN = /\.(?:custom_?(?:javascript|js|css)|summary)\.\w+$/i;
const METADATA_FILE_PATTERN = /\.ya?ml$/i;
/** Folder for localized pages. Visitors see their content instead of the root page's content. */
const LOCALIZED_PAGE_FOLDER = "/content-pages/";

/**
 * Matches YAML documents that are a list of records, and not one record that contains a list. The spaces before a line
 * break can't include line breaks, because blank lines would then take exponential time to match.
 */
const YAML_LIST_PATTERN = /^\uFEFF?(?:[^\S\r\n]*(?:#.*|---.*)?\r?\n)*- /;
const YAML_LIST_ITEM_PATTERN = /^- /gm;
/** IDs of records that don't have an ID column end with their position in the file. */
const RECORD_POSITION_PATTERN = /#(\d+)$/;

function getRank(path: string): number {
    if (SUPPORTING_FILE_PATTERN.test(path)) {
        return 2;
    }
    return METADATA_FILE_PATTERN.test(path) ? 1 : 0;
}

/**
 * Orders the files of an item so that the first one is what people expect to see when they open the item:
 * its content if it has any, and otherwise its metadata.
 * @param files Files that belong to one item.
 * @param getPath Gets the path of a file, with forward slashes.
 * @returns The files in the order to offer them.
 */
export function orderFiles<T>(files: readonly T[], getPath: (file: T) => string): T[] {
    const isRootPage = (file: T) => Number(!getPath(file).includes(LOCALIZED_PAGE_FOLDER));
    return [...files].sort((first, second) =>
        getRank(getPath(first)) - getRank(getPath(second)) || isRootPage(first) - isRootPage(second));
}

/**
 * Checks whether a file has the main content of an item. An item can have several of them, such as one for each language.
 * @param file File to check.
 * @param files Files that belong to the item.
 * @param getPath Gets the path of a file, with forward slashes.
 */
export function isMainFile<T>(file: T, files: readonly T[], getPath: (file: T) => string): boolean {
    return getRank(getPath(file)) === Math.min(...files.map(other => getRank(getPath(other))));
}

/**
 * Finds where a record starts in a YAML file that lists several records, such as `sitesetting.yml`.
 * @param text Content of the file.
 * @param recordIds Lowercase IDs of the records to look for.
 * @returns Offset of the first of the records, or undefined when the file should open at the top.
 */
export function findRecordOffset(text: string, recordIds: readonly string[]): number | undefined {
    if (!YAML_LIST_PATTERN.test(text)) {
        return undefined;
    }
    const offsets = [...text.matchAll(YAML_LIST_ITEM_PATTERN)].map(match => match.index ?? 0);
    const positions = recordIds.map(recordId => Number(RECORD_POSITION_PATTERN.exec(recordId)?.[1] ?? -1));
    return offsets.find((offset, index) => {
        const record = text.slice(offset, offsets[index + 1]).toLowerCase();
        return positions.includes(index) || recordIds.some(recordId => record.includes(recordId));
    });
}
