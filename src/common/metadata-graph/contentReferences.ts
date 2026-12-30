/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { TagToken, Tokenizer, TokenKind } from "liquidjs";
import type { OutputToken } from "liquidjs/dist/tokens";
import { blankRanges, ContentLanguage, createRangeCheck, findComments, IContentRange } from "./contentComments";
import { createLocator, findLastAtMost } from "./contentLocation";
import { combine, LiquidScope, LiquidValue, LiquidVariables } from "./liquidScope";
import { IReferenceLocation } from "./metadataGraphModel";
import { MetadataNodeType } from "./metadataTypes";
import { Steps } from "./timeSlicing";

export interface INamedReference {
    type: MetadataNodeType;
    /** Name or ID of the item. */
    name: string;
    /** Liquid tag, Liquid object, or endpoint that makes the reference. */
    via: string;
    /** False when the text might not be a name, or when there's a fallback, so an unknown name isn't reported as missing. */
    certain: boolean;
    /** Position of the tag, output, or script that makes the reference. */
    position: number;
}

/** An include or extends tag, which gives another template access to values. */
export interface ITemplateInclude {
    template: string;
    /** Values that the other template can use: parameters, and the variables of this template. */
    variables: LiquidVariables;
    /** Position of the tag. */
    position: number;
}

export interface IContentReferences {
    named: INamedReference[];
    /**
     * URLs that can point to pages and web files, and the first position of each one: paths from the root of the site,
     * and relative URLs in HTML attributes and CSS.
     */
    urls: ReadonlyMap<string, number>;
    /** Lowercase IDs, and the first position of each one. */
    ids: ReadonlyMap<string, number>;
    includes: ITemplateInclude[];
    /** Variables that the content uses, but that it doesn't give a known value. */
    unknownNames: ReadonlySet<string>;
    /** Describes a position in the content. */
    locate: (position: number) => IReferenceLocation;
}

interface ILiquidPart {
    kind: "text" | "output" | "tag";
    /** Lowercase tag name. Empty unless the part is a tag. */
    name: string;
    /** Tag arguments or output expression. */
    expression: string;
    source: string;
    /** Position in the content. */
    start: number;
    /** True when the part is in an HTML, CSS, or JavaScript comment. Power Pages runs Liquid there too. */
    isInComment?: boolean;
}

const OBJECT_TYPES: Readonly<Record<string, MetadataNodeType>> = {
    snippets: "contentSnippet",
    settings: "siteSetting",
    sitemarkers: "siteMarker",
    weblinks: "webLinkSet",
    ads: "other",
    blogs: "other",
    forums: "other",
    polls: "other"
};

const NAMED_TAG_TYPES: Readonly<Record<string, MetadataNodeType>> = {
    entityform: "basicForm",
    entitylist: "list",
    webform: "advancedForm",
    serverlogic: "serverLogic"
};

/** Parameters of the built-in templates, such as `{% include 'snippet' snippet_name:'Header' %}`. */
const INCLUDE_PARAMETER_TYPES: Readonly<Record<string, MetadataNodeType>> = {
    snippet_name: "contentSnippet",
    weblink_set_name: "webLinkSet"
};

/** Built-in templates whose `key` parameter is the name or ID of an item, such as `{% include 'entity_list' key:'Cases' %}`. */
const INCLUDE_KEY_TYPES: Readonly<Record<string, MetadataNodeType>> = {
    entity_list: "list"
};

const TEMPLATE_TAGS = ["include", "extends"];
/** Tags that only add content where they are. In a comment, visitors don't see it. Other tags also change what's after the comment. */
const CONTENT_TAGS = ["include", "editable", "entityform", "webform"];
const COMMENT_TAG = "comment";
/** Name of a tag that's a comment by itself: `{% # Text %}`. */
const INLINE_COMMENT_TAG = "#";
const IGNORED_BLOCK_TAGS = [COMMENT_TAG, "raw"];

/** Characters that stand for Liquid outputs and tags while HTML, CSS, and scripts are searched for URLs. */
const OUTPUT_START = "\uE000";
const OUTPUT_END = "\uE001";
const TAG_MARK = "\uE002";
/** Stands for each character of Liquid while comments are searched for, because Liquid can contain quotes. */
const LIQUID_CHARACTER = "\uE003";
/** Stands for text that isn't known, so that a URL that contains it doesn't match anything. */
const UNKNOWN_TEXT = "\uFFFD";

