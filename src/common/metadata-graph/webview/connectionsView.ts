/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { findAffectedPages, IAffectedPages } from "../affectedPages";
import { IMetadataGraphNode } from "../metadataGraphModel";
import { IRelatedItem, ReferenceEnd } from "../siteItems";
import { iconButton, setPressed } from "./controls";
import { button, format, html, svg } from "./dom";
import { groupByType, ItemContent } from "./itemContent";
import { IItemView } from "./itemView";

/** What the column before the item shows: the items that refer to it, or every page that it can appear on. */
export type ConnectionScope = "direct" | "pages";

export interface IConnectionsViewOptions {
    helpId: string;
    onBack(): void;
    onForward(): void;
    onScopeChanged(scope: ConnectionScope): void;
}

export interface IConnectionsState {
    node: IMetadataGraphNode | undefined;
    scope: ConnectionScope;
    canGoBack: boolean;
    canGoForward: boolean;
}

interface IConnector {
    group: HTMLElement;
    line: SVGGElement;
    end: ReferenceEnd;
}

/** Number of items of each type to show at first, and to add each time that people ask for more. */
const FIRST_PAGE_SIZE = 8;
const NEXT_PAGE_SIZE = 200;
const MAX_SUGGESTIONS = 10;
const ARROW_LENGTH = 7;
const ARROW_WIDTH = 4;
/** Below this width, the columns are on top of each other. The style sheet has the same number. */
const STACKED_QUERY = "(max-width: 640px)";

/**
 * Shows one item between the items that refer to it and the items that it refers to. Selecting another item
 * moves that one to the center, so people can follow references through the site.
 */
export class ConnectionsView implements IItemView {
    public readonly element: HTMLElement;

    private readonly lines = svg("svg", { class: "connectors", "aria-hidden": "true", width: 1, height: 1 });
    private readonly backButton: HTMLButtonElement;
    private readonly forwardButton: HTMLButtonElement;
    private readonly incoming = html("section", { class: "column", "aria-labelledby": "incoming-heading" });
    private readonly center = html("section", { class: "center", "aria-labelledby": "center-heading" });
    private readonly outgoing = html("section", { class: "column", "aria-labelledby": "outgoing-heading" });
    private readonly columns: HTMLElement;
    private readonly empty = html("div", { class: "start" });
    private readonly stackedMedia = window.matchMedia(STACKED_QUERY);
    /** Number of items to show in the groups where people asked for more. */
    private readonly limits = new Map<string, number>();
    private connectors: IConnector[] = [];
    private linesFrame: number | undefined;
    private state: IConnectionsState = { node: undefined, scope: "direct", canGoBack: false, canGoForward: false };

    constructor(private readonly content: ItemContent, private readonly options: IConnectionsViewOptions) {
        const { strings } = content;
        this.backButton = iconButton("back", strings.back, () => this.state.canGoBack && options.onBack(), { "data-focus-key": "back" });
        this.forwardButton = iconButton("forward", strings.forward, () => this.state.canGoForward && options.onForward(), { "data-focus-key": "forward" });
        this.columns = html("div", { class: "columns" }, this.incoming, this.center, this.outgoing);
        this.element = html("div", {
            class: "connections-view", role: "region", "aria-label": strings.connectionsView, "aria-describedby": options.helpId
        }, this.lines, this.columns, this.empty);

        this.stackedMedia.addEventListener("change", () => this.arrange());
        this.arrange();
        this.element.addEventListener("keydown", event => this.handleKeyDown(event));
        for (const type of ["pointerover", "focusin"]) {
            this.element.addEventListener(type, event => this.highlightConnector(event.target));
        }
        this.element.addEventListener("pointerleave", () => this.highlightConnector(document.activeElement));
        // The item stays in view while its connections scroll, so the lines between them move.
        this.element.addEventListener("scroll", () => this.scheduleLines(), { passive: true });
        const observer = new ResizeObserver(() => this.scheduleLines());
        observer.observe(this.element);
        observer.observe(this.columns);
    }

    public get activeElement(): HTMLElement | undefined {
        return this.element.querySelector<HTMLElement>("#center-heading") ?? undefined;
    }

