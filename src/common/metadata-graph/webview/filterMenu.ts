/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { matchesStates, NodeState } from "../graphFilter";
import { IMetadataGraphNode, ReferenceKind } from "../metadataGraphModel";
import { METADATA_NODE_TYPES, MetadataNodeType } from "../metadataTypes";
import { attachPopover, labeledButton } from "./controls";
import { button, format, html, svg } from "./dom";
import { ItemContent } from "./itemContent";

export interface IFilterState {
    hiddenTypes: MetadataNodeType[];
    hiddenKinds: ReferenceKind[];
    states: NodeState[];
    /** Hidden types that were shown to find their items in one of the states. */
    typesToHideAgain: MetadataNodeType[];
}

/** Sites often have so many of these that they crowd out the pages, templates, and snippets. */
export const DEFAULT_HIDDEN_TYPES: readonly MetadataNodeType[] = ["siteSetting", "webFile"];

/**
 * Chooses which items and references the views show. It also explains their icons and lines.
 */
export class FilterMenu {
    public readonly hiddenTypes = new Set<MetadataNodeType>(DEFAULT_HIDDEN_TYPES);
    public readonly hiddenKinds = new Set<ReferenceKind>();
    public readonly states = new Set<NodeState>();
    public readonly button: HTMLButtonElement;
    public readonly element: HTMLElement;
    /** Buttons that show the items in a state, for places where people see how many there are. */
    public readonly quickFilters: HTMLElement;

    private readonly typesToHideAgain = new Set<MetadataNodeType>();
    private readonly badge = html("span", { class: "filter-count", "aria-hidden": "true" });
    private readonly badgeText = html("span", { class: "visually-hidden" });
    private readonly body = html("div", {});

    /**
     * @param onChange Called when people change a filter. The state is the one that they turned on, if they did.
     */
    constructor(private readonly content: ItemContent, private readonly onChange: (state?: NodeState) => void) {
        const { strings } = content;
        // The popover opens because of the button's popovertarget attribute.
        this.button = labeledButton("filter", strings.filter, () => undefined, { "data-focus-key": "filter" });
        this.button.append(this.badge, " ", this.badgeText);
        this.element = html("div", { id: "filter-menu", class: "popover filter-menu", role: "dialog", "aria-label": strings.filter }, this.body);
        this.quickFilters = html("div", { class: "quick-filters", role: "group", "aria-label": strings.showOnly });
        attachPopover(this.button, this.element);
    }

    public restore(state: IFilterState | undefined): void {
        const restoreSet = <T>(items: Set<T>, values: readonly T[]) => {
            items.clear();
            values.forEach(value => items.add(value));
        };
        restoreSet(this.hiddenTypes, state?.hiddenTypes ?? DEFAULT_HIDDEN_TYPES);
        restoreSet(this.hiddenKinds, state?.hiddenKinds ?? []);
        restoreSet(this.states, state?.states ?? []);
        restoreSet(this.typesToHideAgain, state?.typesToHideAgain ?? []);
    }

    public getState(): IFilterState {
        return {
            hiddenTypes: [...this.hiddenTypes],
            hiddenKinds: [...this.hiddenKinds],
            states: [...this.states],
            typesToHideAgain: [...this.typesToHideAgain]
        };
    }

    public hides(node: IMetadataGraphNode): boolean {
        return this.hiddenTypes.has(node.type) || !matchesStates(node, this.states);
    }

    /** Turns off the filters that hide an item. */
    public show(node: IMetadataGraphNode): void {
        if (!matchesStates(node, this.states)) {
            this.states.clear();
            this.updateShownTypes();
        }
        this.hiddenTypes.delete(node.type);
        this.typesToHideAgain.delete(node.type);
        this.render();
    }

