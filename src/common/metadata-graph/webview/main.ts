/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { filterGraph, IGraphElements } from "../graphFilter";
import { GraphHierarchy, HierarchyMode, IExpansion, IHierarchyItem, MAX_EXPANDED_ITEMS } from "../graphHierarchy";
import { Direction, getDegrees, IPoint, layoutGraph } from "../graphLayout";
import {
    IMetadataGraph,
    IMetadataGraphNode,
    IReferenceLocation,
    MetadataGraphHostMessage,
    MetadataGraphWebviewMessage,
    ReferenceKind
} from "../metadataGraphModel";
import type { IMetadataGraphStrings } from "../metadataGraphStrings";
import { METADATA_NODE_TYPES, MetadataNodeType } from "../metadataTypes";
import { runInSlices } from "../timeSlicing";
import { button, createNodeShape, format, html, svg } from "./dom";
import { GraphView } from "./graphView";
import { HierarchyView } from "./hierarchyView";
import { ItemTooltip } from "./itemTooltip";
import { createClickHandler, IItemView } from "./itemView";
import { createTypeSymbols } from "./typeIcons";

type ViewMode = "hierarchy" | "graph" | "list";

/** View state that survives when VS Code hides and recreates the webview. */
interface IViewState {
    siteName: string;
    viewMode: ViewMode;
    hiddenTypes: MetadataNodeType[];
    hiddenKinds: ReferenceKind[];
    unreferencedOnly: boolean;
    /** Hidden types that were shown to find their unreferenced items. */
    typesToHideAgain: MetadataNodeType[];
    followsEditor: boolean;
    /** Number of references to follow from the selected item. 0 shows every item. */
    depth: number;
    query: string;
    selectedId?: string;
    hierarchyMode: HierarchyMode;
    expandedKeys: string[];
}

/** An item that's at the other end of a reference. */
interface IRelatedItem {
    node: IMetadataGraphNode;
    /** Columns, Liquid tags, or attributes that make the reference. */
    via: string[];
    location?: IReferenceLocation;
}

interface IReferenceCounts {
    outgoing: number;
    incoming: number;
}

const EMPTY_GRAPH: IMetadataGraph = { siteName: "", nodes: [], edges: [], mentions: [], checkedTypes: [] };
const HELP_ID = "view-help";
const HIERARCHY_MODES: readonly HierarchyMode[] = ["structure", "usage"];
const DEFAULT_HIERARCHY_MODE: HierarchyMode = "usage";
/** Sites often have so many of these that they crowd out the pages, templates, and snippets. */
const DEFAULT_HIDDEN_TYPES: readonly MetadataNodeType[] = ["siteSetting", "webFile"];
/** Number of rows and references to show at first. Drawing thousands of them at once would freeze the view. */
const LIST_PAGE_SIZE = 1000;
const REFERENCES_PAGE_SIZE = 200;
/** Number of items of each type to name in a tooltip. */
const MAX_TOOLTIP_NAMES = 3;

/** Describes what the views draw, to find out whether they have to be drawn again. */
function getStructure({ nodes, edges }: IMetadataGraph): string {
    return JSON.stringify([nodes, edges.map(({ source, target, kind }) => [source, target, kind])]);
}

class MetadataGraphApp {
    private readonly vscode = acquireVsCodeApi<IViewState>();
    private readonly hiddenTypes = new Set<MetadataNodeType>();
    private readonly hiddenKinds = new Set<ReferenceKind>();
    private readonly typesToHideAgain = new Set<MetadataNodeType>();
    private unreferencedOnly = false;
    private readonly nodesById = new Map<string, IMetadataGraphNode>();
    private readonly countsById = new Map<string, IReferenceCounts>();
    private graph = EMPTY_GRAPH;
    private visible: IGraphElements = EMPTY_GRAPH;
    /** Positions of the whole graph. Calculated the first time that the graph is shown. */
    private fullPositions: Promise<Map<string, IPoint> | undefined> | undefined;
    /** The latest request to draw the graph, until it's drawn. */
    private pendingDraw: { shouldFit: boolean; shouldReveal: boolean } | undefined;
    /** Part of the list that's shown. */
    private listRange = { start: 0, end: LIST_PAGE_SIZE };
    private readonly referenceLimits = { source: REFERENCES_PAGE_SIZE, target: REFERENCES_PAGE_SIZE, mention: REFERENCES_PAGE_SIZE };
    private viewMode: ViewMode = "hierarchy";
    private hierarchyMode: HierarchyMode = DEFAULT_HIERARCHY_MODE;
    private depth = 0;
    private query = "";
    private isExpansionLimited = false;
    private areLinksLimited = false;
    private selectedId: string | undefined;

    private readonly heading = html("h1", { tabindex: -1 }, this.strings.title);
    private readonly status = html("p", { class: "visually-hidden", role: "status" });
    private readonly summary = html("p", { class: "summary" });
    private readonly warning = html("p", { class: "warning", role: "alert", hidden: true });
    private readonly message = html("div", { class: "message" });
    private readonly searchInput = html("input", { id: "search", type: "search", autocomplete: "off", "aria-describedby": "search-hint" });
    private readonly hierarchyButton = button(this.strings.hierarchyView, () => this.setViewMode("hierarchy"));
    private readonly graphButton = button(this.strings.graphView, () => this.setViewMode("graph"));
    private readonly listButton = button(this.strings.listView, () => this.setViewMode("list"));
    private readonly arrangeSelect = html("select", { id: "arrange-by" },
        html("option", { value: "usage" }, this.strings.itemUsage),
        html("option", { value: "structure" }, this.strings.siteStructure));
    private readonly hierarchyGroup: HTMLElement;
    private readonly zoomGroup: HTMLElement;
    private readonly panGroup: HTMLElement;
    private readonly hierarchyView: HierarchyView;
    private readonly graphView: GraphView;
    private readonly tooltip = new ItemTooltip(nodeId => this.createTooltipContent(nodeId));
    private readonly help = html("p", { id: HELP_ID, class: "help" });
    private readonly list = html("div", { class: "list" });
    private readonly followInput = html("input", { type: "checkbox", checked: true });
    private readonly unreferencedInput = html("input", { type: "checkbox" });
    private readonly unreferencedLabel = html("span", {});
    private readonly unreferencedOption = html("label", { class: "option" }, this.unreferencedInput, this.unreferencedLabel);
    private readonly typeOptions = html("div", { class: "options" });
    private readonly details = html("section", { class: "panel details", "aria-labelledby": "details-heading" });
    private readonly depthSelect = html("select", { id: "depth" },
        html("option", { value: "0" }, this.strings.relatedAll),
        html("option", { value: "1" }, this.strings.relatedDirect),
        html("option", { value: "2" }, this.strings.relatedTwoLevels),
        html("option", { value: "3" }, this.strings.relatedThreeLevels));
    private readonly depthField = html("div", { class: "field" },
        html("label", { for: "depth" }, this.strings.relatedItems), this.depthSelect);
    private readonly workspace: HTMLElement;
    private readonly handleListClick: ReturnType<typeof createClickHandler>;

