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
    MetadataGraphHostMessage,
    MetadataGraphWebviewMessage
} from "../metadataGraphModel";
import type { IMetadataGraphStrings } from "../metadataGraphStrings";
import { EMPTY_GRAPH, SiteItems } from "../siteItems";
import { runInSlices } from "../timeSlicing";
import { ConnectionScope, ConnectionsView } from "./connectionsView";
import { attachPopover, iconButton, labeledButton, setPressed } from "./controls";
import { DetailsPanel } from "./detailsPanel";
import { button, format, html } from "./dom";
import { DEFAULT_HIDDEN_TYPES, FilterMenu, IFilterState } from "./filterMenu";
import { GraphView } from "./graphView";
import { HierarchyView } from "./hierarchyView";
import { ItemContent } from "./itemContent";
import { ItemSearch } from "./itemSearch";
import { ItemTooltip } from "./itemTooltip";
import { IDrawingView, IItemView } from "./itemView";
import { IListSort, ListView } from "./listView";
import { createTypeSymbols } from "./typeIcons";

type ViewMode = "connections" | "hierarchy" | "graph" | "list";

/** View state that survives when VS Code hides and recreates the webview. */
interface IViewState extends IFilterState {
    siteName: string;
    viewMode: ViewMode;
    followsEditor: boolean;
    /** Number of references to follow from the selected item. 0 shows every item. */
    depth: number;
    query: string;
    selectedId?: string;
    scope: ConnectionScope;
    hierarchyMode: HierarchyMode;
    expandedKeys: string[];
    showsAllLinks: boolean;
    sort?: IListSort;
}

const HELP_ID = "view-help";
const HIERARCHY_MODES: readonly HierarchyMode[] = ["structure", "usage"];
const DEFAULT_HIERARCHY_MODE: HierarchyMode = "usage";
const MAX_HISTORY_LENGTH = 100;

/** Describes what the views draw, to find out whether they have to be drawn again. */
function getStructure({ nodes, edges }: IMetadataGraph): string {
    return JSON.stringify([nodes, edges.map(({ source, target, kind }) => [source, target, kind])]);
}

class MetadataGraphApp {
    private readonly vscode = acquireVsCodeApi<IViewState>();
    private readonly content: ItemContent;
    private visible: IGraphElements = EMPTY_GRAPH;
    /** Positions of the whole graph. Calculated the first time that the graph is shown. */
    private fullPositions: Promise<Map<string, IPoint> | undefined> | undefined;
    /** The latest request to draw the graph, until it's drawn. */
    private pendingDraw: { shouldFit: boolean; shouldReveal: boolean } | undefined;
    private viewMode: ViewMode = "hierarchy";
    /** True until people use the panel. Until then, the item of the open file decides which view shows first. */
    private canChooseView = false;
    private hierarchyMode: HierarchyMode = DEFAULT_HIERARCHY_MODE;
    private scope: ConnectionScope = "direct";
    private showsAllLinks = false;
    private depth = 0;
    private isExpansionLimited = false;
    private areLinksLimited = false;
    private followsEditor = true;
    private selectedId: string | undefined;
    /** Items that were selected, in order, and the position of the current one. */
    private history: string[] = [];
    private historyIndex = -1;

    private readonly heading: HTMLElement;
    private readonly status = html("p", { class: "visually-hidden", role: "status" });
    private readonly summary = html("p", { class: "summary" });
    private readonly notice = html("p", { class: "notice", hidden: true });
    private readonly warning = html("p", { class: "warning", role: "alert", hidden: true });
    private readonly message = html("div", { class: "message" });
    private readonly search: ItemSearch;
    private readonly filterMenu: FilterMenu;
    private readonly viewButtons: Readonly<Record<ViewMode, HTMLButtonElement>>;
    private readonly followButton: HTMLButtonElement;
    private readonly allLinksButton: HTMLButtonElement;
    private readonly arrangeSelect: HTMLSelectElement;
    private readonly depthSelect: HTMLSelectElement;
    private readonly hierarchyGroup: HTMLElement;
    private readonly graphGroup: HTMLElement;
    private readonly zoomGroup: HTMLElement;
    private readonly connectionsView: ConnectionsView;
    private readonly hierarchyView: HierarchyView;
    private readonly graphView: GraphView;
    private readonly listView: ListView;
    private readonly details: DetailsPanel;
    private readonly help = html("div", { id: HELP_ID, class: "popover help", role: "dialog" });
    private readonly tooltip: ItemTooltip;
    private readonly workspace: HTMLElement;

