/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { IMetadataGraphNode } from "../metadataGraphModel";
import { IRelatedItem, ReferenceEnd } from "../siteItems";
import { iconButton } from "./controls";
import { button, format, html } from "./dom";
import { ItemContent } from "./itemContent";

/** Number of references to show at first. Showing thousands of them at once would freeze the view. */
const PAGE_SIZE = 200;

type ListName = "incoming" | "outgoing" | "mention";

/**
 * Describes the selected item next to the views that show many items.
 */
export class DetailsPanel {
    public readonly element = html("section", { class: "panel details", "aria-labelledby": "details-heading", hidden: true });

    private readonly limits = new Map<ListName, number>();
    private nodeId: string | undefined;

    constructor(
        private readonly content: ItemContent,
        private readonly options: { onClose(): void; onSeeConnections(): void }
    ) { }

    public render(node: IMetadataGraphNode | undefined): void {
        if (node?.id !== this.nodeId) {
            this.limits.clear();
            this.element.scrollTop = 0;
        }
        this.nodeId = node?.id;
        if (!node) {
            this.element.replaceChildren();
            return;
        }
        const { strings, site } = this.content;
        this.element.replaceChildren(
            html("div", { class: "details-title" },
                this.content.createGlyph(node.type),
                html("h2", { id: "details-heading", tabindex: -1 }, node.name),
                iconButton("close", strings.clearSelection, () => this.options.onClose(), { "data-focus-key": "clear-selection" })),
            html("p", { class: "secondary" }, strings.typeNames[node.type], ...this.content.createBadges(node)),
            ...this.content.createNotes(node),
            html("div", { class: "actions" },
                ...this.content.createFileButtons(node),
                button(strings.seeConnections, () => this.options.onSeeConnections(), { "data-focus-key": "see-connections" })),
            ...this.createList(node, "mention", site.getMentions(node.id), "target", strings.mentionedIn),
            ...this.createList(node, "incoming", site.getRelatedItems(node.id, "target"), "target", strings.referencedBy),
            ...this.createList(node, "outgoing", site.getRelatedItems(node.id, "source"), "source", strings.references));
    }

    private createList(
        node: IMetadataGraphNode, name: ListName, items: readonly IRelatedItem[], ownEnd: ReferenceEnd, heading: string
    ): Node[] {
        if (name === "mention" && !items.length) {
            return [];
        }
        const { strings } = this.content;
        const limit = this.limits.get(name) ?? PAGE_SIZE;
        const children: Node[] = [
            html("h3", {}, format(heading, items.length)),
            ...name === "mention" ? [html("p", { class: "secondary" }, strings.mentionDescription)] : [],
            items.length
                ? html("ul", { "data-list": name }, ...items.slice(0, limit).map(item =>
                    this.content.createRow(item, node.id, ownEnd, name, { isInGroup: false, hasLabels: true })))
                : html("p", { class: "secondary" }, strings.none)
        ];
        if (items.length > limit) {
            children.push(this.content.createMoreButton("next", items.length - limit, () => {
                this.limits.set(name, limit + PAGE_SIZE);
                this.render(node);
                this.element.querySelector<HTMLElement>(`[data-list="${name}"] > li:nth-child(${limit + 1}) button`)?.focus();
            }));
        }
        return children;
    }
}