    constructor(private readonly strings: IMetadataGraphStrings) {
        const callbacks = {
            helpId: HELP_ID,
            onActivate: (nodeId: string) => this.activate(nodeId),
            onSelect: (nodeId: string) => this.select(nodeId),
            onClearSelection: () => this.select(undefined)
        };
        this.handleListClick = createClickHandler(callbacks);
        this.graphView = new GraphView({
            ...callbacks, label: strings.graphLabel, getNodeLabel: node => this.describeNode(node)
        });
        this.hierarchyView = new HierarchyView({
            ...callbacks,
            label: strings.hierarchyLabel,
            createCardContent: item => this.createCardContent(item),
            createMoreContent: (direction, itemCount) => this.createMoreContent(direction, itemCount),
            onExpansionChanged: () => this.saveState(),
            onLinksLimited: isLimited => {
                this.areLinksLimited = isLimited;
                this.renderSummary();
            }
        });
        this.tooltip.attach(this.graphView.element);
        this.tooltip.attach(this.hierarchyView.element);
        this.hierarchyGroup = html("div", { class: "group" },
            html("label", { for: "arrange-by" }, strings.arrangeBy),
            this.arrangeSelect,
            button(strings.expandAll, () => this.expandHierarchy(hierarchy => hierarchy.getAllExpandableKeys())),
            button(strings.collapseAll, () => this.expandHierarchy(() => ({ keys: [], isComplete: true }))));
        this.zoomGroup = html("div", { class: "group", role: "group", "aria-label": strings.zoomGroup },
            button("−", () => this.itemView?.zoomOut(), { "aria-label": strings.zoomOut, title: strings.zoomOut }),
            button("+", () => this.itemView?.zoomIn(), { "aria-label": strings.zoomIn, title: strings.zoomIn }),
            button(strings.fit, () => this.itemView?.fit()));
        const createPanButton = (symbol: string, direction: Direction, label: string) =>
            button(symbol, () => this.graphView.pan(direction), { "aria-label": label, title: label });
        this.panGroup = html("div", { class: "group", role: "group", "aria-label": strings.panGroup },
            createPanButton("←", "left", strings.panLeft),
            createPanButton("→", "right", strings.panRight),
            createPanButton("↑", "up", strings.panUp),
            createPanButton("↓", "down", strings.panDown));
        this.workspace = html("div", { class: "workspace" },
            html("div", { class: "canvas" }, this.hierarchyView.element, this.graphView.element, this.list, this.message, this.help),
            html("div", { class: "side" }, this.details, this.createLegend()));

        document.body.append(createTypeSymbols(), html("main", {},
            html("header", {},
                this.heading,
                html("div", { class: "toolbar" },
                    html("div", { class: "search" },
                        html("label", { for: "search" }, strings.search),
                        this.searchInput,
                        html("span", { id: "search-hint", class: "visually-hidden" }, strings.searchHint)),
                    html("div", { class: "group", role: "group", "aria-label": strings.viewGroup },
                        this.hierarchyButton, this.graphButton, this.listButton),
                    this.hierarchyGroup,
                    this.zoomGroup,
                    this.panGroup,
                    button(strings.refresh, () => this.post({ type: "refresh" })),
                    html("label", { class: "option" }, this.followInput, html("span", {}, strings.followEditor))),
                this.summary,
                this.status,
                this.warning),
            this.workspace,
            this.tooltip.element));

        this.searchInput.addEventListener("input", () => this.search(this.searchInput.value));
        this.searchInput.addEventListener("keydown", event => this.handleSearchKey(event));
        this.depthSelect.addEventListener("change", () => {
            this.depth = Number(this.depthSelect.value);
            this.updateView(true);
        });
        this.followInput.addEventListener("change", () => this.saveState());
        this.unreferencedInput.addEventListener("change", () => {
            this.setUnreferencedOnly(this.unreferencedInput.checked);
            this.updateView(false);
            if (this.unreferencedOnly) {
                // The items are in groups by type. Without this, people would have to open every group to see them.
                const { keys } = this.createHierarchy().getAllExpandableKeys();
                this.hierarchyView.setExpandedKeys([...this.hierarchyView.getExpandedKeys(), ...keys]);
                this.updateView(false);
            }
            this.announce(this.summary.textContent ?? "");
        });
        this.arrangeSelect.addEventListener("change", () => {
            this.hierarchyMode = this.arrangeSelect.value as HierarchyMode;
            this.updateView(false);
            this.revealSelection();
        });
        window.addEventListener("message", (event: MessageEvent<MetadataGraphHostMessage>) =>
            this.keepFocus(() => this.handleMessage(event.data)));
        this.applyViewMode();
        this.showMessage(strings.loading);
        this.renderDetails();
        this.post({ type: "ready" });
    }

