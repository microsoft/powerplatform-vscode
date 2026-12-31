/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { findLastAtMost } from "./contentLocation";
import { Steps } from "./timeSlicing";

/** Decides what a comment looks like. "other" has none, as in JSON. */
export type ContentLanguage = "html" | "css" | "javascript" | "other";

/** Part of some content, from its first position to the position after its last one. */
export interface IContentRange {
    start: number;
    end: number;
}

const LANGUAGES_BY_EXTENSION: Readonly<Record<string, ContentLanguage>> = {
    html: "html", htm: "html", liquid: "html", css: "css", js: "javascript", mjs: "javascript"
};

const MARKUP_PATTERN = /<!--|<(script|style)\b([^>]{0,2000})>/gi;
/** Browsers don't run other scripts. They can contain templates or data. */
const OTHER_SCRIPT_TYPE_PATTERN = /\btype\s{0,20}=\s{0,20}["']?(?!["'\s>]|module\b|(?:text|application)\/(?:x-)?(?:java|ecma)script\b)/i;
const SCRIPT_TOKEN_PATTERN = /["'`/\\{}]/g;
const TEMPLATE_TOKEN_PATTERN = /[`\\]|\$\{/g;
const CSS_TOKEN_PATTERN = /["'/\\]/g;
const REGEX_TOKEN_PATTERN = /[\\/[\]\n\r]/g;
/** Older files can have only a carriage return at the end of each line. */
const LINE_END_PATTERN = /[\n\r\u2028\u2029]/;
const STRING_TOKEN_PATTERNS: Readonly<Record<string, RegExp>> = { "\"": /["\\\n\r]/g, "'": /['\\\n\r]/g };

/** A slash after these divides. After anything else, it starts a regular expression. */
const VALUE_END_PATTERN = /[\p{L}\p{N}_$)\]"'`]/u;
const KEYWORD_BEFORE_VALUE_PATTERN = /(?:^|[^\w$.])(?:return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)$/;
const LONGEST_KEYWORD_LENGTH = 11;
/** Tools and browsers read these, such as `//# sourceMappingURL=app.js.map`. */
const DIRECTIVE_PATTERN = /[#@]/;
/** Characters before `//` in an address, and after `/*` in text such as `image/*`. They aren't around a comment. */
const ADDRESS_START_PATTERN = /[:"'`\\]/;
const WILDCARD_END_PATTERN = /["'`,;)\]}>]/;
/** A longer comment on one line is more likely minified code that was misread. */
const MAX_LINE_COMMENT_LENGTH = 2000;
const TOKENS_PER_STEP = 2000;

/**
 * Gets the language of a file.
 * @param fileName Name or path of the file.
 */
export function getContentLanguage(fileName: string): ContentLanguage {
    return LANGUAGES_BY_EXTENSION[fileName.slice(fileName.lastIndexOf(".") + 1).toLowerCase()] ?? "other";
}

/**
 * Finds comments. When it isn't clear whether something is a comment, it isn't one: an item that's only used there would
 * look like nothing uses it, and people might delete it.
 * @param text Content without Liquid.
 * @param language Language of the content. HTML can also contain scripts and styles.
 * @returns Steps that find the comments, in order.
 */
export function* findComments(text: string, language: ContentLanguage): Steps<IContentRange[]> {
    const comments: IContentRange[] = [];
    if (language === "html") {
        yield* findMarkupComments(text, comments);
    } else if (language === "javascript") {
        yield* findScriptComments(text, { start: 0, end: text.length }, comments);
    } else if (language === "css") {
        yield* findStyleComments(text, { start: 0, end: text.length }, comments);
    }
    return comments;
}

/** Replaces parts of some content with spaces, so that everything else keeps its position. */
export function blankRanges(text: string, ranges: readonly IContentRange[]): string {
    const pieces: string[] = [];
    let position = 0;
    for (const { start, end } of ranges) {
        pieces.push(text.slice(position, start), " ".repeat(end - start));
        position = end;
    }
    return ranges.length ? pieces.join("") + text.slice(position) : text;
}

/** Creates a function that checks whether a position is in one of some ranges, which have to be in order. */
export function createRangeCheck(ranges: readonly IContentRange[]): (position: number) => boolean {
    const starts = ranges.map(({ start }) => start);
    return position => starts.length > 0 && position >= starts[0] && position < ranges[findLastAtMost(starts, position)].end;
}

function* findMarkupComments(text: string, comments: IContentRange[]): Steps<void> {
    const pattern = new RegExp(MARKUP_PATTERN);
    for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
        yield;
        const start = match.index;
        const element = match[1]?.toLowerCase();
        if (!element) {
            // An empty comment can be as short as `<!-->`.
            const end = text.indexOf("-->", start + 2);
            if (end < 0) {
                return;
            }
            comments.push({ start, end: end + 3 });
            pattern.lastIndex = end + 3;
            continue;
        }
        const contentStart = pattern.lastIndex;
        const length = text.slice(contentStart).search(element === "script" ? /<\/script/i : /<\/style/i);
        if (length < 0) {
            return;
        }
        const range = { start: contentStart, end: contentStart + length };
        if (element === "style") {
            yield* findStyleComments(text, range, comments);
        } else if (!OTHER_SCRIPT_TYPE_PATTERN.test(match[2])) {
            yield* findScriptComments(text, range, comments);
        }
        pattern.lastIndex = range.end;
    }
}

function* findStyleComments(text: string, { start, end }: IContentRange, comments: IContentRange[]): Steps<void> {
    const lastBlockEnd = findLastBlockEnd(text, start, end);
    let position = start;
    for (let count = 1; position < end; count++) {
        const index = findToken(CSS_TOKEN_PATTERN, text, position, end);
        const token = text.charAt(index);
        if (token === "/") {
            position = readBlockComment(text, index, lastBlockEnd, comments) ?? index + 1;
        } else {
            position = token === "\\" ? index + 2 : findStringEnd(text, index, end);
        }
        if (count % TOKENS_PER_STEP === 0) {
            yield;
        }
    }
}

function* findScriptComments(text: string, { start, end }: IContentRange, comments: IContentRange[]): Steps<void> {
    const lastBlockEnd = findLastBlockEnd(text, start, end);
    let position = start;
    let depth = 0;
    /** Depth of the braces around each template literal whose `${}` is being read. */
    const templateDepths: number[] = [];
    /** Slashes before this position don't start a regular expression, because it would have no end. */
    let noRegexEnd = start;
    let lastComment: IContentRange | undefined;

    const readTemplate = (from: number): number => {
        for (let index = findToken(TEMPLATE_TOKEN_PATTERN, text, from, end); index < end;) {
            const token = text.charAt(index);
            if (token === "`") {
                return index + 1;
            }
            if (token === "$") {
                templateDepths.push(depth);
                return index + 2;
            }
            index = findToken(TEMPLATE_TOKEN_PATTERN, text, index + 2, end);
        }
        return end;
    };

    for (let count = 1; position < end; count++) {
        const index = findToken(SCRIPT_TOKEN_PATTERN, text, position, end);
        const token = text.charAt(index);
        position = index + 1;
        if (index >= end) {
            return;
        }
        if (token === "\\") {
            position++;
        } else if (token === "{") {
            depth++;
        } else if (token === "}") {
            if (templateDepths.length && templateDepths[templateDepths.length - 1] === depth) {
                templateDepths.pop();
                position = readTemplate(position);
            } else {
                depth--;
            }
        } else if (token === "`") {
            position = readTemplate(position);
        } else if (token !== "/") {
            position = findStringEnd(text, index, end);
        } else {
            const commentCount = comments.length;
            const commentEnd = text.charAt(position) === "/"
                ? readLineComment(text, index, end, comments)
                : readBlockComment(text, index, lastBlockEnd, comments);
            if (commentEnd !== undefined) {
                position = commentEnd;
                lastComment = comments.length > commentCount ? comments[commentCount] : lastComment;
            } else if (index >= noRegexEnd && canStartRegex(text, index, start, lastComment)) {
                const regex = findRegexEnd(text, index, end);
                position = regex.isClosed ? regex.end : position;
                noRegexEnd = regex.end;
            }
        }
        if (count % TOKENS_PER_STEP === 0) {
            yield;
        }
    }
}

/** Finds the first match at or after a position. Returns the end when there's none. */
function findToken(pattern: RegExp, text: string, position: number, end: number): number {
    pattern.lastIndex = position;
    const index = pattern.exec(text)?.index ?? end;
    return Math.min(index, end);
}

/**
 * Finds the position after a string. A string that isn't closed ends with its line, because Liquid conditions can
 * contain only one of its quotes.
 */
function findStringEnd(text: string, start: number, end: number): number {
    const quote = text.charAt(start);
    const pattern = STRING_TOKEN_PATTERNS[quote];
    if (!pattern) {
        return end;
    }
    let index = findToken(pattern, text, start + 1, end);
    while (index < end && text.charAt(index) === "\\") {
        // A backslash at the end of a line continues the string on the next one.
        index = findToken(pattern, text, index + (text.startsWith("\r\n", index + 1) ? 3 : 2), end);
    }
    return Math.min(index + 1, end);
}

/**
 * Reads a comment that ends with its line.
 * @returns Position after the comment, or undefined when it isn't one.
 */
function readLineComment(text: string, start: number, end: number, comments: IContentRange[]): number | undefined {
    if (ADDRESS_START_PATTERN.test(text.charAt(start - 1))) {
        return undefined;
    }
    // Only looks as far as a comment can go, because minified code can have thousands of slashes on one line.
    const line = text.slice(start, Math.min(end, start + MAX_LINE_COMMENT_LENGTH));
    const length = line.search(LINE_END_PATTERN);
    if (length < 0 && line.length === MAX_LINE_COMMENT_LENGTH) {
        return undefined;
    }
    const commentEnd = start + (length < 0 ? line.length : length);
    if (!DIRECTIVE_PATTERN.test(text.charAt(start + 2))) {
        comments.push({ start, end: commentEnd });
    }
    return commentEnd;
}

/** Finds the position after the last block comment, so that a comment without an end isn't looked for again and again. */
function findLastBlockEnd(text: string, start: number, end: number): number {
    return start + text.slice(start, end).lastIndexOf("*/") + 2;
}

/**
 * Reads a comment between `/*` and its end.
 * @param lastBlockEnd Position after the last block comment.
 * @returns Position after the comment, or undefined when it isn't one.
 */
function readBlockComment(text: string, start: number, lastBlockEnd: number, comments: IContentRange[]): number | undefined {
    if (text.charAt(start + 1) !== "*" || WILDCARD_END_PATTERN.test(text.charAt(start + 2))) {
        return undefined;
    }
    if (start + 4 > lastBlockEnd) {
        return undefined;
    }
    const close = text.indexOf("*/", start + 2);
    if (!DIRECTIVE_PATTERN.test(text.charAt(start + 2))) {
        comments.push({ start, end: close + 2 });
    }
    return close + 2;
}

/** Checks what's before a slash to find out whether it can start a regular expression, or only divide. */
function canStartRegex(text: string, slash: number, start: number, lastComment: IContentRange | undefined): boolean {
    let index = slash - 1;
    while (index >= start && (/\s/.test(text.charAt(index)) || index === (lastComment?.end ?? 0) - 1)) {
        index = index === (lastComment?.end ?? 0) - 1 ? (lastComment?.start ?? 0) - 1 : index - 1;
    }
    if (index < start) {
        return true;
    }
    const character = text.charAt(index);
    if (VALUE_END_PATTERN.test(character)) {
        return KEYWORD_BEFORE_VALUE_PATTERN.test(text.slice(Math.max(start, index - LONGEST_KEYWORD_LENGTH), index + 1));
    }
    // In `count++ / 2`, the slash divides.
    return !((character === "+" || character === "-") && text.charAt(index - 1) === character);
}

function findRegexEnd(text: string, start: number, end: number): { end: number; isClosed: boolean } {
    let isInClass = false;
    let index = findToken(REGEX_TOKEN_PATTERN, text, start + 1, end);
    while (index < end) {
        const token = text.charAt(index);
        if (token === "\n" || token === "\r") {
            return { end: index, isClosed: false };
        }
        if (token === "/" && !isInClass) {
            return { end: index + 1, isClosed: true };
        }
        isInClass = token === "[" || (isInClass && token !== "]");
        index = findToken(REGEX_TOKEN_PATTERN, text, index + (token === "\\" ? 2 : 1), end);
    }
    return { end, isClosed: false };
}