    public reveal(): void {
        this.element.scrollTo(0, 0);
    }

    public render(state: IConnectionsState): void {
        if (state.node?.id !== this.state.node?.id) {
            this.limits.clear();
        }
        this.state = state;
        const { node } = state;
        this.columns.hidden = !node;
        this.empty.hidden = Boolean(node);
        this.connectors = [];
        if (!node) {
            this.lines.replaceChildren();
            this.renderStart();
            return;
        }
        this.renderCenter(node);
        this.renderIncoming(node);
        this.renderOutgoing(node);
        this.lines.replaceChildren(...this.connectors.map(({ line }) => line));
        this.scheduleLines();
    }

    /**
     * Puts the item before its connections when the columns are on top of each other. The order of the elements
     * changes, and not only their position, so that keyboard focus moves in the order that people see.
     */
    private arrange(): void {
        const focused = document.activeElement;
        if (this.stackedMedia.matches) {
            this.columns.prepend(this.center);
        } else {
            this.incoming.after(this.center);
        }
        if (focused instanceof HTMLElement && this.center.contains(focused)) {
            focused.focus();
        }
        this.scheduleLines();
    }

    /** Suggests items to start with, because an empty view would only say that nothing is selected. */
    private renderStart(): void {
        const { strings, site } = this.content;
        const items = site.graph.nodes.map(node => ({ node, count: site.getCounts(node.id).incoming }))
            .filter(({ count }) => count > 0)
            .sort((first, second) => second.count - first.count)
            .slice(0, MAX_SUGGESTIONS);
        this.empty.replaceChildren(
            html("p", {}, strings.connectionsEmpty),
            ...items.length ? [
                html("h2", { id: "start-heading" }, strings.mostReferenced),
                html("ul", { class: "group-box", "aria-labelledby": "start-heading" }, ...items.map(({ node, count }) =>
                    this.content.createItemRow(node, `start-${node.id}`, true,
                        html("span", { class: "relationship" }, format(strings.referencedBy, count)))))
            ] : []);
    }

    private renderCenter(node: IMetadataGraphNode): void {
        const { strings } = this.content;
        this.backButton.setAttribute("aria-disabled", String(!this.state.canGoBack));
        this.forwardButton.setAttribute("aria-disabled", String(!this.state.canGoForward));
        this.center.replaceChildren(
            html("div", { class: "history", role: "group", "aria-label": strings.historyGroup }, this.backButton, this.forwardButton),
            html("div", { class: `center-card${node.missing ? " missing" : ""}` },
                html("div", { class: "center-title" },
                    this.content.createGlyph(node.type),
                    html("h2", { id: "center-heading", tabindex: -1 }, node.name)),
                html("p", { class: "secondary" }, strings.typeNames[node.type], ...this.content.createBadges(node)),
                ...this.content.createNotes(node),
                html("div", { class: "actions" }, ...this.content.createFileButtons(node))));
    }

    private renderIncoming(node: IMetadataGraphNode): void {
        const { strings, site } = this.content;
        const items = site.getRelatedItems(node.id, "target");
        const affectedPages = findAffectedPages(site.graph, node.id);
        const isSameList = affectedPages?.pages.length === items.length && affectedPages.pages.every(({ throughId }) => !throughId);
        // A choice between two lists that are the same would only be confusing.
        const affected = isSameList && !affectedPages?.isInHeaderOrFooter ? undefined : affectedPages;
        const isPages = affected !== undefined && this.state.scope === "pages";
        const children: Node[] = [html("h2", { id: "incoming-heading", tabindex: -1 },
            !isPages ? format(strings.referencedBy, items.length)
                : affected.isInHeaderOrFooter ? strings.onMostPages : format(strings.pagesThatUse, affected.pages.length))];
        if (affected) {
            children.push(this.createScopeSwitch(items.length, affected, isPages));
        }
        if (isPages) {
            if (affected.isInHeaderOrFooter) {
                children.push(html("p", {}, strings.inHeaderOrFooter));
                if (affected.pages.length) {
                    children.push(html("p", {}, strings.pagesAlsoUse));
                }
            }
            const pages = affected.pages.flatMap(({ pageId, throughId }) => {
                const page = site.get(pageId);
                return page ? [{ node: page, through: site.get(throughId) }] : [];
            });
            children.push(...this.createGroups(pages, "pages", "target", () => [], ({ node: page, through }) =>
                this.content.createItemRow(page, `page-${page.id}`, false, ...through
                    ? [html("span", { class: "relationship" }, format(strings.through, through.name))]
                    : [])));
        } else {
            children.push(...this.createRelatedGroups(items, node.id, "incoming", "target"));
        }
        if (!isPages && !items.length) {
            children.push(html("p", { class: "secondary" }, strings.noReferencedBy));
        } else if (isPages && !affected.pages.length && !affected.isInHeaderOrFooter) {
            children.push(html("p", { class: "secondary" }, strings.noPages));
        }

        const mentions = isPages ? [] : site.getMentions(node.id);
        if (mentions.length) {
            children.push(
                html("h2", {}, format(strings.mentionedIn, mentions.length)),
                html("p", { class: "secondary" }, strings.mentionDescription),
                html("ul", { class: "group-box" }, ...mentions.map(item =>
                    this.content.createRow(item, node.id, "target", "mention", { isInGroup: false, hasLabels: false }))));
        }
        this.incoming.replaceChildren(...children);
    }