    /** Gets the view that's showing, unless it's the list. */
    private get itemView(): IItemView | undefined {
        return { hierarchy: this.hierarchyView, graph: this.graphView, list: undefined }[this.viewMode];
    }

    private post(message: MetadataGraphWebviewMessage): void {
        this.vscode.postMessage(message);
    }

    /**
     * Runs an update that can replace or hide the focused control, and then moves focus to the control that
     * took its place, or to the closest heading. Otherwise, keyboard users would start over at the top.
     */
    private keepFocus(update: () => void): void {
        const focused = document.activeElement;
        const panel = focused?.closest(".panel");
        const key = focused?.getAttribute("data-focus-key");
        const wasInItemView = this.itemView?.element.contains(focused);
        update();

        const isRendered = (element: Element | null | undefined) => (element?.getClientRects().length ?? 0) > 0;
        const current = document.activeElement;
        const didMoveFocus = current !== focused && current !== document.body;
        if (!focused || focused === document.body || didMoveFocus || (current === focused && isRendered(focused))) {
            return;
        }
        const candidates = [
            focused,
            key ? document.querySelector(`[data-focus-key="${CSS.escape(key)}"]`) : undefined,
            wasInItemView ? this.itemView?.activeElement : undefined,
            panel?.querySelector("h2"),
            this.heading
        ];
        (candidates.find(isRendered) as HTMLElement | SVGElement | undefined)?.focus();
    }

    private handleMessage(message: MetadataGraphHostMessage): void {
        switch (message.type) {
            case "loading":
                this.workspace.setAttribute("aria-busy", "true");
                this.announce(this.strings.loading);
                if (!this.graph.nodes.length) {
                    this.showMessage(this.strings.loading);
                }
                break;
            case "error":
                this.workspace.removeAttribute("aria-busy");
                this.setGraph(EMPTY_GRAPH);
                this.showMessage(message.message, button(this.strings.tryAgain, () => this.post({ type: "refresh" })));
                this.announce(message.message);
                break;
            case "graph":
                this.workspace.removeAttribute("aria-busy");
                this.warning.textContent = message.warning ?? "";
                this.warning.hidden = !message.warning;
                this.setGraph(message.graph, message.isUpdate);
                break;
            case "reveal":
                this.revealFromEditor(message.nodeId, message.isRequested);
                break;
        }
    }

    /**
     * Selects the item of a file in the editor.
     * @param isRequested False when the file was only opened, and nobody asked to see its item.
     */
    private revealFromEditor(nodeId: string, isRequested: boolean): void {
        const node = this.nodesById.get(nodeId);
        const isHidden = node && (this.hiddenTypes.has(node.type) || (this.unreferencedOnly && !node.unreferenced));
        if (!node || (!isRequested && (!this.followInput.checked || isHidden))) {
            return;
        }
        if (isRequested) {
            if (isHidden || nodeId !== this.selectedId) {
                // This also turns off the filters that hide the item.
                this.applySelection(nodeId);
            }
            this.revealSelection();
        } else if (nodeId !== this.selectedId) {
            // People are working in the editor, so screen readers would announce items that they didn't ask for.
            this.applySelection(nodeId, false);
            // In a narrow window, the whole page scrolls, and moving to the item would hide the details below it.
            const { scrollX, scrollY } = window;
            this.revealSelection();
            window.scrollTo(scrollX, scrollY);
        }
    }

    /**
     * @param isUpdate True when files changed while people are using the graph.
     */
    private setGraph(graph: IMetadataGraph, isUpdate = false): void {
        const isSameSite = this.graph.nodes.length > 0 && this.graph.siteName === graph.siteName;
        const isSilent = isUpdate && isSameSite;
        if (isSilent && getStructure(this.graph) === getStructure(graph)) {
            // Only the code around some references changed.
            this.graph = graph;
            this.renderDetails();
            return;
        }
        this.graph = graph;
        this.nodesById.clear();
        this.countsById.clear();
        graph.nodes.forEach(node => {
            this.nodesById.set(node.id, node);
            this.countsById.set(node.id, { outgoing: 0, incoming: 0 });
        });
        for (const [nodeId, references] of this.groupReferences()) {
            this.countsById.set(nodeId, { outgoing: references.outgoing.size, incoming: references.incoming.size });
        }

        if (!isSameSite && graph.nodes.length) {
            this.restoreState(graph.siteName);
        }
        if (this.selectedId && !this.nodesById.has(this.selectedId)) {
            this.selectedId = undefined;
        }

        this.heading.textContent = graph.siteName ? format(this.strings.titleWithSite, graph.siteName) : this.strings.title;
        this.fullPositions = undefined;
        this.resetPages();
        this.applyViewMode();
        this.renderUnreferencedOption();
        this.renderTypeOptions();
        this.renderDetails();
        this.updateView(!isSameSite);
        if (!isSameSite) {
            this.revealSelection();
        }
        if (!graph.nodes.length) {
            this.showMessage(this.strings.noMetadata);
        }
        if (!isSilent) {
            this.announce(this.summary.textContent ?? "");
        }
    }

    private groupReferences(): Map<string, { outgoing: Set<string>; incoming: Set<string> }> {
        const references = new Map(this.graph.nodes.map(node =>
            [node.id, { outgoing: new Set<string>(), incoming: new Set<string>() }]));
        for (const { source, target } of this.graph.edges) {
            references.get(source)?.outgoing.add(target);
            references.get(target)?.incoming.add(source);
        }
        return references;
    }

