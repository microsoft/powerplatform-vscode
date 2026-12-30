/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { html } from "./dom";

const TOOLTIP_ID = "item-tooltip";
const SHOW_DELAY_IN_MS = 500;
/** Long enough to move the pointer from an item to its tooltip. */
const HIDE_DELAY_IN_MS = 200;
const GAP = 8;
const MODIFIER_KEYS = ["Control", "Shift", "Alt", "Meta"];

/**
 * Describes an item, or names a button that only has an icon, when the pointer or keyboard focus stays on it. As WCAG 1.4.13 requires, people can hide the
 * tooltip with Escape, and it stays while the pointer is on it, so that its text can be read with a magnifier.
 * @see https://www.w3.org/WAI/WCAG22/Understanding/content-on-hover-or-focus.html
 */
export class ItemTooltip {
    public readonly element = html("div", { id: TOOLTIP_ID, class: "tooltip", role: "tooltip", hidden: true });

    private owner: Element | undefined;
    private pointer = { x: 0, y: 0 };
    private timer: ReturnType<typeof setTimeout> | undefined;

    /**
     * @param createContent Creates the description of an item.
     */
    constructor(private readonly createContent: (nodeId: string) => Node[]) {
        this.element.addEventListener("pointerenter", () => clearTimeout(this.timer));
        this.element.addEventListener("pointerleave", () => this.hideSoon());
        window.addEventListener("blur", () => this.hide());
        // Listens before the views do, so that the first Escape hides the tooltip and keeps the selection.
        document.addEventListener("keydown", event => {
            if (MODIFIER_KEYS.includes(event.key)) {
                return;
            }
            if (event.key === "Escape" && this.owner) {
                event.preventDefault();
                event.stopPropagation();
            }
            this.hide();
        }, true);
    }

    /**
     * Shows tooltips for the items in a view, which are the elements that have a node ID, and for icon buttons.
     */
    public attach(view: Element): void {
        view.addEventListener("pointermove", event => {
            this.pointer = { x: (event as PointerEvent).clientX, y: (event as PointerEvent).clientY };
        });
        view.addEventListener("pointerover", event => {
            const { pointerType, buttons, target, relatedTarget } = event as PointerEvent;
            const item = getItem(target);
            if (pointerType === "touch" || buttons || item === getItem(relatedTarget)) {
                return;
            }
            if (item && item === this.owner) {
                clearTimeout(this.timer);
            } else if (item) {
                this.showSoon(() => this.getItemAtPointer());
            } else {
                this.hideSoon();
            }
        });
        view.addEventListener("pointerleave", () => this.hideSoon());
        view.addEventListener("pointerdown", () => this.hide());
        view.addEventListener("focusin", event => {
            const item = getItem(event.target);
            if (item?.matches(":focus-visible")) {
                this.showSoon(() => item);
            }
        });
        view.addEventListener("focusout", () => this.hide());
        for (const type of ["scroll", "wheel"]) {
            view.addEventListener(type, () => {
                // Moving focus can scroll the view just before the tooltip for the new item appears.
                if (this.owner) {
                    this.hide();
                }
            }, { passive: true });
        }
    }

    public hide(): void {
        clearTimeout(this.timer);
        this.owner?.removeAttribute("aria-describedby");
        this.owner = undefined;
        this.element.hidden = true;
    }

    private hideSoon(): void {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.hide(), HIDE_DELAY_IN_MS);
    }

    private showSoon(getOwner: () => Element | undefined): void {
        clearTimeout(this.timer);
        if (this.owner) {
            // Otherwise, the last item's tooltip would stay next to the new item until the delay ends.
            this.hide();
        }
        this.timer = setTimeout(() => this.show(getOwner()), SHOW_DELAY_IN_MS);
    }

    private show(owner: Element | undefined): void {
        const nodeId = owner?.getAttribute("data-node-id");
        const tip = owner?.getAttribute("data-tip");
        if (!owner?.isConnected || (!nodeId && !tip) || isLabelVisible(owner)) {
            return;
        }
        this.element.replaceChildren(...nodeId ? this.createContent(nodeId) : [tip ?? ""]);
        this.element.hidden = false;
        this.owner = owner;
        if (nodeId) {
            // The tip of a button is also its name, so screen readers would read it twice.
            owner.setAttribute("aria-describedby", TOOLTIP_ID);
        }
        // In the graph, an item also includes its name, which can be much wider than its circle.
        this.moveBeside(owner.querySelector(":scope > .shape") ?? owner);
    }

    /** Finds the item under the pointer. In the graph, names can cover other items, so circles take priority. */
    private getItemAtPointer(): Element | undefined {
        const elements = document.elementsFromPoint(this.pointer.x, this.pointer.y);
        return getItem(elements.find(element => element.matches(".graph .shape")) ?? elements[0]);
    }

    /**
     * Puts the tooltip beside an item, or above or below it when there's no space, so that it doesn't cover the item.
     */
    private moveBeside(item: Element): void {
        const { left, right, top, bottom } = item.getBoundingClientRect();
        const { width, height } = this.element.getBoundingClientRect();
        const { clientWidth, clientHeight } = document.documentElement;
        // The tip of a button goes below or above it. Beside it, the tip would cover the next button.
        const isButton = item.hasAttribute("data-tip");
        const fitsRight = !isButton && right + GAP + width <= clientWidth;
        const fitsLeft = !isButton && left - GAP - width >= 0;
        let position = { x: fitsRight ? right + GAP : left - GAP - width, y: top };
        if (!fitsRight && !fitsLeft) {
            position = { x: left, y: bottom + GAP + height <= clientHeight ? bottom + GAP : top - GAP - height };
        }
        this.element.style.left = `${Math.max(0, Math.min(position.x, clientWidth - width))}px`;
        this.element.style.top = `${Math.max(0, Math.min(position.y, clientHeight - height))}px`;
    }
}

function getItem(target: EventTarget | null | undefined): Element | undefined {
    return target instanceof Element ? target.closest("[data-node-id], [data-tip]") ?? undefined : undefined;
}

/** Checks whether a button shows its label. In a narrow window, it only shows its icon. */
function isLabelVisible(owner: Element): boolean {
    return (owner.querySelector(":scope > .label")?.getBoundingClientRect().width ?? 0) > 1;
}
