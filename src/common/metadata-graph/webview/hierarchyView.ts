/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { GraphHierarchy, HIERARCHY_PAGE_SIZE, IHierarchyItem } from "../graphHierarchy";
import { IPoint } from "../graphLayout";
import { html } from "./dom";
import { createClickHandler, IItemView, IItemViewCallbacks } from "./itemView";

export interface IHierarchyViewOptions extends IItemViewCallbacks {
    label: string;
    helpId: string;
    /** Creates the content of a card. Its text is what screen readers announce. */
    createCardContent(item: IHierarchyItem): Node[];
    /** Creates the content of a card that shows more of a long list. */
    createMoreContent(direction: MoreDirection, itemCount: number): Node[];
}

type MoreDirection = "previous" | "next";

/** Part of a long list of items that's shown. */
interface IRange {
    start: number;
    end: number;
}

interface ICard {
    key: string;
    /** Undefined for a card that shows more of the list that it's in. */
    item?: IHierarchyItem;
    showMore?: () => void;
    parentKey?: string;
    card: HTMLElement;
    branch: HTMLLIElement;
    level: number;
}

const ZOOM_STEP = 1.25;
const MIN_SCALE = 0.2;
const MAX_SCALE = 3;

/**
 * Shows items as cards in a tree that grows from left to right. Uses HTML instead of SVG so that people can
 * scroll, and so that long names wrap.
 */
export class HierarchyView implements IItemView {
    public readonly element: HTMLElement;

    private readonly tree: HTMLUListElement;
    private readonly handleItemClick: ReturnType<typeof createClickHandler>;
    private readonly cards = new Map<string, ICard>();
    private readonly expandedKeys = new Set<string>();
    /** Parts of long lists that are shown, by the key of the position above the list. */
    private readonly ranges = new Map<string, IRange>();
    private hierarchy: GraphHierarchy | undefined;
    private activeKey: string | undefined;
    private selectedId: string | undefined;
    private matchIds: ReadonlySet<string> | undefined;
    private scale = 1;

    constructor(private readonly options: IHierarchyViewOptions) {
        this.tree = html("ul", { class: "tree", role: "tree", "aria-label": options.label, "aria-describedby": options.helpId });
        this.element = html("div", { class: "hierarchy" }, this.tree);
        this.handleItemClick = createClickHandler(options);

        this.tree.addEventListener("click", event => this.handleClick(event));
        this.tree.addEventListener("mousedown", event => {
            if (event.detail > 1) {
                // Otherwise, a double-click also selects text on the card.
                event.preventDefault();
            }
        });
        this.tree.addEventListener("keydown", event => this.handleKeyDown(event));
        this.tree.addEventListener("focusin", event => this.setActiveCard(this.getCard(event.target)?.key));
        this.element.addEventListener("wheel", event => {
            // Browsers also report a pinch gesture as a wheel event with the Ctrl key.
            if (event.ctrlKey) {
                event.preventDefault();
                const { left, top } = this.element.getBoundingClientRect();
                this.setScale(this.scale * Math.exp(-event.deltaY * 0.01), { x: event.clientX - left, y: event.clientY - top });
            }
        }, { passive: false });
        // Opening a file beside the tree makes the tree narrower, which can hide the card that people are using.
        new ResizeObserver(() => (this.tree.querySelector(".card:focus") ?? this.tree.querySelector(".card[aria-selected='true']"))
            ?.scrollIntoView({ block: "nearest", inline: "nearest" })).observe(this.element);
    }

    /**
     * Draws a hierarchy, replacing what was drawn before. Positions that were expanded stay expanded.
     */
    public render(hierarchy: GraphHierarchy): void {
        this.hierarchy = hierarchy;
        this.cards.clear();
        const roots = hierarchy.getRoots();
        this.tree.replaceChildren(...roots.map((item, index) => this.createBranch(item, 1, index + 1, roots.length)));
        this.setActiveCard(this.activeKey && this.cards.has(this.activeKey) ? this.activeKey : roots[0]?.key);
        this.updateHighlight();
    }

