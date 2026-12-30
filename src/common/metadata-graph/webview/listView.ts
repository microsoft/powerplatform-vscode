/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { IMetadataGraphNode } from "../metadataGraphModel";
import { html, scrollToCenter } from "./dom";
import { ItemContent } from "./itemContent";
import { createClickHandler, IItemView, IItemViewCallbacks } from "./itemView";
import { icon } from "./uiIcons";

export type ListColumn = "name" | "type" | "references" | "referencedBy";

export interface IListSort {
    column: ListColumn;
    isDescending: boolean;
}

export interface IListViewOptions extends IItemViewCallbacks {
    helpId: string;
    onSortChanged(): void;
}

/** Number of rows to show at first. Showing thousands of them at once would freeze the view. */
const PAGE_SIZE = 1000;

/**
 * Shows items as rows of a table that people can sort.
 */
export class ListView implements IItemView {
    public readonly element: HTMLElement;
    /** Undefined to keep the order of the graph, which has the items of a type together. */
    public sort: IListSort | undefined;

    private readonly handleClick: ReturnType<typeof createClickHandler>;
    private nodes: IMetadataGraphNode[] = [];
    private selectedId: string | undefined;
    /** Part of the list that's shown. */
    private range = { start: 0, end: PAGE_SIZE };

    constructor(private readonly content: ItemContent, private readonly options: IListViewOptions) {
        this.element = html("div", { class: "list" });
        this.handleClick = createClickHandler(options);
    }

    public get activeElement(): HTMLElement | undefined {
        return this.element.querySelector<HTMLElement>("tr.selected button") ?? this.element.querySelector<HTMLElement>("button") ?? undefined;
    }

    public render(nodes: readonly IMetadataGraphNode[], selectedId: string | undefined, shouldKeepRange = false): void {
        this.nodes = this.sortNodes(nodes);
        this.selectedId = selectedId;
        if (!shouldKeepRange) {
            this.range = { start: 0, end: PAGE_SIZE };
        }
        this.draw();
    }

    public reveal(nodeId: string): void {
        const index = this.nodes.findIndex(node => node.id === nodeId);
        if (index >= 0 && (index < this.range.start || index >= this.range.end)) {
            const start = Math.floor(index / PAGE_SIZE) * PAGE_SIZE;
            this.range = { start, end: start + PAGE_SIZE };
            this.draw();
        }
        const row = this.element.querySelector("tr.selected");
        if (row) {
            scrollToCenter(this.element, row);
        }
    }

    private sortNodes(nodes: readonly IMetadataGraphNode[]): IMetadataGraphNode[] {
        if (!this.sort) {
            return [...nodes];
        }
        const { column, isDescending } = this.sort;
        const collator = new Intl.Collator(document.documentElement.lang || undefined, { numeric: true });
        const { site, strings } = this.content;
        const keys = new Map(nodes.map(node => {
            const counts = site.getCounts(node.id);
            return [node.id, {
                name: node.name, type: strings.typeNames[node.type], references: counts.outgoing, referencedBy: counts.incoming
            }[column]];
        }));
        const compare = (first: IMetadataGraphNode, second: IMetadataGraphNode) => {
            const [firstKey, secondKey] = [keys.get(first.id) ?? "", keys.get(second.id) ?? ""];
            const order = typeof firstKey === "number" && typeof secondKey === "number"
                ? firstKey - secondKey
                : collator.compare(String(firstKey), String(secondKey));
            return (isDescending ? -order : order) || collator.compare(first.name, second.name);
        };
        return [...nodes].sort(compare);
    }

    private createHeader(column: ListColumn, label: string): HTMLElement {
        const isSorted = this.sort?.column === column;
        const isDescending = isSorted && this.sort?.isDescending === true;
        const isNumber = column === "references" || column === "referencedBy";
        const header = html("button", { type: "button", class: "sort-button", "data-focus-key": `sort-${column}` },
            label, ...isSorted ? [icon(isDescending ? "sortDown" : "sortUp")] : []);
        header.addEventListener("click", () => {
            // People sort by a number to find the items that have the most references.
            this.sort = { column, isDescending: isSorted ? !isDescending : isNumber };
            this.render(this.nodes, this.selectedId);
            this.element.querySelector<HTMLElement>(`[data-focus-key="sort-${column}"]`)?.focus();
            this.options.onSortChanged();
        });
        return html("th", {
            scope: "col", class: isNumber ? "number" : undefined, "aria-sort": isSorted ? isDescending ? "descending" : "ascending" : undefined
        }, header);
    }

    private createRow(node: IMetadataGraphNode, index: number): HTMLElement {
        const { strings, site } = this.content;
        const counts = site.getCounts(node.id);
        const isSelected = node.id === this.selectedId;
        const name = html("button", {
            type: "button", class: "item-button", "data-focus-key": `item-${node.id}`, "aria-current": isSelected ? "true" : undefined
        }, this.content.createGlyph(node.type), html("span", { class: "item-text" },
            html("span", { class: "item-name" }, node.name), " ", ...this.content.createBadges(node)));
        name.addEventListener("click", event => this.handleClick(event, node.id));
        name.addEventListener("keydown", event => {
            if (event.key === "Enter") {
                // As in the other views, Enter opens the file. Space selects the item, because it's a click.
                event.preventDefault();
                this.options.onActivate(node.id);
            }
        });
        return html("tr", { class: isSelected ? "selected" : undefined, "aria-rowindex": index + 2 },
            html("th", { scope: "row" }, name),
            html("td", {}, strings.typeNames[node.type]),
            html("td", { class: "number" }, String(counts.outgoing)),
            html("td", { class: "number" }, String(counts.incoming)));
    }

    private draw(): void {
        const { strings } = this.content;
        const { start, end } = this.range;
        const count = this.nodes.length;
        const showRange = (range: { start: number; end: number }, focusedNode: IMetadataGraphNode) => {
            this.range = range;
            this.draw();
            this.element.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(`item-${focusedNode.id}`)}"]`)?.focus();
        };
        this.element.replaceChildren(html("table", { "aria-rowcount": count + 1, "aria-describedby": this.options.helpId },
            html("caption", { class: "visually-hidden" }, strings.graphLabel),
            html("thead", {}, html("tr", { "aria-rowindex": 1 },
                this.createHeader("name", strings.nameColumn),
                this.createHeader("type", strings.typeColumn),
                this.createHeader("references", strings.referencesColumn),
                this.createHeader("referencedBy", strings.referencedByColumn))),
            html("tbody", {}, ...this.nodes.slice(start, end).map((node, index) => this.createRow(node, start + index)))));
        if (start > 0) {
            this.element.prepend(this.content.createMoreButton("previous", start,
                () => showRange({ start: Math.max(0, start - PAGE_SIZE), end }, this.nodes[start - 1])));
        }
        if (end < count) {
            this.element.append(this.content.createMoreButton("next", count - end,
                () => showRange({ start, end: end + PAGE_SIZE }, this.nodes[end])));
        }
    }
}