    private restoreState(siteName: string): void {
        const state = this.vscode.getState();
        const isSameSite = state?.siteName === siteName;
        this.hiddenTypes.clear();
        this.hiddenKinds.clear();
        this.typesToHideAgain.clear();
        this.unreferencedOnly = isSameSite && state?.unreferencedOnly === true;
        this.followInput.checked = state?.followsEditor ?? true;
        (state && isSameSite ? state.hiddenTypes : DEFAULT_HIDDEN_TYPES).forEach(type => this.hiddenTypes.add(type));
        if (state && isSameSite) {
            state.hiddenKinds.forEach(kind => this.hiddenKinds.add(kind));
            state.typesToHideAgain.forEach(type => this.typesToHideAgain.add(type));
        }
        this.viewMode = state?.viewMode ?? "hierarchy";
        this.hierarchyMode = state?.hierarchyMode ?? DEFAULT_HIERARCHY_MODE;
        this.arrangeSelect.value = this.hierarchyMode;
        this.hierarchyView.setExpandedKeys(isSameSite && state ? state.expandedKeys : HIERARCHY_MODES.flatMap(mode =>
            new GraphHierarchy(this.graph, mode).getInitiallyExpandedKeys()));
        this.depth = isSameSite ? state?.depth ?? 0 : 0;
        this.query = isSameSite ? state?.query ?? "" : "";
        this.selectedId = isSameSite ? state?.selectedId : undefined;
        this.searchInput.value = this.query;
        this.depthSelect.value = String(this.depth);
        document.querySelectorAll<HTMLInputElement>("input[data-kind]").forEach(input => {
            input.checked = !this.hiddenKinds.has(input.dataset.kind as ReferenceKind);
        });
    }

    private saveState(): void {
        if (!this.graph.nodes.length) {
            // Keeps the state of the last site that loaded, so that it can be restored after an error.
            return;
        }
        this.vscode.setState({
            siteName: this.graph.siteName,
            viewMode: this.viewMode,
            hiddenTypes: [...this.hiddenTypes],
            hiddenKinds: [...this.hiddenKinds],
            unreferencedOnly: this.unreferencedOnly,
            typesToHideAgain: [...this.typesToHideAgain],
            followsEditor: this.followInput.checked,
            depth: this.depth,
            query: this.query,
            selectedId: this.selectedId,
            hierarchyMode: this.hierarchyMode,
            expandedKeys: this.hierarchyView.getExpandedKeys()
        });
    }

    /** Checks whether the view only shows items near the selected one. A hierarchy already shows what's nearby. */
    private get isLimitedByDepth(): boolean {
        return this.depth > 0 && this.viewMode !== "hierarchy";
    }

    /**
     * Applies filters and draws the view that's showing.
     * @param shouldFit True to fit the graph to the window.
     * @param isExpansionLimited True when the hierarchy has too many items to expand all of them.
     */
    private updateView(shouldFit: boolean, isExpansionLimited = false): void {
        this.isExpansionLimited = isExpansionLimited;
        this.visible = filterGraph(this.graph, {
            hiddenTypes: this.hiddenTypes,
            hiddenKinds: this.hiddenKinds,
            unreferencedOnly: this.unreferencedOnly,
            focus: this.selectedId && this.isLimitedByDepth ? { nodeId: this.selectedId, depth: this.depth } : undefined
        });
        this.hideMessage();
        this.tooltip.hide();
        if (this.pendingDraw) {
            this.workspace.removeAttribute("aria-busy");
        }
        if (this.viewMode === "hierarchy") {
            this.hierarchyView.render(this.createHierarchy());
        } else if (this.viewMode === "graph") {
            void this.drawGraph(shouldFit);
        }
        this.updateHighlight();
        this.listRange = { start: 0, end: LIST_PAGE_SIZE };
        this.renderList();
        this.renderSummary();
        if (!this.visible.nodes.length) {
            this.showMessage(this.unreferencedOnly ? this.strings.noUnreferencedItems : this.strings.noItems);
        }
        this.saveState();
    }

    /**
     * Draws the graph. Positions stay the same when types are hidden, so that people don't lose their place.
     * Limiting the graph to nearby items rearranges it around the selected one. Arranging thousands of items takes
     * a few seconds, so people can keep using the page, and a newer request replaces this one.
     */
    private async drawGraph(shouldFit: boolean): Promise<void> {
        const request = {
            shouldFit: shouldFit || (this.pendingDraw?.shouldFit ?? false),
            shouldReveal: this.pendingDraw?.shouldReveal ?? false
        };
        this.pendingDraw = request;
        const isCurrent = () => this.pendingDraw === request && this.viewMode === "graph";
        const { graph, visible, selectedId } = this;
        const isLimited = selectedId !== undefined && this.isLimitedByDepth;
        const busyTimer = setTimeout(() => {
            if (isCurrent()) {
                const text = format(this.strings.arranging, isLimited ? visible.nodes.length : graph.nodes.length);
                this.workspace.setAttribute("aria-busy", "true");
                this.showMessage(text);
                this.announce(text);
            }
        });

        this.fullPositions = isLimited
            ? this.fullPositions
            : this.fullPositions ?? runInSlices(layoutGraph(graph, DEFAULT_HIDDEN_TYPES), () => this.graph === graph);
        const positions = await (isLimited ? runInSlices(layoutGraph(visible), isCurrent) : this.fullPositions);
        clearTimeout(busyTimer);
        if (!positions || !isCurrent()) {
            return;
        }

        this.keepFocus(() => this.graphView.render(visible, positions, getDegrees(isLimited ? visible : graph), selectedId));
        this.pendingDraw = undefined;
        this.updateHighlight();
        if (request.shouldFit) {
            this.graphView.fit();
        }
        if (request.shouldReveal) {
            this.revealSelection();
        }
        if (this.workspace.hasAttribute("aria-busy")) {
            this.workspace.removeAttribute("aria-busy");
            this.announce(this.summary.textContent ?? "");
        }
        if (visible.nodes.length) {
            this.hideMessage();
        }
    }

    private createHierarchy(): GraphHierarchy {
        return new GraphHierarchy(this.visible, this.hierarchyMode, this.graph);
    }