    /**
     * Marks every position of the selected item, and the items that match a search.
     */
    public setHighlight(selectedId: string | undefined, matchIds: ReadonlySet<string> | undefined): void {
        this.selectedId = selectedId;
        this.matchIds = matchIds;
        this.updateHighlight();
    }

    public get activeElement(): HTMLElement | undefined {
        return this.activeKey ? this.cards.get(this.activeKey)?.card : undefined;
    }

    public getExpandedKeys(): string[] {
        return [...this.expandedKeys];
    }

    /**
     * Sets which positions are expanded the next time that a hierarchy is drawn.
     */
    public setExpandedKeys(keys: readonly string[]): void {
        this.expandedKeys.clear();
        this.ranges.clear();
        keys.forEach(key => this.expandedKeys.add(key));
    }

    /**
     * Expands what's above an item, and then scrolls to the item.
     */
    public reveal(nodeId: string): void {
        const isAtNode = ({ item }: ICard) => item?.node?.id === nodeId;
        const active = this.activeKey ? this.cards.get(this.activeKey) : undefined;
        let card = active && isAtNode(active) ? active : [...this.cards.values()].find(isAtNode);
        if (!card) {
            const item = this.hierarchy?.findItem(nodeId);
            const path: IHierarchyItem[] = [];
            for (let position = item; position; position = position.parent) {
                path.unshift(position);
            }
            path.forEach(position => this.showItem(position));
            card = item && this.cards.get(item.key);
        }
        if (card) {
            this.setActiveCard(card.key);
            this.updateHighlight();
            card.card.scrollIntoView({ block: "center", inline: "center" });
        }
    }

    public zoomIn(): void {
        this.setScale(this.scale * ZOOM_STEP);
    }

    public zoomOut(): void {
        this.setScale(this.scale / ZOOM_STEP);
    }

    /**
     * Scales the tree so that it's all visible, unless that would make it larger than its normal size.
     */
    public fit(): void {
        this.setScale(1);
        const { width, height } = this.tree.getBoundingClientRect();
        this.setScale(Math.min(1, this.element.clientWidth / width, this.element.clientHeight / height));
        this.element.scrollTo(0, 0);
    }

    /**
     * Changes the size of the tree without moving what people are looking at: the point under the pointer,
     * the current card if it's visible, or the center of the view.
     */
    private setScale(scale: number, pointer?: IPoint): void {
        const previousScale = this.scale;
        this.scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
        const view = this.element.getBoundingClientRect();
        const { scrollLeft, scrollTop } = this.element;
        const card = this.activeElement?.getBoundingClientRect();
        const isCardVisible = card && card.right > view.left && card.left < view.right && card.bottom > view.top && card.top < view.bottom;

        this.tree.style.setProperty("zoom", String(this.scale));
        if (!pointer && card && isCardVisible) {
            const scaledCard = this.activeElement?.getBoundingClientRect() ?? card;
            this.element.scrollTo(
                this.element.scrollLeft + scaledCard.left - card.left, this.element.scrollTop + scaledCard.top - card.top);
            return;
        }
        const anchor = pointer ?? { x: view.width / 2, y: view.height / 2 };
        const ratio = this.scale / previousScale;
        this.element.scrollTo((scrollLeft + anchor.x) * ratio - anchor.x, (scrollTop + anchor.y) * ratio - anchor.y);
    }

    private createBranch(item: IHierarchyItem, level: number, position: number, count: number): HTMLLIElement {
        const isExpandable = item.childIds.length > 0;
        const card = html("div", {
            class: `card type-${item.type}${item.node ? "" : " type-group"}${item.node?.missing ? " missing" : ""}`,
            role: "treeitem",
            tabindex: -1,
            "aria-level": level,
            "aria-posinset": position,
            "aria-setsize": count,
            "aria-selected": "false",
            "aria-expanded": isExpandable ? String(this.expandedKeys.has(item.key)) : undefined,
            "data-key": item.key,
            "data-focus-key": `card-${item.key}`
        }, ...this.options.createCardContent(item));
        if (isExpandable) {
            card.append(html("span", { class: "toggle", "data-count": item.childIds.length }));
        }
        const branch = html("li", { class: `branch ${item.kind}`, role: "none" }, card);
        const entry: ICard = { key: item.key, item, parentKey: item.parent?.key, card, branch, level };
        this.cards.set(item.key, entry);
        if (isExpandable && this.expandedKeys.has(item.key)) {
            branch.append(this.createChildren(item, level));
        }
        return branch;
    }