    private renderOutgoing(node: IMetadataGraphNode): void {
        const { strings, site } = this.content;
        const items = site.getRelatedItems(node.id, "source");
        this.outgoing.replaceChildren(
            html("h2", { id: "outgoing-heading", tabindex: -1 }, format(strings.references, items.length)),
            ...items.length
                ? this.createRelatedGroups(items, node.id, "outgoing", "source")
                : [html("p", { class: "secondary" }, strings.noReferences)]);
    }

    private createScopeSwitch(directCount: number, { pages, isInHeaderOrFooter }: IAffectedPages, isPages: boolean): HTMLElement {
        const { strings } = this.content;
        const createOption = (scope: ConnectionScope, label: string) => {
            const option = button(label, () => this.options.onScopeChanged(scope), { "data-focus-key": `scope-${scope}` });
            setPressed(option, isPages === (scope === "pages"));
            return option;
        };
        return html("div", { class: "segments", role: "group", "aria-label": strings.scopeGroup },
            createOption("direct", format(strings.scopeDirect, directCount)),
            createOption("pages", isInHeaderOrFooter ? strings.scopeMostPages : format(strings.scopePages, pages.length)));
    }

    private createRelatedGroups(items: readonly IRelatedItem[], nodeId: string, name: string, ownEnd: ReferenceEnd): HTMLElement[] {
        return this.createGroups(items, name, ownEnd,
            groupItems => this.content.haveSameLabels(groupItems) ? this.content.createLabels(groupItems[0]) : [],
            (item, groupItems) => this.content.createRow(
                item, nodeId, ownEnd, name, { isInGroup: true, hasLabels: !this.content.haveSameLabels(groupItems) }));
    }

    /**
     * Creates a box for each type, with a line to the item in the center.
     */
    private createGroups<T extends { node: IMetadataGraphNode; kind?: IRelatedItem["kind"] }>(
        items: readonly T[],
        name: string,
        ownEnd: ReferenceEnd,
        createHeadingLabels: (groupItems: readonly T[]) => HTMLElement[],
        createRow: (item: T, groupItems: readonly T[]) => HTMLElement
    ): HTMLElement[] {
        const { strings } = this.content;
        return [...groupByType(items)].map(([type, typeItems]) => {
            const key = `${name}-${type}`;
            const limit = this.limits.get(key) ?? FIRST_PAGE_SIZE;
            const headingId = `heading-${key}`;
            const list = html("ul", { "aria-labelledby": headingId, "data-list": key },
                ...typeItems.slice(0, limit).map(item => createRow(item, typeItems)));
            const group = html("div", { class: "group-box" },
                html("h3", { id: headingId },
                    this.content.createGlyph(type), html("span", {}, strings.typeNames[type]), " ",
                    html("span", { class: "count" }, String(typeItems.length)),
                    ...createHeadingLabels(typeItems).flatMap(label => [" ", label])),
                list);
            if (typeItems.length > limit) {
                group.append(this.content.createMoreButton("next", typeItems.length - limit, () => {
                    this.limits.set(key, limit + NEXT_PAGE_SIZE);
                    this.render(this.state);
                    this.element.querySelector<HTMLElement>(`[data-list="${key}"] > li:nth-child(${limit + 1}) button`)?.focus();
                }));
            }
            const isContent = typeItems.every(({ kind }) => kind === "content");
            this.connectors.push({
                group, end: ownEnd, line: svg("g", { class: "connector" },
                    svg("path", { class: `edge ${isContent ? "content" : "configuration"}` }), svg("path", { class: "connector-arrow" }))
            });
            return group;
        });
    }