    private expandHierarchy(getExpansion: (hierarchy: GraphHierarchy) => IExpansion): void {
        const otherKeys = this.hierarchyView.getExpandedKeys().filter(key => !key.startsWith(`${this.hierarchyMode}\n`));
        const { keys, isComplete } = getExpansion(this.createHierarchy());
        this.hierarchyView.setExpandedKeys([...otherKeys, ...keys]);
        this.updateView(false, !isComplete);
        if (!isComplete) {
            this.announce(format(this.strings.expandLimit, MAX_EXPANDED_ITEMS));
        }
    }

    private resetPages(): void {
        this.listRange = { start: 0, end: LIST_PAGE_SIZE };
        this.resetReferenceLimits();
    }

    private resetReferenceLimits(): void {
        this.referenceLimits.source = REFERENCES_PAGE_SIZE;
        this.referenceLimits.target = REFERENCES_PAGE_SIZE;
        this.referenceLimits.mention = REFERENCES_PAGE_SIZE;
    }

    private renderSummary(): void {
        const itemCount = format(
            this.strings.itemCount, this.visible.nodes.length, this.graph.nodes.length, this.visible.edges.length);
        const sentences = [itemCount];
        if (this.query) {
            sentences.push(format(this.strings.matchCount, this.getMatches().length));
            const hiddenNodes = this.graph.nodes.filter(node => this.hiddenTypes.has(node.type));
            const hiddenMatchCount = this.getMatches(hiddenNodes).length;
            if (hiddenMatchCount) {
                sentences.push(format(this.strings.hiddenMatchCount, hiddenMatchCount));
            }
        }
        if (this.viewMode === "hierarchy") {
            if (this.isExpansionLimited) {
                sentences.push(format(this.strings.expandLimit, MAX_EXPANDED_ITEMS));
            }
            if (this.areLinksLimited) {
                sentences.push(this.strings.linkLimit);
            }
        }
        this.summary.textContent = sentences.join(" ");
    }

    private updateHighlight(): void {
        const matchIds = this.query ? new Set(this.getMatches().map(node => node.id)) : undefined;
        if (this.viewMode === "hierarchy") {
            this.hierarchyView.setHighlight(this.selectedId, matchIds);
            return;
        }

        const nodeIds = matchIds ?? (this.selectedId ? new Set<string>() : undefined);
        if (nodeIds && this.selectedId) {
            nodeIds.add(this.selectedId);
            for (const { source, target } of this.visible.edges) {
                if (source === this.selectedId) {
                    nodeIds.add(target);
                } else if (target === this.selectedId) {
                    nodeIds.add(source);
                }
            }
        }
        this.graphView.setHighlight({ selectedId: this.selectedId, nodeIds });
    }

    private select(nodeId: string | undefined): void {
        if (nodeId !== this.selectedId) {
            this.keepFocus(() => this.applySelection(nodeId));
        }
    }

    private applySelection(nodeId: string | undefined, shouldAnnounce = true): void {
        this.selectedId = nodeId;
        this.resetReferenceLimits();
        const node = nodeId ? this.nodesById.get(nodeId) : undefined;
        if (node && this.unreferencedOnly && !node.unreferenced) {
            this.setUnreferencedOnly(false);
        }
        if (node && this.hiddenTypes.delete(node.type)) {
            this.typesToHideAgain.delete(node.type);
            this.renderTypeOptions();
        }
        this.renderDetails();
        if (this.isLimitedByDepth || (node && !this.visible.nodes.includes(node))) {
            this.updateView(this.isLimitedByDepth);
        } else {
            this.updateHighlight();
            this.renderList();
            this.saveState();
        }
        if (shouldAnnounce) {
            this.announce(node ? format(this.strings.selected, this.describeNode(node)) : this.strings.detailsEmpty);
        }
    }

    /**
     * Selects an item from outside the view, and moves the view to it.
     */
    private goTo(nodeId: string): void {
        this.select(nodeId);
        this.revealSelection();
    }

    private revealSelection(): void {
        if (!this.selectedId) {
            return;
        }
        if (this.viewMode === "graph" && this.pendingDraw) {
            this.pendingDraw.shouldReveal = true;
            return;
        }
        this.itemView?.reveal(this.selectedId);
        this.showInList(this.selectedId);
        this.list.querySelector("tr.selected")?.scrollIntoView({ block: "center" });
    }

    /**
     * Selects an item and opens its main file.
     */
    private activate(nodeId: string): void {
        this.select(nodeId);
        this.openFile(nodeId, false);
    }

    private openFile(nodeId: string, shouldChoose: boolean): void {
        if (this.nodesById.get(nodeId)?.canOpen) {
            this.post({ type: "openFile", nodeId, shouldChoose });
        }
    }

    private setViewMode(viewMode: ViewMode): void {
        this.viewMode = viewMode;
        this.applyViewMode();
        this.updateView(false);
        this.revealSelection();
    }

    /**
     * Shows the current view and the controls that apply to it.
     */
    private applyViewMode(): void {
        const { viewMode, strings } = this;
        this.hierarchyButton.setAttribute("aria-pressed", String(viewMode === "hierarchy"));
        this.graphButton.setAttribute("aria-pressed", String(viewMode === "graph"));
        this.listButton.setAttribute("aria-pressed", String(viewMode === "list"));
        this.hierarchyView.element.hidden = viewMode !== "hierarchy";
        this.graphView.element.classList.toggle("hidden", viewMode !== "graph");
        this.list.hidden = viewMode !== "list";
        this.hierarchyGroup.hidden = viewMode !== "hierarchy";
        this.zoomGroup.hidden = viewMode === "list";
        this.panGroup.hidden = viewMode !== "graph";
        this.depthField.hidden = viewMode === "hierarchy";
        this.help.textContent = { hierarchy: strings.hierarchyHelp, graph: strings.graphHelp, list: strings.listHelp }[viewMode];
    }