    private createChildren(item: IHierarchyItem, level: number): HTMLUListElement {
        const children = this.hierarchy?.getChildren(item) ?? [];
        const range = this.ranges.get(item.key);
        // Filters can make a list shorter than the part of it that was shown.
        const { start, end } = range && range.start < children.length ? range : { start: 0, end: HIERARCHY_PAGE_SIZE };
        const branches = children.slice(start, end)
            .map((child, index) => this.createBranch(child, level + 1, start + index + 1, children.length));
        if (start > 0) {
            const previousStart = Math.max(0, start - HIERARCHY_PAGE_SIZE);
            branches.unshift(this.createMoreBranch(item, level + 1, "previous", start, { start: previousStart, end }, children[start - 1]));
        }
        if (end < children.length) {
            branches.push(this.createMoreBranch(
                item, level + 1, "next", children.length - end, { start, end: end + HIERARCHY_PAGE_SIZE }, children[end]));
        }
        return html("ul", { role: "none" }, ...branches);
    }

    /**
     * Creates a card that shows more of a long list.
     * @param item Position above the list.
     * @param level Level of the list.
     * @param direction Side of the shown part that the card is on.
     * @param hiddenCount Number of items on that side that aren't shown.
     * @param range Part of the list to show when the card is used.
     * @param nextFocus Position that gets focus when the card is used, because it takes the card's place.
     */
    private createMoreBranch(
        item: IHierarchyItem, level: number, direction: MoreDirection, hiddenCount: number, range: IRange, nextFocus: IHierarchyItem
    ): HTMLLIElement {
        const key = `${item.key}\nmore:${direction}`;
        const card = html("div", {
            class: "card more", role: "treeitem", tabindex: -1, "aria-level": level, "data-key": key, "data-focus-key": `card-${key}`
        }, ...this.options.createMoreContent(direction, hiddenCount));
        const branch = html("li", { class: "branch", role: "none" }, card);
        const showMore = () => {
            this.showRange(item, range);
            this.cards.get(nextFocus.key)?.card.focus();
        };
        this.cards.set(key, { key, showMore, parentKey: item.key, card, branch, level });
        return branch;
    }

    /**
     * Shows another part of a long list.
     */
    private showRange(item: IHierarchyItem, range: IRange): void {
        this.ranges.set(item.key, range);
        const entry = this.cards.get(item.key);
        if (entry && this.expandedKeys.has(item.key)) {
            this.removeChildren(entry);
            entry.branch.append(this.createChildren(item, entry.level));
            this.updateHighlight();
        }
    }

    /**
     * Expands what's above a position, and shows the part of the list that it's in.
     */
    private showItem({ key, parent }: IHierarchyItem): void {
        if (!parent || this.cards.has(key)) {
            return;
        }
        const index = (this.hierarchy?.getChildren(parent) ?? []).findIndex(child => child.key === key);
        const start = Math.floor(index / HIERARCHY_PAGE_SIZE) * HIERARCHY_PAGE_SIZE;
        this.showRange(parent, { start, end: start + HIERARCHY_PAGE_SIZE });
        this.setExpanded(parent.key, true);
    }

    private removeChildren({ branch }: ICard): void {
        const list = branch.querySelector(":scope > ul");
        list?.querySelectorAll<HTMLElement>(".card").forEach(card => this.cards.delete(card.dataset.key ?? ""));
        list?.remove();
    }