    constructor(private readonly strings: IMetadataGraphStrings) {
        this.content = new ItemContent(strings, {
            goTo: nodeId => this.goTo(nodeId),
            openFile: (nodeId, shouldChoose) => this.openFile(nodeId, shouldChoose),
            openReference: (source, target) => this.post({ type: "openReference", source, target })
        });
        this.heading = html("h1", { class: "visually-hidden", tabindex: -1 }, strings.title);
        this.tooltip = new ItemTooltip(nodeId => this.content.createTooltip(nodeId));

        const callbacks = {
            helpId: HELP_ID,
            onActivate: (nodeId: string) => this.activate(nodeId),
            onSelect: (nodeId: string) => this.select(nodeId),
            onClearSelection: () => this.select(undefined)
        };
        this.connectionsView = new ConnectionsView(this.content, {
            helpId: HELP_ID,
            onBack: () => this.moveInHistory(-1),
            onForward: () => this.moveInHistory(1),
            onScopeChanged: scope => this.keepFocus(() => {
                this.scope = scope;
                this.renderConnections();
                this.saveState();
            })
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
        this.graphView = new GraphView({ ...callbacks, label: strings.graphLabel, getNodeLabel: node => this.content.describe(node) });
        this.listView = new ListView(this.content, { ...callbacks, onSortChanged: () => this.saveState() });
        this.details = new DetailsPanel(this.content, {
            onClose: () => {
                this.select(undefined);
                this.view.activeElement?.focus();
            },
            onSeeConnections: () => {
                this.setViewMode("connections");
                this.connectionsView.activeElement?.focus();
            }
        });

        this.search = new ItemSearch(this.content, {
            shouldListResults: () => this.viewMode !== "list",
            onQueryChanged: () => this.handleQuery(),
            onChoose: nodeId => {
                if (this.viewMode !== "list") {
                    this.search.setQuery("");
                    this.handleQuery();
                }
                this.goTo(nodeId);
            }
        });
        this.filterMenu = new FilterMenu(this.content, state => this.applyFilter(state !== undefined));
        this.viewButtons = {
            connections: labeledButton("connections", strings.connectionsView, () => this.setViewMode("connections")),
            hierarchy: labeledButton("hierarchy", strings.hierarchyView, () => this.setViewMode("hierarchy")),
            graph: labeledButton("graph", strings.graphView, () => this.setViewMode("graph")),
            list: labeledButton("list", strings.listView, () => this.setViewMode("list"))
        };
        this.followButton = iconButton("follow", strings.followEditor, () => {
            this.setFollowsEditor(!this.followsEditor);
            this.saveState();
        });

        this.arrangeSelect = html("select", { "aria-label": strings.arrangeBy },
            html("option", { value: "usage" }, strings.itemUsage),
            html("option", { value: "structure" }, strings.siteStructure));
        this.allLinksButton = iconButton("lines", strings.showAllLinks, () => {
            this.setShowsAllLinks(!this.showsAllLinks);
            this.saveState();
        });
        this.hierarchyGroup = html("div", { class: "group" },
            this.arrangeSelect,
            this.allLinksButton,
            iconButton("expandAll", strings.expandAll, () => this.expandHierarchy(hierarchy => hierarchy.getAllExpandableKeys())),
            iconButton("collapseAll", strings.collapseAll, () => this.expandHierarchy(() => ({ keys: [], isComplete: true }))));
        this.depthSelect = html("select", { "aria-label": strings.relatedItems },
            html("option", { value: "0" }, strings.relatedAll),
            html("option", { value: "1" }, strings.relatedDirect),
            html("option", { value: "2" }, strings.relatedTwoLevels),
            html("option", { value: "3" }, strings.relatedThreeLevels));
        const createPanButton = (iconName: Parameters<typeof iconButton>[0], direction: Direction, label: string) =>
            iconButton(iconName, label, () => this.graphView.pan(direction));
        this.graphGroup = html("div", { class: "group" },
            this.depthSelect,
            html("div", { class: "group", role: "group", "aria-label": strings.panGroup },
                createPanButton("panLeft", "left", strings.panLeft),
                createPanButton("panRight", "right", strings.panRight),
                createPanButton("panUp", "up", strings.panUp),
                createPanButton("panDown", "down", strings.panDown)));
        this.zoomGroup = html("div", { class: "group", role: "group", "aria-label": strings.zoomGroup },
            iconButton("zoomOut", strings.zoomOut, () => this.drawingView?.zoomOut()),
            iconButton("zoomIn", strings.zoomIn, () => this.drawingView?.zoomIn()),
            iconButton("fit", strings.fit, () => this.drawingView?.fit()));
        const helpButton = iconButton("help", strings.help, () => undefined);
        this.help.setAttribute("aria-label", strings.help);
        attachPopover(helpButton, this.help);

        const header = html("header", { class: "toolbar" },
            this.heading,
            this.search.element,
            html("div", { class: "group view-switch", role: "group", "aria-label": strings.viewGroup }, ...Object.values(this.viewButtons)),
            html("div", { class: "group tools" },
                this.filterMenu.button,
                this.followButton,
                iconButton("refresh", strings.refresh, () => this.post({ type: "refresh" }))));
        const footer = html("footer", { class: "status-bar" },
            this.summary,
            this.filterMenu.quickFilters,
            html("div", { class: "group view-tools" }, this.hierarchyGroup, this.graphGroup, this.zoomGroup, helpButton));
        this.workspace = html("div", { class: "workspace" },
            html("div", { class: "canvas" },
                this.connectionsView.element, this.hierarchyView.element, this.graphView.element, this.listView.element, this.message),
            this.details.element);
        document.body.append(createTypeSymbols(), html("main", {},
            header, this.warning, this.status, this.workspace, this.notice, footer,
            this.filterMenu.element, this.help, this.tooltip.element));

        [header, footer, this.connectionsView.element, this.hierarchyView.element, this.graphView.element, this.details.element]
            .forEach(element => this.tooltip.attach(element));
        this.addListeners();
        this.setFollowsEditor(true);
        this.setShowsAllLinks(false);
        this.applyViewMode();
        this.filterMenu.render();
        this.showMessage(strings.loading);
        this.post({ type: "ready" });
    }

    private get view(): IItemView {
        return {
            connections: this.connectionsView, hierarchy: this.hierarchyView, graph: this.graphView, list: this.listView
        }[this.viewMode];
    }

    /** Gets the view that's showing, if people can zoom it. */
    private get drawingView(): IDrawingView | undefined {
        return this.viewMode === "hierarchy" ? this.hierarchyView : this.viewMode === "graph" ? this.graphView : undefined;
    }

    private get graph(): IMetadataGraph {
        return this.content.site.graph;
    }

    private addListeners(): void {
        this.arrangeSelect.addEventListener("change", () => {
            this.hierarchyMode = this.arrangeSelect.value as HierarchyMode;
            this.updateView(false);
            this.revealSelection();
        });
        this.depthSelect.addEventListener("change", () => {
            this.depth = Number(this.depthSelect.value);
            this.updateView(true);
            this.announceSummary();
        });
        for (const type of ["pointerdown", "keydown"]) {
            document.addEventListener(type, () => { this.canChooseView = false; }, true);
        }
        // The first click of a double-click can open the details under the pointer, which then get the second click.
        let wasClickInView = false;
        document.addEventListener("click", event => {
            const isInDetails = event.target instanceof Node && this.details.element.contains(event.target);
            if (event.detail === 1) {
                wasClickInView = !isInDetails;
            } else if (event.detail === 2 && isInDetails && wasClickInView && this.selectedId) {
                event.preventDefault();
                event.stopPropagation();
                this.openFile(this.selectedId, false);
            }
        }, true);
        window.addEventListener("message", (event: MessageEvent<MetadataGraphHostMessage>) =>
            this.keepFocus(() => this.handleMessage(event.data)));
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
        const wasInView = this.view.element.contains(focused);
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
            panel?.querySelector("h2"),
            wasInView || panel ? this.view.activeElement : undefined,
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
        const node = this.content.site.get(nodeId);
        if (!node || (!isRequested && !this.followsEditor)) {
            return;
        }
        if (this.canChooseView) {
            // People who come from a file want to know what it's connected to.
            this.canChooseView = false;
            this.setViewMode("connections");
        }
        const isHidden = this.viewMode !== "connections" && this.filterMenu.hides(node);
        if (isRequested) {
            if (isHidden || nodeId !== this.selectedId) {
                // This also turns off the filters that hide the item.
                this.applySelection(nodeId);
            }
            this.revealSelection();
        } else if (nodeId !== this.selectedId && !isHidden) {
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
        const isSameStructure = isSilent && getStructure(this.graph) === getStructure(graph);
        this.content.site = new SiteItems(graph);
        if (isSameStructure) {
            // Only the code around some references changed.
            this.renderSelection();
            return;
        }

        if (!isSameSite && graph.nodes.length) {
            this.restoreState(graph.siteName);
        }
        if (!this.content.site.get(this.selectedId)) {
            this.selectedId = undefined;
        }
        const currentId = this.history[this.historyIndex];
        this.history = this.history.filter(nodeId => this.content.site.get(nodeId));
        this.historyIndex = this.history.lastIndexOf(currentId);

        this.heading.textContent = graph.siteName ? format(this.strings.titleWithSite, graph.siteName) : this.strings.title;
        this.fullPositions = undefined;
        this.applyViewMode();
        this.filterMenu.render();
        this.updateView(!isSameSite);
        if (!isSameSite) {
            this.revealSelection();
        }
        if (!graph.nodes.length) {
            this.showMessage(this.strings.noMetadata);
        }
        if (!isSilent) {
            this.announceSummary();
        }
    }

    private restoreState(siteName: string): void {
        const saved = this.vscode.getState();
        const state = saved?.siteName === siteName ? saved : undefined;
        this.filterMenu.restore(state);
        this.setFollowsEditor(saved?.followsEditor ?? true);
        this.setShowsAllLinks(saved?.showsAllLinks ?? false);
        this.canChooseView = !saved?.viewMode;
        this.viewMode = saved?.viewMode ?? "hierarchy";
        this.hierarchyMode = saved?.hierarchyMode ?? DEFAULT_HIERARCHY_MODE;
        this.arrangeSelect.value = this.hierarchyMode;
        this.hierarchyView.setExpandedKeys(state?.expandedKeys ?? HIERARCHY_MODES.flatMap(mode =>
            new GraphHierarchy(this.graph, mode).getInitiallyExpandedKeys()));
        this.scope = saved?.scope ?? "direct";
        this.listView.sort = saved?.sort;
        this.depth = state?.depth ?? 0;
        this.depthSelect.value = String(this.depth);
        this.search.setQuery(state?.query ?? "");
        this.selectedId = state?.selectedId;
        this.history = this.selectedId ? [this.selectedId] : [];
        this.historyIndex = this.history.length - 1;
    }

    private saveState(): void {
        if (!this.graph.nodes.length || this.canChooseView) {
            // Keeps the state of the last site that loaded, so that it can be restored after an error.
            // Also, the first view isn't a choice that people made until they use the panel.
            return;
        }
        this.vscode.setState({
            ...this.filterMenu.getState(),
            siteName: this.graph.siteName,
            viewMode: this.viewMode,
            followsEditor: this.followsEditor,
            depth: this.depth,
            query: this.search.query,
            selectedId: this.selectedId,
            scope: this.scope,
            hierarchyMode: this.hierarchyMode,
            expandedKeys: this.hierarchyView.getExpandedKeys(),
            showsAllLinks: this.showsAllLinks,
            sort: this.listView.sort
        });
    }

    /** Checks whether the view only shows items near the selected one. */
    private get isLimitedByDepth(): boolean {
        return this.depth > 0 && this.viewMode === "graph";
    }

    /**
     * Applies filters and draws the view that's showing.
     * @param shouldFit True to fit the graph to the window.
     * @param isExpansionLimited True when the hierarchy has too many items to expand all of them.
     */
    private updateView(shouldFit: boolean, isExpansionLimited = false): void {
        this.isExpansionLimited = isExpansionLimited;
        this.visible = this.viewMode === "connections" ? this.graph : filterGraph(this.graph, {
            hiddenTypes: this.filterMenu.hiddenTypes,
            hiddenKinds: this.filterMenu.hiddenKinds,
            states: this.filterMenu.states,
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
        } else if (this.viewMode === "list") {
            this.listView.render(this.getListNodes(), this.selectedId);
        }
        this.renderSelection();
        this.updateHighlight();
        this.renderSummary();
        if (!this.visible.nodes.length) {
            this.showMessage(this.strings.noItems);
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
            this.announceSummary();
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

    /**
     * Shows the items that match the filters.
     * @param isForState True when people asked for the items in a state, such as the ones that nothing refers to.
     */
    private applyFilter(isForState: boolean): void {
        this.keepFocus(() => {
            this.filterMenu.render();
            const selected = this.content.site.get(this.selectedId);
            if (selected && this.filterMenu.hides(selected)) {
                // Otherwise, the details would describe an item that isn't in the view.
                this.selectedId = undefined;
            }
            if (isForState && this.viewMode === "connections") {
                // That view shows one item, and people asked for several.
                this.setViewMode("list");
            } else {
                this.updateView(false);
            }
            if (isForState && this.viewMode === "hierarchy") {
                // The items are in groups by type. Without this, people would have to open every group to see them.
                const { keys } = this.createHierarchy().getAllExpandableKeys();
                this.hierarchyView.setExpandedKeys([...this.hierarchyView.getExpandedKeys(), ...keys]);
                this.updateView(false);
            }
        });
        this.announceSummary();
    }

    private renderSummary(): void {
        const { nodes } = this.visible;
        this.summary.textContent = format(this.strings.shownCount, nodes.length, this.graph.nodes.length);
        const notices: string[] = [];
        if (this.viewMode === "hierarchy") {
            if (this.isExpansionLimited) {
                notices.push(format(this.strings.expandLimit, MAX_EXPANDED_ITEMS));
            }
            if (this.areLinksLimited) {
                notices.push(this.strings.linkLimit);
            }
        }
        if (this.search.query && this.viewMode === "list") {
            notices.push(this.describeMatches());
        }
        this.notice.textContent = notices.join(" ");
        this.notice.hidden = !notices.length;
    }

    private describeMatches(): string {
        const sentences = [format(this.strings.matchCount, this.getMatches(this.visible.nodes).length)];
        const hiddenMatchCount = this.getMatches(this.graph.nodes.filter(node => this.filterMenu.hides(node))).length;
        if (hiddenMatchCount && this.viewMode !== "connections") {
            sentences.push(format(this.strings.hiddenMatchCount, hiddenMatchCount));
        }
        return sentences.join(" ");
    }

    private announceSummary(): void {
        this.announce(this.search.query
            ? this.describeMatches()
            : format(this.strings.itemCount, this.visible.nodes.length, this.graph.nodes.length, this.visible.edges.length));
    }

    private updateHighlight(): void {
        const matchIds = this.search.query ? new Set(this.getMatches(this.visible.nodes).map(node => node.id)) : undefined;
        if (this.viewMode === "hierarchy") {
            this.hierarchyView.setHighlight(this.selectedId, matchIds);
        }
        if (this.viewMode !== "graph") {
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

    /**
     * @param isNew False when people move through the items that they selected before.
     */
    private applySelection(nodeId: string | undefined, shouldAnnounce = true, isNew = true): void {
        this.selectedId = nodeId;
        const node = this.content.site.get(nodeId);
        if (node && isNew) {
            this.history = [...this.history.slice(0, this.historyIndex + 1), node.id].slice(-MAX_HISTORY_LENGTH);
            this.historyIndex = this.history.length - 1;
        }
        if (node && this.viewMode !== "connections" && this.filterMenu.hides(node)) {
            this.filterMenu.show(node);
        }
        if (this.isLimitedByDepth || (node && !this.visible.nodes.includes(node))) {
            this.updateView(this.isLimitedByDepth);
        } else {
            this.renderSelection();
            this.updateHighlight();
            if (this.viewMode === "list") {
                this.listView.render(this.getListNodes(), nodeId, true);
            }
            this.saveState();
        }
        if (shouldAnnounce) {
            this.announce(node ? format(this.strings.selected, this.content.describe(node)) : this.strings.selectionCleared);
        }
    }

    /** Shows the selected item in the center of its connections, or in the panel next to the other views. */
    private renderSelection(): void {
        const node = this.content.site.get(this.selectedId);
        if (this.viewMode === "connections") {
            this.renderConnections();
        }
        const shouldShowDetails = node !== undefined && this.viewMode !== "connections";
        this.details.element.hidden = !shouldShowDetails;
        this.details.render(shouldShowDetails ? node : undefined);
    }

    private renderConnections(): void {
        this.connectionsView.render({
            node: this.content.site.get(this.selectedId),
            scope: this.scope,
            canGoBack: this.historyIndex > 0,
            canGoForward: this.historyIndex < this.history.length - 1
        });
    }

    private moveInHistory(step: number): void {
        this.historyIndex += step;
        this.keepFocus(() => this.applySelection(this.history[this.historyIndex], true, false));
        this.revealSelection();
    }

    /**
     * Selects an item from outside the view, and moves the view and keyboard focus to it.
     */
    private goTo(nodeId: string): void {
        this.select(nodeId);
        this.revealSelection();
        this.view.activeElement?.focus();
    }

    private revealSelection(): void {
        if (!this.selectedId) {
            return;
        }
        if (this.viewMode === "graph" && this.pendingDraw) {
            this.pendingDraw.shouldReveal = true;
            return;
        }
        this.view.reveal(this.selectedId);
    }

    /**
     * Selects an item and opens its main file.
     */
    private activate(nodeId: string): void {
        this.select(nodeId);
        this.openFile(nodeId, false);
    }

    private openFile(nodeId: string, shouldChoose: boolean): void {
        if (this.content.site.get(nodeId)?.canOpen) {
            this.post({ type: "openFile", nodeId, shouldChoose });
        }
    }

    private setViewMode(viewMode: ViewMode): void {
        this.viewMode = viewMode;
        const node = this.content.site.get(this.selectedId);
        if (node && viewMode !== "connections" && this.filterMenu.hides(node)) {
            // The connections are there for every item, and the other views only have the ones that match the filters.
            this.filterMenu.show(node);
        }
        this.applyViewMode();
        this.updateView(false);
        this.revealSelection();
    }

    /**
     * Shows the current view and the controls that apply to it.
     */
    private applyViewMode(): void {
        const { viewMode } = this;
        for (const mode of ["connections", "hierarchy", "graph", "list"] as const) {
            setPressed(this.viewButtons[mode], mode === viewMode);
        }
        this.connectionsView.element.hidden = viewMode !== "connections";
        this.hierarchyView.element.hidden = viewMode !== "hierarchy";
        this.graphView.element.classList.toggle("hidden", viewMode !== "graph");
        this.listView.element.hidden = viewMode !== "list";
        // The connections of an item are all there, whatever the filters are.
        this.filterMenu.button.hidden = viewMode === "connections";
        this.hierarchyGroup.hidden = viewMode !== "hierarchy";
        this.graphGroup.hidden = viewMode !== "graph";
        this.zoomGroup.hidden = !this.drawingView;
        this.renderHelp();
    }

    private renderHelp(): void {
        const { strings } = this;
        const { keys } = strings;
        const zoom: [string, string] = ["+ - 0", strings.zoomHelp];
        const [text, shortcuts] = ({
            connections: [strings.connectionsHelp, [
                [keys.upDown, strings.moveBetweenItems],
                [keys.leftRight, strings.moveBetweenColumns],
                [keys.enter, strings.moveToCenter],
                [keys.backspace, strings.goBack]
            ]],
            hierarchy: [strings.hierarchyHelp, [
                [keys.upDown, strings.moveBetweenItems],
                [keys.leftRight, strings.expandCollapse],
                [keys.space, strings.selectItem],
                [keys.enter, strings.openItem],
                [keys.escape, strings.clearSelectionHelp],
                zoom
            ]],
            graph: [strings.graphHelp, [
                [keys.arrows, strings.moveNearby],
                [keys.pages, strings.moveThroughAll],
                [keys.space, strings.selectItem],
                [keys.enter, strings.openItem],
                [keys.escape, strings.clearSelectionHelp],
                zoom
            ]],
            list: [strings.listHelp, [
                [keys.space, strings.selectItem],
                [keys.enter, strings.openItem]
            ]]
        } satisfies Record<ViewMode, [string, [string, string][]]>)[this.viewMode];
        this.help.replaceChildren(
            html("p", {}, text),
            html("h2", {}, strings.keyboard),
            html("dl", {}, ...shortcuts.flatMap(([key, action]) => [html("dt", {}, html("kbd", {}, key)), " ", html("dd", {}, action), " "])));
    }

    private setFollowsEditor(followsEditor: boolean): void {
        this.followsEditor = followsEditor;
        setPressed(this.followButton, followsEditor);
    }

    private setShowsAllLinks(showsAllLinks: boolean): void {
        this.showsAllLinks = showsAllLinks;
        setPressed(this.allLinksButton, showsAllLinks);
        this.hierarchyView.setShowsAllLinks(showsAllLinks);
    }

    private createCardContent(item: IHierarchyItem): Node[] {
        const typeName = item.node ? this.strings.typeNames[item.node.type] : this.strings.typeNames[item.type];
        const text = html("span", { class: "card-text" }, html("span", { class: "card-name" }, item.node?.name ?? typeName));
        if (item.node) {
            text.append(" ", html("span", { class: "visually-hidden" }, typeName));
        }
        if (item.childIds.length) {
            text.append(" ", html("span", { class: "visually-hidden" }, format(this.strings.itemsBelow, item.childIds.length)));
        }
        return [this.content.createGlyph(item.type), text, ...item.node ? this.content.createBadges(item.node) : []];
    }

    private createMoreContent(direction: "previous" | "next", itemCount: number): Node[] {
        return [html("span", { class: "card-text" },
            html("span", { class: "card-name" }, direction === "next" ? this.strings.showMore : this.strings.showPrevious), " ",
            html("span", { class: "secondary" }, format(this.strings.itemsLeft, itemCount)))];
    }

    private getMatches(nodes: readonly IMetadataGraphNode[]): IMetadataGraphNode[] {
        const query = this.search.query.toLocaleLowerCase();
        return nodes.filter(node => node.name.toLocaleLowerCase().includes(query));
    }

    private getListNodes(): readonly IMetadataGraphNode[] {
        return this.search.query ? this.getMatches(this.visible.nodes) : this.visible.nodes;
    }

    private handleQuery(): void {
        this.updateHighlight();
        if (this.viewMode === "list") {
            this.listView.render(this.getListNodes(), this.selectedId);
        }
        this.renderSummary();
        this.saveState();
        this.announceSummary();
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
