/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { MetadataNodeType } from "../metadataTypes";

type Attributes = Record<string, string | number | boolean | undefined>;

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

/** Size of an icon relative to the radius of its circle. */
const ICON_SCALE = 1.2;

function applyAttributes(element: Element, attributes: Attributes): void {
    for (const [name, value] of Object.entries(attributes)) {
        if (value !== undefined && value !== false) {
            element.setAttribute(name, value === true ? "" : String(value));
        }
    }
}

/**
 * Creates an HTML element. Text is always added as text nodes, never as markup.
 */
export function html<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    attributes: Attributes = {},
    ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
    const element = document.createElement(tag);
    applyAttributes(element, attributes);
    element.append(...children);
    return element;
}

/**
 * Creates an SVG element.
 */
export function svg<K extends keyof SVGElementTagNameMap>(
    tag: K,
    attributes: Attributes = {},
    ...children: (Node | string)[]
): SVGElementTagNameMap[K] {
    const element = document.createElementNS(SVG_NAMESPACE, tag);
    applyAttributes(element, attributes);
    element.append(...children);
    return element;
}

/**
 * Creates the circle and type icon that represent an item.
 */
export function createNodeShape(type: MetadataNodeType, radius: number): SVGElement[] {
    const size = radius * ICON_SCALE;
    return [
        svg("circle", { class: "shape", r: radius }),
        svg("use", { href: `#icon-${type}`, x: -size / 2, y: -size / 2, width: size, height: size })
    ];
}

/**
 * Creates a button that runs an action.
 */
export function button(label: string, onClick: (event: MouseEvent) => void, attributes: Attributes = {}): HTMLButtonElement {
    const element = html("button", { type: "button", ...attributes }, label);
    element.addEventListener("click", onClick);
    return element;
}

/**
 * Scrolls a view so that an element is in its center. Centering it with Element.scrollIntoView would also scroll the
 * element that VS Code puts around a webview, and the whole page would move up by a few pixels.
 */
export function scrollToCenter(view: Element, element: Element): void {
    const viewBox = view.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    view.scrollBy(
        box.left + box.width / 2 - viewBox.left - viewBox.width / 2,
        box.top + box.height / 2 - viewBox.top - viewBox.height / 2);
    // In a narrow window, the page scrolls too, and the view can be outside the window.
    element.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/**
 * Fills in the placeholders of a localized string.
 */
export function format(template: string, ...values: (string | number)[]): string {
    return template.replace(/\{(\d+)\}/g, (placeholder, index) => String(values[Number(index)] ?? placeholder));
}