    private setExpanded(key: string, isExpanded: boolean): void {
        const entry = this.cards.get(key);
        if (!entry?.item?.childIds.length || isExpanded === this.expandedKeys.has(key)) {
            return;
        }
        entry.card.setAttribute("aria-expanded", String(isExpanded));
        if (isExpanded) {
            this.expandedKeys.add(key);
            entry.branch.append(this.createChildren(entry.item, entry.level));
            this.updateHighlight();
        } else {
            const hadFocus = entry.branch.contains(document.activeElement) && document.activeElement !== entry.card;
            const isActiveHidden = this.activeKey?.startsWith(`${key}\n`);
            this.expandedKeys.delete(key);
            this.removeChildren(entry);
            if (isActiveHidden) {
                this.setActiveCard(key);
            }
            if (hadFocus) {
                entry.card.focus();
            }
        }
        this.options.onExpansionChanged?.();
    }

    private getCard(target: EventTarget | null): ICard | undefined {
        const key = target instanceof Element ? target.closest<HTMLElement>(".card")?.dataset.key : undefined;
        return key === undefined ? undefined : this.cards.get(key);
    }

    /**
     * Makes one card the tab stop, so that Tab moves past the tree instead of through every card.
     */
    private setActiveCard(key: string | undefined): void {
        this.activeElement?.setAttribute("tabindex", "-1");
        this.activeKey = key;
        this.activeElement?.setAttribute("tabindex", "0");
    }

    private updateHighlight(): void {
        // Only one position can be selected in the tree, but the item can be in several places.
        const isSelected = ({ item }: ICard) => this.selectedId !== undefined && item?.node?.id === this.selectedId;
        const active = this.activeKey ? this.cards.get(this.activeKey) : undefined;
        const selectedCard = active && isSelected(active) ? active : [...this.cards.values()].find(isSelected);
        this.cards.forEach(card => {
            card.card.setAttribute("aria-selected", String(card === selectedCard));
            card.card.classList.toggle("selected", isSelected(card));
            card.card.classList.toggle("match", card.item?.node !== undefined && (this.matchIds?.has(card.item.node.id) ?? false));
        });
    }

    /**
     * Expands or collapses a card that isn't an item, or shows more of a long list.
     */
    private toggle({ key, showMore }: ICard): void {
        if (showMore) {
            showMore();
        } else {
            this.setExpanded(key, !this.expandedKeys.has(key));
        }
    }

    private handleClick(event: MouseEvent): void {
        const card = this.getCard(event.target);
        if (!card) {
            return;
        }
        const isToggle = event.target instanceof Element && event.target.closest(".toggle") !== null;
        if (isToggle || !card.item?.node) {
            this.toggle(card);
        } else {
            this.handleItemClick(event, card.item.node.id);
        }
    }

    private handleKeyDown(event: KeyboardEvent): void {
        const card = this.getCard(event.target);
        if (!card || event.ctrlKey || event.metaKey || event.altKey) {
            return;
        }

        const { key, item, parentKey } = card;
        const focusAt = (getIndex: (current: number, last: number) => number) => {
            const cards = [...this.tree.querySelectorAll<HTMLElement>(".card")];
            cards[getIndex(cards.indexOf(card.card), cards.length - 1)]?.focus();
        };
        const isExpanded = this.expandedKeys.has(key);
        const actions: Record<string, () => void> = {
            ArrowDown: () => focusAt((current, last) => Math.min(current + 1, last)),
            ArrowUp: () => focusAt(current => Math.max(current - 1, 0)),
            Home: () => focusAt(() => 0),
            End: () => focusAt((_, last) => last),
            ArrowRight: () => {
                if (isExpanded) {
                    focusAt(current => current + 1);
                } else {
                    this.setExpanded(key, true);
                }
            },
            ArrowLeft: () => {
                if (isExpanded) {
                    this.setExpanded(key, false);
                } else if (parentKey) {
                    this.cards.get(parentKey)?.card.focus();
                }
            },
            Enter: () => item?.node ? this.options.onActivate(item.node.id) : this.toggle(card),
            " ": () => item?.node ? this.options.onSelect(item.node.id) : this.toggle(card),
            Escape: () => this.options.onClearSelection(),
            "+": () => this.zoomIn(),
            "=": () => this.zoomIn(),
            "-": () => this.zoomOut(),
            "0": () => this.fit()
        };
        const action = actions[event.key];
        if (action) {
            event.preventDefault();
            action();
        }
    }
}
