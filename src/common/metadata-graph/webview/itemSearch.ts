/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { IMetadataGraphNode } from "../metadataGraphModel";
import { searchItems } from "../searchItems";
import { iconButton } from "./controls";
import { format, html } from "./dom";
import { ItemContent } from "./itemContent";
import { icon } from "./uiIcons";

export interface IItemSearchOptions {
    /** Checks whether to list the results below the field. The list view shows them itself. */
    shouldListResults(): boolean;
    onQueryChanged(query: string): void;
    onChoose(nodeId: string): void;
}

const LISTBOX_ID = "search-results";
const MAX_RESULTS = 50;

/**
 * Finds items by name in every type, also the ones that filters hide.
 * @see https://www.w3.org/WAI/ARIA/apg/patterns/combobox/
 */
export class ItemSearch {
    public readonly element: HTMLElement;

    private readonly input: HTMLInputElement;
    private readonly clearButton: HTMLButtonElement;
    private readonly listbox: HTMLElement;
    private readonly more = html("p", { class: "secondary", hidden: true });
    private readonly popup: HTMLElement;
    private results: IMetadataGraphNode[] = [];
    private activeIndex = -1;

    constructor(private readonly content: ItemContent, private readonly options: IItemSearchOptions) {
        const { strings } = content;
        this.input = html("input", {
            type: "text", role: "combobox", autocomplete: "off", spellcheck: "false", placeholder: strings.search,
            "aria-label": strings.search, "aria-autocomplete": "list", "aria-expanded": "false", "aria-controls": LISTBOX_ID
        });
        this.clearButton = iconButton("close", strings.clearSearch, () => {
            this.setQuery("");
            this.options.onQueryChanged("");
            this.input.focus();
        }, { hidden: true });
        this.listbox = html("div", { id: LISTBOX_ID, role: "listbox", "aria-label": strings.searchResults });
        this.popup = html("div", { class: "search-popup", hidden: true }, this.listbox, this.more);
        this.element = html("div", { class: "search" }, icon("search"), this.input, this.clearButton, this.popup);

        this.input.addEventListener("input", () => {
            this.clearButton.hidden = !this.input.value;
            this.options.onQueryChanged(this.query);
            this.showResults();
        });
        this.input.addEventListener("keydown", event => this.handleKeyDown(event));
        this.input.addEventListener("blur", () => this.close());
        this.input.addEventListener("click", () => this.showResults());
        // Keeps focus in the field, which would close the results before the click.
        this.popup.addEventListener("mousedown", event => event.preventDefault());
        this.listbox.addEventListener("click", event => {
            const option = event.target instanceof Element ? event.target.closest<HTMLElement>("[role=option]") : undefined;
            this.choose(this.results[Number(option?.dataset.index)]);
        });
    }

    public get query(): string {
        return this.input.value.trim();
    }

    /** Changes the text without looking for it. */
    public setQuery(query: string): void {
        this.input.value = query;
        this.clearButton.hidden = !query;
        this.close();
    }

    private showResults(): void {
        const matches = searchItems(this.content.site.graph.nodes, this.query);
        this.results = matches.slice(0, MAX_RESULTS);
        if (!this.query || !this.options.shouldListResults()) {
            this.close();
            return;
        }
        const { strings } = this.content;
        this.listbox.replaceChildren(...this.results.map((node, index) => this.createOption(node, index)));
        const moreCount = matches.length - this.results.length;
        this.more.textContent = matches.length ? format(strings.moreResults, moreCount) : strings.noResults;
        this.more.hidden = matches.length > 0 && moreCount === 0;
        this.popup.hidden = false;
        this.input.setAttribute("aria-expanded", String(this.results.length > 0));
        this.setActive(this.results.length ? 0 : -1);
    }

    private createOption(node: IMetadataGraphNode, index: number): HTMLElement {
        const start = node.name.toLocaleLowerCase().indexOf(this.query.toLocaleLowerCase());
        const end = start + this.query.length;
        return html("div", { id: `search-result-${index}`, role: "option", "aria-selected": "false", "data-index": index },
            this.content.createGlyph(node.type),
            html("span", { class: "item-name" }, node.name.slice(0, start), html("b", {}, node.name.slice(start, end)), node.name.slice(end)), " ",
            html("span", { class: "secondary" }, this.content.getTypeName(node)));
    }

    private close(): void {
        this.popup.hidden = true;
        this.input.setAttribute("aria-expanded", "false");
        this.setActive(-1);
    }

    private setActive(index: number): void {
        this.listbox.children[this.activeIndex]?.setAttribute("aria-selected", "false");
        this.activeIndex = index;
        const option = this.listbox.children[index];
        if (option) {
            option.setAttribute("aria-selected", "true");
            option.scrollIntoView({ block: "nearest" });
            this.input.setAttribute("aria-activedescendant", option.id);
        } else {
            this.input.removeAttribute("aria-activedescendant");
        }
    }

    private choose(node: IMetadataGraphNode | undefined): void {
        if (node) {
            this.close();
            this.options.onChoose(node.id);
        }
    }

    private handleKeyDown(event: KeyboardEvent): void {
        const isOpen = !this.popup.hidden;
        const count = this.results.length;
        if (event.key === "Enter") {
            this.choose(this.results[isOpen ? this.activeIndex : 0]);
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            if (!isOpen) {
                this.showResults();
            } else if (count) {
                this.setActive((this.activeIndex + (event.key === "ArrowDown" ? 1 : -1) + count) % count);
            }
        } else if (event.key === "Escape" && isOpen) {
            this.close();
        } else if (event.key === "Escape" && this.input.value) {
            this.setQuery("");
            this.options.onQueryChanged("");
        } else {
            return;
        }
        event.preventDefault();
    }
}