    /** Shows the filters that apply to the current site. */
    public render(): void {
        const { strings, site: { graph } } = this.content;
        const stateCounts: Record<NodeState, number> = {
            unreferenced: graph.nodes.filter(node => node.unreferenced).length,
            missing: graph.nodes.filter(node => node.missing).length
        };
        const states = (["unreferenced", "missing"] as const).filter(state => stateCounts[state] || this.states.has(state));
        const typeCounts = new Map<MetadataNodeType, number>();
        graph.nodes.forEach(({ type }) => typeCounts.set(type, (typeCounts.get(type) ?? 0) + 1));
        const types = METADATA_NODE_TYPES.filter(type => typeCounts.has(type));
        const stateNames: Record<NodeState, string> = { unreferenced: strings.unreferenced, missing: strings.notFound };

        this.body.replaceChildren(
            ...states.length ? [html("fieldset", {},
                html("legend", {}, strings.showOnly),
                ...states.map(state => this.createOption(`state-${state}`, this.states.has(state), isOn => this.setState(state, isOn),
                    html("span", {}, stateNames[state]), stateCounts[state])))] : [],
            html("fieldset", {},
                html("legend", {}, strings.itemTypes),
                html("div", { class: "options" }, ...types.map(type =>
                    this.createOption(`type-${type}`, !this.hiddenTypes.has(type), isOn => this.setType(type, isOn),
                        html("span", { class: "option-name" }, this.content.createGlyph(type), strings.typeNames[type]), typeCounts.get(type)))),
                html("div", { class: "actions" },
                    button(strings.showAll, () => this.setAllTypes(true), { "data-focus-key": "show-all" }),
                    button(strings.hideAll, () => this.setAllTypes(false), { "data-focus-key": "hide-all" }))),
            html("fieldset", {},
                html("legend", {}, strings.referenceTypes),
                this.createKindOption("configuration", strings.configurationReferences),
                this.createKindOption("content", strings.contentReferences)));

        this.quickFilters.replaceChildren(...states.map(state => {
            const label = format(state === "unreferenced" ? strings.unreferencedCount : strings.notFoundCount, stateCounts[state]);
            return button(label, () => {
                this.setState(state, !this.states.has(state));
            }, { class: `quick-filter ${state}`, "aria-pressed": String(this.states.has(state)), "data-focus-key": `quick-${state}` });
        }));

        const activeCount = this.states.size + this.hiddenKinds.size + types.filter(type => this.hiddenTypes.has(type)).length;
        this.badge.textContent = String(activeCount);
        this.badge.hidden = !activeCount;
        this.badgeText.textContent = activeCount ? format(strings.filtersOn, activeCount) : "";
    }

    private createOption(key: string, isOn: boolean, onChange: (isOn: boolean) => void, label: HTMLElement, count?: number): HTMLElement {
        const input = html("input", { type: "checkbox", checked: isOn, "data-focus-key": key });
        input.addEventListener("change", () => onChange(input.checked));
        return html("label", { class: "option" }, input, label, ...count === undefined ? [] : [" ", html("span", { class: "count" }, String(count))]);
    }

    private createKindOption(kind: ReferenceKind, label: string): HTMLElement {
        const line = svg("svg", { class: "line", viewBox: "0 0 24 10", "aria-hidden": "true" },
            svg("path", { class: `edge ${kind}`, d: "M0,5 H24" }));
        return this.createOption(`kind-${kind}`, !this.hiddenKinds.has(kind), isOn => {
            if (isOn) {
                this.hiddenKinds.delete(kind);
            } else {
                this.hiddenKinds.add(kind);
            }
            this.onChange();
        }, html("span", { class: "option-name" }, line, label));
    }

    private setType(type: MetadataNodeType, isShown: boolean): void {
        this.typesToHideAgain.delete(type);
        if (isShown) {
            this.hiddenTypes.delete(type);
        } else {
            this.hiddenTypes.add(type);
        }
        this.onChange();
    }

    private setAllTypes(areShown: boolean): void {
        METADATA_NODE_TYPES.forEach(type => areShown ? this.hiddenTypes.delete(type) : this.hiddenTypes.add(type));
        this.typesToHideAgain.clear();
        this.onChange();
    }

    private setState(state: NodeState, isOn: boolean): void {
        if (isOn) {
            this.states.add(state);
        } else {
            this.states.delete(state);
        }
        this.updateShownTypes();
        this.onChange(isOn ? state : undefined);
    }

    /**
     * Web files are hidden at first, but they're often the ones that nothing refers to. Types that have items in the
     * chosen states are shown until those filters are off.
     */
    private updateShownTypes(): void {
        this.typesToHideAgain.forEach(type => this.hiddenTypes.add(type));
        this.typesToHideAgain.clear();
        if (!this.states.size) {
            return;
        }
        for (const node of this.content.site.graph.nodes) {
            if (matchesStates(node, this.states) && this.hiddenTypes.delete(node.type)) {
                this.typesToHideAgain.add(node.type);
            }
        }
    }
}