    private createCardContent(item: IHierarchyItem): Node[] {
        const typeName = item.node ? this.getTypeName(item.node) : this.strings.typeNames[item.type];
        const content: Node[] = [this.createSwatch(item.type, item.node?.missing)];
        const text = html("span", { class: "card-text" }, html("span", { class: "card-name" }, item.node?.name ?? typeName));
        if (item.node) {
            text.append(" ", html("span", { class: "card-type" }, typeName));
        }
        if (item.childIds.length) {
            text.append(" ", html("span", { class: "visually-hidden" }, format(this.strings.itemsBelow, item.childIds.length)));
        }
        content.push(text);
        return content;
    }

    private createMoreContent(direction: "previous" | "next", itemCount: number): Node[] {
        return [html("span", { class: "card-text" },
            html("span", { class: "card-name" }, direction === "next" ? this.strings.showMore : this.strings.showPrevious), " ",
            html("span", { class: "card-type" }, format(this.strings.itemsLeft, itemCount)))];
    }

    private getMatches(nodes = this.visible.nodes): IMetadataGraphNode[] {
        const query = this.query.toLocaleLowerCase();
        return nodes.filter(node => node.name.toLocaleLowerCase().includes(query));
    }

    private search(value: string): void {
        this.query = value.trim();
        this.listRange = { start: 0, end: LIST_PAGE_SIZE };
        this.updateHighlight();
        this.renderList();
        this.renderSummary();
        this.saveState();
        this.announce(this.summary.textContent ?? "");
    }

    private handleSearchKey(event: KeyboardEvent): void {
        const matches = this.query ? this.getMatches() : [];
        if (event.key === "Enter" && matches.length) {
            event.preventDefault();
            const currentIndex = matches.findIndex(node => node.id === this.selectedId);
            this.goTo(matches[(currentIndex + 1) % matches.length].id);
        }
    }

    private describeNode(node: IMetadataGraphNode): string {
        const counts = this.countsById.get(node.id);
        return format(
            this.strings.nodeLabel, node.name, this.getTypeName(node), counts?.outgoing ?? 0, counts?.incoming ?? 0);
    }

    private getTypeName(node: IMetadataGraphNode): string {
        const typeName = this.strings.typeNames[node.type];
        return node.missing ? format(this.strings.typeNotFound, typeName) : typeName;
    }

    private createSwatch(type: MetadataNodeType, isMissing = false): SVGSVGElement {
        return svg("svg", { class: "swatch", viewBox: "-17 -17 34 34", "aria-hidden": "true" },
            svg("g", { class: `node type-${type}${isMissing ? " missing" : ""}` },
                ...createNodeShape(type, 15)));
    }

    private createLegend(): HTMLElement {
        const createKindOption = (kind: ReferenceKind, label: string) => {
            const input = html("input", { type: "checkbox", checked: true, "data-kind": kind });
            input.addEventListener("change", () => {
                this.toggle(this.hiddenKinds, kind, input.checked);
            });
            return html("label", { class: "option" }, input,
                svg("svg", { class: "line", viewBox: "0 0 24 10", "aria-hidden": "true" },
                    svg("path", { class: `edge ${kind}`, d: "M0,5 H24" })),
                html("span", {}, label));
        };
        const setAllTypes = (isVisible: boolean) => {
            METADATA_NODE_TYPES.forEach(type => isVisible ? this.hiddenTypes.delete(type) : this.hiddenTypes.add(type));
            this.typesToHideAgain.clear();
            this.renderTypeOptions();
            this.updateView(false);
            this.announce(this.summary.textContent ?? "");
        };

        return html("section", { class: "panel legend", "aria-labelledby": "legend-heading" },
            html("h2", { id: "legend-heading", tabindex: -1 }, this.strings.legend),
            this.unreferencedOption,
            html("fieldset", {},
                html("legend", {}, this.strings.itemTypes),
                html("div", { class: "group" },
                    button(this.strings.showAll, () => setAllTypes(true)),
                    button(this.strings.hideAll, () => setAllTypes(false))),
                this.typeOptions),
            html("p", { class: "option" }, this.createSwatch("other", true), html("span", {}, this.strings.missingLegend)),
            html("fieldset", {},
                html("legend", {}, this.strings.referenceTypes),
                createKindOption("configuration", this.strings.configurationReferences),
                createKindOption("content", this.strings.contentReferences)));
    }

    private toggle<T>(hiddenItems: Set<T>, item: T, isVisible: boolean): void {
        if (isVisible) {
            hiddenItems.delete(item);
        } else {
            hiddenItems.add(item);
        }
        this.updateView(false);
        this.announce(this.summary.textContent ?? "");
    }

    /**
     * Turns the filter for unreferenced items on or off. Web files are hidden at first, but they're often what people
     * look for, so types that have unreferenced items are shown for as long as the filter is on.
     */
    private setUnreferencedOnly(isOn: boolean): void {
        this.unreferencedOnly = isOn;
        if (isOn) {
            for (const { type, unreferenced } of this.graph.nodes) {
                if (unreferenced && this.hiddenTypes.delete(type)) {
                    this.typesToHideAgain.add(type);
                }
            }
        } else {
            this.typesToHideAgain.forEach(type => this.hiddenTypes.add(type));
            this.typesToHideAgain.clear();
        }
        this.renderUnreferencedOption();
        this.renderTypeOptions();
    }

    private renderUnreferencedOption(): void {
        const count = this.graph.nodes.filter(node => node.unreferenced).length;
        this.unreferencedOption.hidden = !this.graph.checkedTypes.length;
        this.unreferencedOnly = this.unreferencedOnly && this.graph.checkedTypes.length > 0;
        this.unreferencedInput.checked = this.unreferencedOnly;
        this.unreferencedLabel.textContent = format(this.strings.unreferencedOnly, count);
    }

    private renderTypeOptions(): void {
        const counts = new Map<MetadataNodeType, number>();
        this.graph.nodes.forEach(node => counts.set(node.type, (counts.get(node.type) ?? 0) + 1));
        this.typeOptions.replaceChildren(...METADATA_NODE_TYPES.filter(type => counts.has(type)).map(type => {
            const input = html("input", { type: "checkbox", checked: !this.hiddenTypes.has(type), "data-focus-key": `type-${type}` });
            input.addEventListener("change", () => {
                this.typesToHideAgain.delete(type);
                this.toggle(this.hiddenTypes, type, input.checked);
            });
            return html("label", { class: "option" }, input, this.createSwatch(type),
                html("span", {}, `${this.strings.typeNames[type]} (${counts.get(type)})`));
        }));
    }