export const GUID_PATTERN = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi;

// Repetition is bounded because these patterns run on content that can be large, malformed, or minified.
const TAG_PATTERN = /^-?\s*([\w#]*)([\s\S]*?)-?$/;
const FIRST_ARGUMENT_PATTERN = /^\s*(?:(['"])(.{0,500}?)\1|([^\s,|]+))/;
const PARAMETER_PATTERN = /(?:^|[\s,])([\w-]{1,100})\s{0,20}:\s{0,20}(?:(['"])(.{0,500}?)\2|([^\s,'"]{1,500}))/g;
const ASSIGNMENT_PATTERN = /^\s*([\w-]+)\s*=([\s\S]*)$/;
const CAPTURE_PATTERN = /^\s*['"]?([\w-]+)/;
const LOOP_PATTERN = /^\s*([\w-]+)\s+in\s+([\w.[\]-]+)/;
const OBJECT_ACCESS_PATTERN = /(^|[^\w.'"-])(snippets|settings|sitemarkers|weblinks|ads|blogs|forums|polls)\s{0,20}(?:\[\s{0,20}(?:(['"])(.{0,500}?)\3|([\w.-]{1,100}))\s{0,20}\]|\.([\w-]{1,100}))/gi;
const EDITABLE_SNIPPET_PATTERN = /^\s*snippets\s+(?:(['"])(.{0,500}?)\1|([\w-]+))/i;
/** A fallback, as in `snippets['Title'] | default: 'Home'` or `{% editable snippets 'Title' default: 'Home' %}`. */
const FALLBACK_PATTERN = /\bdefault\s{0,20}:/;
const SERVER_LOGIC_PATTERN = /\/_api\/serverlogics\/([\w.-]{1,200})/gi;
const SERVER_SITE_SETTING_PATTERN = /\bServer\.SiteSetting\.Get\(\s{0,20}(['"`])([^'"`\n]{1,500})\1/g;

const URL_ATTRIBUTE_PATTERN = /\b(?:src|href|poster|action|data-[\w-]{1,50})\s{0,20}=\s{0,20}(?:(['"])(.{0,2048}?)\1|([^\s'"<>]{1,2048}))|\burl\(\s{0,20}(?:(['"])([^'"\n]{1,2048})\4|(?:&quot;|&#39;)([^'"()<>\n]{1,2048}?)(?:&quot;|&#39;)|([^'"()\s]{1,2048}))\s{0,20}\)/gi;
const URL_LIST_ATTRIBUTE_PATTERN = /\b(?:srcset|imagesrcset)\s{0,20}=\s{0,20}(['"])([\s\S]{0,4096}?)\1/gi;
const QUOTED_PATH_PATTERN = /(['"`])(~?\/(?!\/)[^'"`\s<>\\]{1,2048})\1/g;
/** In Liquid, text that something is appended to is only the start of a path. */
const PATH_START_PATTERN = /^\s*\|\s*append\b/;
/**
 * Text in a script that can be the name of a file. The match ends before the closing quote, because in minified code
 * the quote that closes one text can be mistaken for the one that opens the next: `t("Hello world","logo.png")`.
 */
const QUOTED_FILE_PATTERN = /(['"`])([^'"`\s<>\\]{1,300})(?=\1)/g;
const PATH_ONLY_PATTERN = /^\s*(~?\/(?!\/)[^\s<>"']{1,2048})\s*$/;
const ROOT_PATH_PATTERN = /^~?\/(?!\/)/;
/** URLs that lead outside the site, or that stay on the page. */
const OTHER_URL_PATTERN = /^(?:[a-z][a-z\d+.-]*:|\/\/|[#?]|$)/i;
/** Outputs that produce the address of the site. */
const SITE_ADDRESS_PATTERN = /^\s*(?:website\.[\w.]+|sitemap\.root\.url|request\.url\s*\|\s*base)\s*(?:\||$)/i;

/**
 * Text that's put together from pieces of the content. Finds where in the content each part of it came from.
 */
class JoinedText {
    public readonly text: string;
    private readonly offsets: number[] = [];

    /**
     * @param pieces Text of each piece, its position in the content, and whether the text is different from the content.
     */
    constructor(private readonly pieces: readonly { text: string; start: number; isReplaced?: boolean }[]) {
        let length = 0;
        for (const { text } of pieces) {
            this.offsets.push(length);
            length += text.length;
        }
        this.text = pieces.map(piece => piece.text).join("");
    }

    public getPosition(offset: number): number {
        const index = findLastAtMost(this.offsets, offset);
        const { start, isReplaced } = this.pieces[index];
        return isReplaced ? start : start + offset - this.offsets[index];
    }
}

/**
 * Splits content that the Liquid tokenizer rejects, such as content with an unclosed tag, so that one
 * mistake doesn't hide every other reference in the file.
 */
function splitMalformedLiquid(content: string): ILiquidPart[] {
    const parts: ILiquidPart[] = [];
    let opening: { position: number; isOutput: boolean } | undefined;
    let textStart = 0;
    for (const { 0: delimiter, index: position = 0 } of content.matchAll(/\{[{%]|[%}]\}/g)) {
        if (delimiter.startsWith("{")) {
            // A new tag starts before the last one is closed, so the last one is broken. Continue from here.
            opening = { position, isOutput: delimiter === "{{" };
        } else if (opening && opening.isOutput === (delimiter === "}}")) {
            const markup = content.slice(opening.position + 2, position);
            const tag = opening.isOutput ? undefined : TAG_PATTERN.exec(markup);
            parts.push({ kind: "text", name: "", expression: "", source: content.slice(textStart, opening.position), start: textStart });
            parts.push({
                kind: tag ? "tag" : "output",
                name: tag?.[1].toLowerCase() ?? "",
                expression: tag?.[2] ?? markup,
                source: content.slice(opening.position, position + 2),
                start: opening.position
            });
            textStart = position + 2;
            opening = undefined;
        }
    }
    parts.push({ kind: "text", name: "", expression: "", source: content.slice(textStart), start: textStart });
    return parts;
}

function splitLiquid(content: string): ILiquidPart[] {
    try {
        return new Tokenizer(content).readTopLevelTokens().map(token => {
            const source = token.getText();
            const start = token.begin;
            if (token.kind === TokenKind.Tag) {
                const tag = token as TagToken;
                return { kind: "tag", name: tag.name.toLowerCase(), expression: tag.args, source, start };
            }
            if (token.kind === TokenKind.Output) {
                return { kind: "output", name: "", expression: (token as unknown as OutputToken).content, source, start };
            }
            return { kind: "text", name: "", expression: "", source, start };
        });
    } catch {
        return splitMalformedLiquid(content);
    }
}

/** Leaves out comments and blocks that Liquid doesn't run. */
function removeIgnoredBlocks(parts: readonly ILiquidPart[], blockTags = IGNORED_BLOCK_TAGS): ILiquidPart[] {
    let openBlock: string | undefined;
    return parts.filter(part => {
        if (openBlock) {
            if (part.name === `end${openBlock}`) {
                openBlock = undefined;
            }
            return false;
        }
        if (blockTags.includes(part.name)) {
            openBlock = part.name;
            return false;
        }
        return part.name !== INLINE_COMMENT_TAG;
    });
}

/** Finds HTML, CSS, and JavaScript comments in the text around Liquid. */
function* findCommentsAroundLiquid(content: string, parts: readonly ILiquidPart[], language: ContentLanguage): Steps<IContentRange[]> {
    const pieces: string[] = [];
    let position = 0;
    for (const { kind, source, start } of parts) {
        if (kind === "text") {
            pieces.push(LIQUID_CHARACTER.repeat(start - position), source);
            position = start + source.length;
        }
    }
    pieces.push(LIQUID_CHARACTER.repeat(content.length - position));
    return yield* findComments(pieces.join(""), language);
}

/** Splits content into the text and Liquid that have an effect. The text of comments is replaced with spaces. */
function* readActiveParts(content: string, language: ContentLanguage): Steps<ILiquidPart[]> {
    const parts = removeIgnoredBlocks(splitLiquid(content));
    const comments = yield* findCommentsAroundLiquid(content, parts, language);
    if (!comments.length) {
        return parts;
    }
    const isInComment = createRangeCheck(comments);
    const text = blankRanges(content, comments);
    return parts.map(part => part.kind === "text"
        ? { ...part, source: text.slice(part.start, part.start + part.source.length) }
        : { ...part, isInComment: isInComment(part.start) });
}

/**
 * Replaces every comment in some content with spaces, so that everything else keeps its position.
 * @param content Source of a page, template, snippet, or script, or a web file.
 * @param language Language of the content.
 * @param hasLiquid False for web files. Power Pages serves them as they are, so braces in them aren't Liquid.
 */
export function* removeComments(content: string, language: ContentLanguage, hasLiquid: boolean): Steps<string> {
    if (!hasLiquid) {
        return blankRanges(content, yield* findComments(content, language));
    }
    const parts = splitLiquid(content);
    const activeParts = removeIgnoredBlocks(parts, [COMMENT_TAG]);
    const comments = yield* findCommentsAroundLiquid(content, activeParts, language);
    const text = blankRanges(content, comments);
    const activeStarts = new Set(activeParts.map(({ start }) => start));
    return parts.map(({ source, start }) =>
        activeStarts.has(start) ? text.slice(start, start + source.length) : " ".repeat(source.length)).join("");
}

function readParameter(expression: string, parameter: string): { quoted?: string; unquoted?: string } | undefined {
    const match = new RegExp(`(?:^|[\\s,=])${parameter}\\s{0,20}:\\s{0,20}(?:(['"])(.{0,500}?)\\1|([^,]{1,500}))`, "i").exec(expression);
    return match ? { quoted: match[2], unquoted: match[3]?.trim() } : undefined;
}

/**
 * Works out what a capture block can produce. Blocks with other tags aren't known, because tags can hide or
 * repeat what's inside them.
 */
function evaluateCapture(parts: readonly ILiquidPart[], start: number, scope: LiquidScope): string[] {
    let values = [""];
    for (let index = start + 1; index < parts.length && parts[index].name !== "endcapture"; index++) {
        const { kind, source, expression } = parts[index];
        if (kind === "tag") {
            return [];
        }
        values = combine(values, kind === "text" ? [source] : scope.evaluateText(expression), (first, second) => first + second);
    }
    return values.map(value => value.trim()).filter(Boolean);
}

/**
 * Finds references to other site metadata in Liquid, HTML, CSS, and JavaScript content. Names and URLs that
 * Liquid builds are included when they don't depend on the visitor or on data. Comments are ignored.
 * @param content Source of a page, template, snippet, or script.
 * @param language Language of the content.
 * @param variables Values that an including template provides.
 * @returns Steps that find references by name, URLs, IDs, and included templates.
 */
export function* findContentReferences(
    content: string, language: ContentLanguage, variables?: LiquidVariables
): Steps<IContentReferences> {
    const parts = yield* readActiveParts(content, language);
    const isHidden = ({ kind, name, isInComment }: ILiquidPart) => isInComment && (kind === "output" || CONTENT_TAGS.includes(name));
    const scope = new LiquidScope(variables);
    const activeText = new JoinedText(parts.filter(part => !isHidden(part)).map(({ source, start }) => ({ text: source, start })));
    const named: INamedReference[] = [];
    const urls = new Map<string, number>();
    const ids = new Map<string, number>();
    const includes: ITemplateInclude[] = [];
    const outputs = new Map<number, string[]>();
    let hasFallback = false;
    let position = 0;

    /** Adds a reference, and returns the names that are known. */
    const addName = (type: MetadataNodeType, via: string, quoted: string | undefined, unquoted: string | undefined): string[] => {
        const names = quoted !== undefined ? [quoted] : unquoted !== undefined ? scope.evaluateText(unquoted) : [];
        // Metadata without a dedicated type might not be available, so it's never reported as missing.
        names.forEach(name => named.push({ type, name, via, certain: type !== "other" && !hasFallback, position }));
        if (!names.length && unquoted !== undefined) {
            named.push({ type, name: unquoted, via, certain: false, position });
        }
        return names;
    };
    const addPaths = (values: readonly LiquidValue[]) => values.flat().forEach(value => {
        const path = PATH_ONLY_PATTERN.exec(value)?.[1];
        // A single slash is more often a separator than a link to the home page.
        if (path && path !== "/") {
            addFirst(urls, path, position);
        }
    });

    for (const [index, part] of parts.entries()) {
        yield;
        const { kind, name, expression, start } = part;
        position = start;
        if (kind === "text" || isHidden(part)) {
            continue;
        }
        let isEvaluated = false;
        hasFallback = !TEMPLATE_TAGS.includes(name) && FALLBACK_PATTERN.test(expression);

        if (kind === "output") {
            const values = scope.evaluateText(expression);
            isEvaluated = values.length > 0;
            addPaths(values);
            outputs.set(index, values.length ? values : [SITE_ADDRESS_PATTERN.test(expression) ? "" : UNKNOWN_TEXT]);
        } else if (name === "assign") {
            const assignment = ASSIGNMENT_PATTERN.exec(expression);
            if (assignment) {
                const values = scope.evaluate(assignment[2]);
                isEvaluated = values.length > 0;
                scope.add(assignment[1], values);
                addPaths(values);
            }
        } else if (name === "capture") {
            const variable = CAPTURE_PATTERN.exec(expression)?.[1];
            if (variable) {
                const values = evaluateCapture(parts, index, scope);
                scope.add(variable, values);
                addPaths(values);
            }
        } else if (name === "for" || name === "tablerow") {
            const loop = LOOP_PATTERN.exec(expression);
            if (loop) {
                scope.add(loop[1], scope.evaluate(loop[2]).filter(value => typeof value !== "string").flat());
            }
        } else if (TEMPLATE_TAGS.includes(name)) {
            const argument = FIRST_ARGUMENT_PATTERN.exec(expression);
            const templates = addName("webTemplate", name, argument?.[2], argument?.[3]);
            for (const [parameter, type] of Object.entries(INCLUDE_PARAMETER_TYPES)) {
                const value = readParameter(expression, parameter);
                addName(type, parameter, value?.quoted, value?.unquoted);
            }
            const keyType = templates.length === 1 ? INCLUDE_KEY_TYPES[templates[0].trim().toLowerCase()] : undefined;
            if (keyType) {
                const value = readParameter(expression, "key");
                addName(keyType, "key", value?.quoted, value?.unquoted);
            }
            const parameters = new Map<string, readonly LiquidValue[]>();
            for (const match of expression.slice(argument?.[0].length ?? 0).matchAll(PARAMETER_PATTERN)) {
                const values = match[3] !== undefined ? [match[3]] : scope.evaluate(match[4]);
                if (values.length) {
                    parameters.set(match[1], values);
                }
            }
            if (templates.length) {
                const passedVariables = scope.getVariablesWith(parameters);
                templates.forEach(template => includes.push({ template, variables: passedVariables, position }));
            }
        } else if (name === "editable") {
            const snippet = EDITABLE_SNIPPET_PATTERN.exec(expression);
            addName("contentSnippet", name, snippet?.[2], snippet?.[3]);
        } else if (name in NAMED_TAG_TYPES) {
            for (const parameter of ["name", "key"]) {
                const value = readParameter(expression, parameter);
                addName(NAMED_TAG_TYPES[name], name, value?.quoted, value?.unquoted);
            }
        }

        for (const match of expression.matchAll(OBJECT_ACCESS_PATTERN)) {
            const object = match[2].toLowerCase();
            if (match[4] !== undefined) {
                addName(OBJECT_TYPES[object], object, match[4], undefined);
            } else if (match[5] !== undefined) {
                scope.evaluateText(match[5]).forEach(name => addName(OBJECT_TYPES[object], object, name, undefined));
            } else {
                // The text after a period is the item's own name, unless it's an attribute such as the size.
                named.push({ type: OBJECT_TYPES[object], name: match[6], via: object, certain: false, position });
            }
        }
        for (const match of isEvaluated ? [] : expression.matchAll(QUOTED_PATH_PATTERN)) {
            if (!PATH_START_PATTERN.test(expression.slice(match.index + match[0].length, match.index + match[0].length + 50))) {
                addFirst(urls, match[2], position);
            }
        }
    }

    for (const match of activeText.text.matchAll(SERVER_LOGIC_PATTERN)) {
        named.push({
            type: "serverLogic", name: match[1], via: "_api/serverlogics", certain: false, position: activeText.getPosition(match.index)
        });
    }
    for (const match of activeText.text.matchAll(SERVER_SITE_SETTING_PATTERN)) {
        named.push({
            type: "siteSetting", name: match[2], via: "Server.SiteSetting", certain: false, position: activeText.getPosition(match.index)
        });
    }
    yield;
    for (const match of activeText.text.matchAll(GUID_PATTERN)) {
        addFirst(ids, match[0].toLowerCase(), activeText.getPosition(match.index));
    }
    yield;
    position = 0;
    addPaths([activeText.text]);
    yield* findUrls(parts, outputs, urls);

    return { named, urls, ids, includes, unknownNames: scope.unknownNames, locate: createLocator(content) };
}

/**
 * Finds the files and pages that the code of a web file can refer to. Power Pages serves web files as they are, so
 * braces in them aren't Liquid. Scripts can name a file in many ways, so any text in quotes is included. Comments are
 * ignored.
 * @param content Style sheet, script, or HTML file.
 * @param language Language of the file.
 * @returns Steps that find URLs, and the first position of each one.
 */
export function* findWebFileReferences(content: string, language: ContentLanguage): Steps<Pick<IContentReferences, "urls" | "locate">> {
    const urls = new Map<string, number>();
    const source = yield* removeComments(content, language, false);
    yield* findUrls([{ kind: "text", name: "", expression: "", source, start: 0 }], new Map(), urls);
    for (const match of source.matchAll(QUOTED_FILE_PATTERN)) {
        yield;
        if (match[2].includes(".") && !OTHER_URL_PATTERN.test(match[2])) {
            addFirst(urls, match[2], match.index);
        }
    }
    return { urls, locate: createLocator(content) };
}

function addFirst(positions: Map<string, number>, key: string, position: number): void {
    if (!positions.has(key)) {
        positions.set(key, position);
    }
}

/**
 * Finds URLs in the text around Liquid, with the values that outputs produce.
 */
function* findUrls(parts: readonly ILiquidPart[], outputs: ReadonlyMap<number, string[]>, urls: Map<string, number>): Steps<void> {
    const joinedText = new JoinedText(parts.map(({ kind, source, start }, index) => kind === "text"
        ? { text: source, start }
        : { text: kind === "output" ? `${OUTPUT_START}${index}${OUTPUT_END}` : TAG_MARK, start, isReplaced: true }));
    const { text } = joinedText;
    // Conditions can choose between URLs, as in src="{% if a %}/one.png{% else %}/two.png{% endif %}".
    const expand = (url: string) => url.split(TAG_MARK).flatMap(alternative =>
        alternative.split(OUTPUT_START).slice(1).reduce((starts, segment) => {
            const [index, rest] = segment.split(OUTPUT_END);
            return combine(starts, outputs.get(Number(index)) ?? [UNKNOWN_TEXT], (start, value) => start + value + (rest ?? ""));
        }, [alternative.split(OUTPUT_START)[0]]))
        .map(value => value.trim())
        .filter(value => !value.includes(UNKNOWN_TEXT) && !OTHER_URL_PATTERN.test(value));

    const add = (match: RegExpMatchArray, values: readonly string[]) =>
        values.forEach(value => addFirst(urls, value, joinedText.getPosition(match.index ?? 0)));
    for (const match of text.matchAll(URL_ATTRIBUTE_PATTERN)) {
        add(match, expand(match[2] ?? match[3] ?? match[5] ?? match[6] ?? match[7]));
        yield;
    }
    for (const match of text.matchAll(URL_LIST_ATTRIBUTE_PATTERN)) {
        add(match, match[2].split(",").flatMap(item => expand(item.trim().split(/\s/)[0])));
        yield;
    }
    // Scripts and data attributes can have paths anywhere.
    for (const match of text.matchAll(QUOTED_PATH_PATTERN)) {
        add(match, expand(match[2]).filter(url => ROOT_PATH_PATTERN.test(url)));
        yield;
    }
}