    private highlightConnector(target: EventTarget | null): void {
        const group = target instanceof Element ? target.closest(".group-box") : undefined;
        this.connectors.forEach(connector => connector.line.classList.toggle("highlighted", connector.group === group));
    }

    /** Draws lines before the next frame, because several updates can happen at once. */
    private scheduleLines(): void {
        this.linesFrame = this.linesFrame ?? requestAnimationFrame(() => {
            this.linesFrame = undefined;
            this.drawLines();
        });
    }

    private drawLines(): void {
        const card = this.center.querySelector(".center-card");
        if (!card || this.stackedMedia.matches) {
            this.lines.classList.add("hidden");
            return;
        }
        this.lines.classList.remove("hidden");
        const view = this.element.getBoundingClientRect();
        const offsetX = this.element.scrollLeft - view.left;
        const offsetY = this.element.scrollTop - view.top;
        const center = card.getBoundingClientRect();
        const titleHeight = card.querySelector(".center-title")?.getBoundingClientRect();
        const centerY = (titleHeight ? titleHeight.top + titleHeight.height / 2 : center.top) + offsetY;
        // Reads all positions before it changes any line, so that the browser only calculates the layout once.
        const shapes = this.connectors.map(({ group, line, end }) => {
            const box = group.getBoundingClientRect();
            const heading = group.querySelector("h3")?.getBoundingClientRect() ?? box;
            const groupY = heading.top + heading.height / 2 + offsetY;
            return end === "target"
                ? { line, startX: box.right + offsetX, startY: groupY, endX: center.left + offsetX, endY: centerY }
                : { line, startX: center.right + offsetX, startY: centerY, endX: box.left + offsetX, endY: groupY };
        });
        for (const { line, startX, startY, endX, endY } of shapes) {
            const lineEndX = endX - ARROW_LENGTH;
            const middleX = (startX + lineEndX) / 2;
            line.children[0].setAttribute("d", `M${startX},${startY} C${middleX},${startY} ${middleX},${endY} ${lineEndX},${endY}`);
            line.children[1].setAttribute("d", `M${endX},${endY} l${-ARROW_LENGTH},${-ARROW_WIDTH} v${2 * ARROW_WIDTH} z`);
        }
    }

    /**
     * Moves between items with the arrow keys. Every control can also be reached with Tab.
     */
    private handleKeyDown(event: KeyboardEvent): void {
        const { key, target } = event;
        if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !(target instanceof HTMLElement)) {
            return;
        }
        if (key === "Backspace" && this.state.canGoBack) {
            event.preventDefault();
            this.options.onBack();
            return;
        }
        const getRows = (column: Element | null) => [...column?.querySelectorAll<HTMLElement>(".item-button") ?? []];
        const column = target.closest(".column, .center, .start");
        let next: HTMLElement | undefined;
        if (key === "ArrowDown" || key === "ArrowUp") {
            const rows = getRows(column);
            const current = target.closest(".item-row")?.querySelector<HTMLElement>(".item-button");
            const index = current ? rows.indexOf(current) : -1;
            next = key === "ArrowDown" ? rows[index + 1] : rows[index - 1];
        } else if (key === "ArrowLeft") {
            next = column === this.outgoing ? this.activeElement : column === this.center ? getRows(this.incoming)[0] : undefined;
        } else if (key === "ArrowRight") {
            next = column === this.incoming ? this.activeElement : column === this.center ? getRows(this.outgoing)[0] : undefined;
        }
        if (next) {
            event.preventDefault();
            next.focus();
        }
    }
}