    private renderDetails(): void {
        const node = this.selectedId ? this.nodesById.get(this.selectedId) : undefined;
        const sectionHeading = html("h2", { id: "details-heading", tabindex: -1 }, this.strings.details);
        if (!node) {
            this.details.replaceChildren(sectionHeading, html("p", {}, this.strings.detailsEmpty));
            return;
        }

        const children: Node[] = [
            sectionHeading,
            html("h3", { id: "details-item", class: "item-name", tabindex: -1 }, this.createSwatch(node.type, node.missing), html("span", {}, node.name)),
            html("p", {}, this.getTypeName(node))
        ];
        if (node.url) {
            children.push(html("p", { class: "url" }, format(this.strings.url, node.url)));
        }
        if (node.missing) {
            children.push(html("p", { class: "warning" }, this.strings.notFoundDescription));
        }
        if (node.unreferenced) {
            children.push(html("p", { class: "warning" }, this.strings.unreferencedDescription));
        }
        const actions = html("div", { class: "group" });
        if (node.canOpen) {
            actions.append(
                button(this.strings.openFile, () => this.openFile(node.id, false), { class: "primary", "data-focus-key": "open-file" }),
                button(this.strings.chooseFile, () => this.openFile(node.id, true), { "data-focus-key": "choose-file" }));
        }
        actions.append(button(this.strings.clearSelection, () => {
            this.select(undefined);
            this.focusDetails();
        }, { "data-focus-key": "clear-selection" }));
        children.push(
            actions,
            this.depthField,
            ...this.createReferenceList(node.id, "mention", this.strings.mentionedIn),
            ...this.createReferenceList(node.id, "source", this.strings.references),
            ...this.createReferenceList(node.id, "target", this.strings.referencedBy));
        this.details.replaceChildren(...children);
    }

    /**
     * Finds the items that an item refers to, or that refer to it, in the order of the legend.
     * @param nodeId Item at one end of the references.
     * @param ownEnd End that the item is at.
     */
    private getRelatedItems(nodeId: string, ownEnd: "source" | "target"): IRelatedItem[] {
        const otherEnd = ownEnd === "source" ? "target" : "source";
        const itemsByNodeId = new Map<string, Omit<IRelatedItem, "node">>();
        for (const edge of this.graph.edges.filter(candidate => candidate[ownEnd] === nodeId)) {
            const item = itemsByNodeId.get(edge[otherEnd]);
            itemsByNodeId.set(edge[otherEnd], { via: [...item?.via ?? [], ...edge.via], location: item?.location ?? edge.location });
        }
        return this.addNodes(itemsByNodeId);
    }

    private addNodes(itemsByNodeId: ReadonlyMap<string, Omit<IRelatedItem, "node">>): IRelatedItem[] {
        return this.graph.nodes.flatMap(node => {
            const item = itemsByNodeId.get(node.id);
            return item ? [{ node, ...item }] : [];
        });
    }

    /** Finds the items that have the name of an unreferenced item in their content. */
    private getMentions(nodeId: string): IRelatedItem[] {
        return this.addNodes(new Map(this.graph.mentions.filter(({ target }) => target === nodeId)
            .map(({ source, location }) => [source, { via: [], location }])));
    }

    /**
     * Describes an item. Everything in a tooltip is also in the details panel, which doesn't need a pointer.
     */
    private createTooltipContent(nodeId: string): Node[] {
        const node = this.nodesById.get(nodeId);
        if (!node) {
            return [];
        }
        const content = [
            html("p", { class: "item-name" }, this.createSwatch(node.type, node.missing), html("span", {}, node.name)),
            html("p", {}, this.getTypeName(node))
        ];
        if (node.url) {
            content.push(html("p", { class: "url" }, format(this.strings.url, node.url)));
        }
        if (node.missing) {
            content.push(html("p", {}, this.strings.notFoundDescription));
        }
        if (node.unreferenced) {
            content.push(html("p", {}, this.strings.unreferencedDescription));
        }
        return [
            ...content,
            ...this.createTooltipReferences(this.getRelatedItems(nodeId, "source"), this.strings.references),
            ...this.createTooltipReferences(this.getRelatedItems(nodeId, "target"), this.strings.referencedBy),
            ...this.createTooltipReferences(this.getMentions(nodeId), this.strings.mentionedIn)
        ];
    }

    private createTooltipReferences(items: readonly IRelatedItem[], heading: string): Node[] {
        const namesByType = new Map<MetadataNodeType, string[]>();
        items.forEach(({ node }) => namesByType.set(node.type, [...namesByType.get(node.type) ?? [], node.name]));
        const rows = [...namesByType].map(([type, names]) => {
            const shownNames = names.slice(0, MAX_TOOLTIP_NAMES).join(", ");
            const moreCount = names.length - MAX_TOOLTIP_NAMES;
            return html("li", {}, format(this.strings.typeWithNames, this.strings.typeNames[type],
                moreCount > 0 ? format(this.strings.moreNames, shownNames, moreCount) : shownNames));
        });
        return rows.length
            ? [html("p", { class: "tooltip-heading" }, format(heading, items.length)), html("ul", {}, ...rows)]
            : [];
    }

