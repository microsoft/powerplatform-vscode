/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { button, html } from "./dom";
import { icon, UiIcon } from "./uiIcons";

/** Space between a button and its popover. */
const POPOVER_GAP = 4;
const POPOVER_MARGIN = 8;

type Attributes = Parameters<typeof button>[2];

/**
 * Creates a button with only an icon. Its label is what screen readers announce, and what its tooltip shows.
 */
export function iconButton(iconName: UiIcon, label: string, onClick: () => void, attributes: Attributes = {}): HTMLButtonElement {
    const element = button("", onClick, { class: "icon-button", "aria-label": label, "data-tip": label, ...attributes });
    element.append(icon(iconName));
    return element;
}

/**
 * Creates a button with an icon and a label. The label is hidden in narrow windows, where a tooltip shows it instead.
 */
export function labeledButton(iconName: UiIcon, label: string, onClick: () => void, attributes: Attributes = {}): HTMLButtonElement {
    const element = button("", onClick, { class: "icon-button labeled", "data-tip": label, ...attributes });
    element.append(icon(iconName), html("span", { class: "label" }, label));
    return element;
}

export function setPressed(element: HTMLButtonElement, isPressed: boolean): void {
    element.setAttribute("aria-pressed", String(isPressed));
}

/**
 * Opens a popover next to a button. The browser closes it with Escape or a click outside it, and then returns focus.
 */
export function attachPopover(opener: HTMLButtonElement, popover: HTMLElement, onOpen?: () => void): void {
    popover.setAttribute("popover", "auto");
    opener.setAttribute("popovertarget", popover.id);
    opener.setAttribute("aria-haspopup", "dialog");
    opener.setAttribute("aria-expanded", "false");
    popover.addEventListener("beforetoggle", event => {
        if ((event as ToggleEvent).newState === "open") {
            onOpen?.();
        }
    });
    popover.addEventListener("toggle", event => {
        const isOpen = (event as ToggleEvent).newState === "open";
        opener.setAttribute("aria-expanded", String(isOpen));
        if (isOpen) {
            moveBeside(popover, opener);
        }
    });
    window.addEventListener("resize", () => {
        if (popover.matches(":popover-open")) {
            moveBeside(popover, opener);
        }
    });
}

function moveBeside(popover: HTMLElement, opener: HTMLElement): void {
    const { clientWidth, clientHeight } = document.documentElement;
    const { right, top, bottom } = opener.getBoundingClientRect();
    const isBelow = clientHeight - bottom >= top;
    popover.style.maxHeight = `${(isBelow ? clientHeight - bottom : top) - POPOVER_GAP - POPOVER_MARGIN}px`;
    popover.style.top = isBelow ? `${bottom + POPOVER_GAP}px` : "auto";
    popover.style.bottom = isBelow ? "auto" : `${clientHeight - top + POPOVER_GAP}px`;
    const { width } = popover.getBoundingClientRect();
    popover.style.left = `${Math.max(POPOVER_MARGIN, Math.min(right - width, clientWidth - width - POPOVER_MARGIN))}px`;
}