    private createReferenceList(
        nodeId: string,
        ownEnd: "source" | "target" | "mention",
        heading: string
    ): Node[] {
        const relatedItems = ownEnd === "mention" ? this.getMentions(nodeId) : this.getRelatedItems(nodeId, ownEnd);
        if (ownEnd === "mention" && !relatedItems.length) {
            return [];
        }
        const limit = this.referenceLimits[ownEnd];
        const items = relatedItems.slice(0, limit).map(({ node, via, location }) =>
            html("li", {},
                this.createSwatch(node.type, node.missing),
                html("div", {},
                    button(node.name, () => {
                        this.goTo(node.id);
                        this.focusDetails();
                    }, { class: "link", "data-focus-key": `reference-${node.id}` }),
                    html("div", { class: "secondary" }, ...via.length
                        ? [`${this.getTypeName(node)} · `, html("code", {}, via.join(", "))]
                        : [this.getTypeName(node)]),
                    ...location ? [this.createLocationButton(location, ownEnd === "source" ? nodeId : node.id, ownEnd === "source" ? node.id : nodeId)] : [])));
        const content: Node[] = [
            html("h3", {}, format(heading, relatedItems.length)),
            ...ownEnd === "mention" ? [html("p", { class: "secondary" }, this.strings.mentionDescription)] : [],
            items.length ? html("ul", { "data-list": ownEnd }, ...items) : html("p", { class: "secondary" }, this.strings.none)
        ];
        if (relatedItems.length > limit) {
            content.push(this.createMoreButton("next", relatedItems.length - limit, () => {
                this.referenceLimits[ownEnd] += REFERENCES_PAGE_SIZE;
                this.renderDetails();
                this.details.querySelector<HTMLElement>(`[data-list="${ownEnd}"] > li:nth-child(${limit + 1}) button`)?.focus();
            }));
        }
        return content;
    }

    /**
     * Shows the code that makes a reference. The code opens the file that it's in, if there is one.
     */
    private createLocationButton({ text }: IReferenceLocation, source: string, target: string): HTMLElement {
        const code = html("code", {}, text);
        if (!this.nodesById.get(source)?.canOpen) {
            return html("div", { class: "location" }, code);
        }
        const label = format(this.strings.openReference, text);
        const element = button("", () => this.post({ type: "openReference", source, target }),
            { class: "location", "aria-label": label, title: label, "data-focus-key": `location-${source}-${target}` });
        element.append(code);
        return element;
    }

    /** Keeps keyboard focus in the details panel after its content is replaced. */
    private focusDetails(): void {
        (document.getElementById("details-item") ?? document.getElementById("details-heading"))?.focus();
    }

    /**
     * Creates a button that shows more of a long list.
     */
    private createMoreButton(direction: "previous" | "next", itemCount: number, onClick: () => void): HTMLElement {
        return html("p", { class: "more-items" },
            button(direction === "next" ? this.strings.showMore : this.strings.showPrevious, onClick), " ",
            format(this.strings.itemsLeft, itemCount));
    }

    private getListNodes(): IMetadataGraphNode[] {
        return this.query ? this.getMatches() : this.visible.nodes;
    }

    /**
     * Shows the part of the list that has an item.
     */
    private showInList(nodeId: string): void {
        const index = this.viewMode === "list" ? this.getListNodes().findIndex(node => node.id === nodeId) : -1;
        if (index >= 0 && (index < this.listRange.start || index >= this.listRange.end)) {
            const start = Math.floor(index / LIST_PAGE_SIZE) * LIST_PAGE_SIZE;
            this.listRange = { start, end: start + LIST_PAGE_SIZE };
            this.renderList();
        }
    }

    private renderList(): void {
        if (this.viewMode !== "list") {
            return;
        }
        const nodes = this.getListNodes();
        const { start, end } = this.listRange;
        const showRange = (range: { start: number; end: number }, focusedNode: IMetadataGraphNode) => {
            this.listRange = range;
            this.renderList();
            this.list.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(`item-${focusedNode.id}`)}"]`)?.focus();
        };
        this.list.replaceChildren(html("table", { "aria-rowcount": nodes.length + 1 },
            html("caption", { class: "visually-hidden" }, this.strings.graphLabel),
            html("thead", {}, html("tr", { "aria-rowindex": 1 },
                ...[this.strings.nameColumn, this.strings.typeColumn, this.strings.referencesColumn, this.strings.referencedByColumn]
                    .map(column => html("th", { scope: "col" }, column)))),
            html("tbody", {}, ...nodes.slice(start, end).map((node, index) => {
                const counts = this.countsById.get(node.id);
                const isSelected = node.id === this.selectedId;
                const name = button(node.name, event => this.handleListClick(event, node.id), {
                    class: "link", "data-focus-key": `item-${node.id}`, "aria-current": isSelected ? "true" : undefined
                });
                name.addEventListener("keydown", event => {
                    if (event.key === "Enter") {
                        // As in the other views, Enter opens the file. Space selects the item, because it's a click.
                        event.preventDefault();
                        this.activate(node.id);
                    }
                });
                return html("tr", { class: isSelected ? "selected" : undefined, "aria-rowindex": start + index + 2 },
                    html("th", { scope: "row" }, name),
                    html("td", {}, html("span", { class: "type-cell" },
                        this.createSwatch(node.type, node.missing), this.getTypeName(node))),
                    html("td", {}, String(counts?.outgoing ?? 0)),
                    html("td", {}, String(counts?.incoming ?? 0)));
            }))));
        if (start > 0) {
            const range = { start: Math.max(0, start - LIST_PAGE_SIZE), end };
            this.list.prepend(this.createMoreButton("previous", start, () => showRange(range, nodes[start - 1])));
        }
        if (end < nodes.length) {
            const range = { start, end: end + LIST_PAGE_SIZE };
            this.list.append(this.createMoreButton("next", nodes.length - end, () => showRange(range, nodes[end])));
        }
    }

    private showMessage(text: string, ...actions: Node[]): void {
        this.message.replaceChildren(html("p", {}, text), ...actions);
        this.message.hidden = false;
    }

    private hideMessage(): void {
        this.message.hidden = true;
    }

    private announce(text: string): void {
        this.status.textContent = text;
    }
}

new MetadataGraphApp(JSON.parse(document.getElementById("metadata-graph-strings")?.textContent ?? "{}"));
