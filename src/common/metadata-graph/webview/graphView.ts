/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { IGraphElements } from "../graphFilter";
import { Direction, findNodeInDirection, getNodeRadius, IPoint, wrapLabel } from "../graphLayout";
import { findFittingLabels } from "../labelLayout";
import { IMetadataGraphEdge, IMetadataGraphNode } from "../metadataGraphModel";
import { createNodeShape, svg } from "./dom";
import { createClickHandler, IDrawingView, IItemViewCallbacks } from "./itemView";

export interface IGraphViewOptions extends IItemViewCallbacks {
    label: string;
    helpId: string;
    getNodeLabel(node: IMetadataGraphNode): string;
}

export interface IGraphHighlight {
    selectedId?: string;
    /** Nodes to emphasize. Other nodes are dimmed. Undefined when nothing is dimmed. */
    nodeIds?: ReadonlySet<string>;
}

interface INodeElement {
    element: SVGGElement;
    radius: number;
    degree: number;
    /** Number of lines and longest line of the label, to estimate its size. Measuring thousands of labels is slow. */
    label: { lineCount: number; length: number };
}

const MIN_SCALE = 0.05;
const MAX_SCALE = 3;
const MAX_FIT_SCALE = 1.25;
const MIN_READABLE_SCALE = 0.7;
const LABEL_FONT_SIZE = 12;
/** Labels don't get smaller than this share of their full size on the screen. */
const MIN_LABEL_SCALE = 0.92;
/** Average width and height of a character, as a share of the font size. */
const CHARACTER_WIDTH = 0.56;
const LINE_HEIGHT = 1.15;
/** Space between a node and its label. */
const LABEL_GAP = 3;
const ZOOM_STEP = 1.25;
/** Share of the visible area that the graph moves by. */
const PAN_STEP = 0.25;
const FIT_PADDING = 60;
/** Space around a node for its focus ring, in graph units. */
const FOCUS_RING_SPACE = 8;
const REVEAL_MARGIN = 4;
/** With more nodes than this, unrelated items cover the ones that are connected to the selected item. */
const MAX_UNCROWDED_NODE_COUNT = 1000;
const DRAG_THRESHOLD = 4;
const ARROW_GAP = 4;
const CONTENT_EDGE_CURVE = 0.12;

const DIRECTION_BY_KEY: Readonly<Record<string, Direction>> = {
    ArrowUp: "up",
    ArrowDown: "down",
    ArrowLeft: "left",
    ArrowRight: "right"
};

/**
 * Draws the graph and handles pointer and keyboard interaction. Nodes are options in a listbox, so
 * screen readers announce each node's name, type, position, and selection state.
 */
export class GraphView implements IDrawingView {
    public readonly element: SVGSVGElement;

    private readonly viewport = svg("g");
    private readonly edgeLayer = svg("g", { "aria-hidden": "true" });
    private readonly nodeLayer: SVGGElement;
    private readonly nodeElements = new Map<string, INodeElement>();
    private readonly edgeElements = new Map<IMetadataGraphEdge, SVGPathElement>();
    private highlightedIds: ReadonlySet<string> | undefined;
    private labelsFrame: number | undefined;
    private labelSize = LABEL_FONT_SIZE;
    private nodeIds: string[] = [];
    private positions = new Map<string, IPoint>();
    private activeId: string | undefined;
    private selectedId: string | undefined;
    private translation: IPoint = { x: 0, y: 0 };
    private scale = 1;
    /** True until the user moves or zooms the graph, so that it keeps fitting when the panel is resized. */
    private shouldFitOnResize = true;
    /** Node to center when the graph becomes visible. */
    private pendingCenterId: string | undefined;
    private dragStart: { pointer: IPoint; translation: IPoint } | undefined;

    constructor(private readonly options: IGraphViewOptions) {
        this.nodeLayer = svg("g", { role: "listbox", "aria-label": options.label, "aria-describedby": options.helpId });
        this.viewport.append(this.edgeLayer, this.nodeLayer);
        this.element = svg("svg", { class: "graph", role: "none" },
            svg("defs", {}, ...["arrow", "arrow-highlighted", "arrow-muted"].map(id => this.createArrow(id))), this.viewport);

        this.element.addEventListener("keydown", event => this.handleKeyDown(event));
        this.element.addEventListener("wheel", event => this.handleWheel(event), { passive: false });
        this.nodeLayer.addEventListener("focusin", event => {
            const nodeId = this.getNodeId(event.target);
            if (nodeId) {
                this.element.classList.remove("names-dismissed");
                this.setActiveNode(nodeId);
                // Moving the graph while the pointer is down would move the node away before the click finishes.
                if (!this.dragStart) {
                    this.revealNode(nodeId);
                }
            }
        });
        this.addPointerHandlers();
        this.addNameHandlers();
        new ResizeObserver(() => {
            if (this.pendingCenterId) {
                this.reveal(this.pendingCenterId);
            } else if (this.shouldFitOnResize) {
                this.fit();
            } else if (this.selectedId) {
                // Opening a file beside the graph makes the graph narrower, which can hide the selected item.
                this.revealNode(this.selectedId);
            }
        }).observe(this.element);
    }

    /**
     * Draws nodes and edges, replacing what was drawn before.
     * @param graph Nodes and edges to draw.
     * @param positions Node centers by node ID.
     * @param degrees Reference counts by node ID.
     * @param fallbackId Node to make the tab stop when the current one is no longer in the graph.
     */
    public render(
        graph: IGraphElements,
        positions: Map<string, IPoint>,
        degrees: ReadonlyMap<string, number>,
        fallbackId?: string
    ): void {
        const isFirstDraw = !this.positions.size;
        this.positions = new Map(graph.nodes.map(node => [node.id, positions.get(node.id) ?? { x: 0, y: 0 }]));
        this.nodeIds = graph.nodes.map(node => node.id);
        this.nodeElements.clear();
        this.edgeElements.clear();

        graph.nodes.forEach(node => this.nodeElements.set(node.id, this.createNode(node, degrees.get(node.id) ?? 0)));
        graph.edges.forEach(edge => this.edgeElements.set(edge, this.createEdge(edge)));
        this.edgeLayer.replaceChildren(...this.edgeElements.values());
        this.nodeLayer.replaceChildren(...[...this.nodeElements.values()].map(node => node.element));
        this.setActiveNode([this.activeId, fallbackId].find(id => id && this.nodeElements.has(id)) ?? this.nodeIds[0]);
        if (isFirstDraw && this.shouldFitOnResize) {
            this.fit();
        }
        this.scheduleLabels();
    }

    /**
     * Emphasizes the selected node and the nodes that are related to it or that match a search.
     */
    public setHighlight({ selectedId, nodeIds }: IGraphHighlight): void {
        this.selectedId = selectedId;
        this.highlightedIds = nodeIds;
        if (selectedId) {
            // The details of the item take some of the space. Fitting the graph again would move it under the pointer.
            this.shouldFitOnResize = false;
        }
        this.element.classList.toggle("has-highlight", nodeIds !== undefined);
        this.element.classList.toggle("crowded", this.nodeElements.size > MAX_UNCROWDED_NODE_COUNT);
        this.nodeElements.forEach(({ element }, id) => {
            element.setAttribute("aria-selected", String(id === selectedId));
            element.classList.toggle("highlighted", nodeIds?.has(id) ?? false);
        });
        this.edgeElements.forEach((element, edge) => {
            const isHighlighted = selectedId !== undefined && (edge.source === selectedId || edge.target === selectedId);
            element.classList.toggle("highlighted", isHighlighted);
            element.setAttribute(
                "marker-end", `url(#${isHighlighted ? "arrow-highlighted" : nodeIds ? "arrow-muted" : "arrow"})`);
        });
        this.scheduleLabels();
    }

    public get activeElement(): SVGElement | undefined {
        return this.activeId ? this.nodeElements.get(this.activeId)?.element : undefined;
    }

    public zoomIn(): void {
        this.zoom(ZOOM_STEP);
    }

    public zoomOut(): void {
        this.zoom(1 / ZOOM_STEP);
    }

    /**
     * Shows more of the graph in one direction. An alternative to dragging.
     */
    public pan(direction: Direction): void {
        const { width, height } = this.element.getBoundingClientRect();
        const offsets: Record<Direction, IPoint> = {
            left: { x: width * PAN_STEP, y: 0 },
            right: { x: -width * PAN_STEP, y: 0 },
            up: { x: 0, y: height * PAN_STEP },
            down: { x: 0, y: -height * PAN_STEP }
        };
        this.shouldFitOnResize = false;
        this.translation = { x: this.translation.x + offsets[direction].x, y: this.translation.y + offsets[direction].y };
        this.applyTransform();
    }

    /**
     * Scales and moves the graph so that every node is visible.
     */
    public fit(): void {
        const { width, height } = this.element.getBoundingClientRect();
        this.shouldFitOnResize = true;
        if (width && height && this.positions.size) {
            const { center, scale } = this.getFit([...this.positions.values()]);
            this.scale = scale;
            this.centerOn(center);
        }
    }

    /** Finds the scale and position that make some nodes fill the visible area. */
    private getFit(points: readonly IPoint[]): { center: IPoint; scale: number } {
        const { width, height } = this.element.getBoundingClientRect();
        const [left, right] = getRange(points.map(point => point.x));
        const [top, bottom] = getRange(points.map(point => point.y));
        return {
            center: { x: (left + right) / 2, y: (top + bottom) / 2 },
            scale: clamp(
                Math.min(width / (right - left + FIT_PADDING * 2), height / (bottom - top + FIT_PADDING * 2)),
                MIN_SCALE,
                MAX_FIT_SCALE
            )
        };
    }

    /**
     * Moves the graph to a node, at a readable size, and shows the nodes that it's connected to if there's space.
     */
    public reveal(nodeId: string): void {
        const position = this.positions.get(nodeId);
        const isVisible = this.element.getBoundingClientRect().width > 0;
        this.pendingCenterId = position && !isVisible ? nodeId : undefined;
        if (position && isVisible) {
            this.shouldFitOnResize = false;
            const nearbyIds = new Set([nodeId]);
            for (const { source, target } of this.edgeElements.keys()) {
                if (source === nodeId || target === nodeId) {
                    nearbyIds.add(source).add(target);
                }
            }
            const { center, scale } = this.getFit([...nearbyIds].flatMap(id => this.positions.get(id) ?? []));
            const isReadable = scale >= MIN_READABLE_SCALE;
            this.scale = isReadable ? Math.min(scale, Math.max(1, this.scale)) : Math.max(this.scale, MIN_READABLE_SCALE);
            this.centerOn(isReadable ? center : position);
        }
    }

    private createArrow(id: string): SVGMarkerElement {
        return svg("marker", {
            id, viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 9, markerHeight: 9,
            markerUnits: "userSpaceOnUse", orient: "auto"
        }, svg("path", { class: id, d: "M0,0 L10,5 L0,10 Z" }));
    }

    private createNode(node: IMetadataGraphNode, degree: number): INodeElement {
        const radius = getNodeRadius(degree);
        const { x, y } = this.positions.get(node.id) ?? { x: 0, y: 0 };
        const labelLines = wrapLabel(node.name);
        const element = svg("g", {
            class: `node type-${node.type}${node.missing ? " missing" : ""}`,
            role: "option",
            tabindex: -1,
            transform: `translate(${x},${y})`,
            "aria-label": this.options.getNodeLabel(node),
            "aria-selected": "false",
            "data-node-id": node.id
        },
        svg("circle", { class: "focus-ring", r: radius + 5 }),
        ...createNodeShape(node.type, radius),
        svg("text", { class: "label", y: radius + LABEL_GAP, "aria-hidden": "true" },
            ...labelLines.map(line => svg("tspan", { x: 0, dy: "1.1em" }, line))));
        return {
            element, radius, degree,
            label: { lineCount: labelLines.length, length: Math.max(...labelLines.map(line => line.length)) }
        };
    }

    private createEdge(edge: IMetadataGraphEdge): SVGPathElement {
        const source = this.positions.get(edge.source) ?? { x: 0, y: 0 };
        const target = this.positions.get(edge.target) ?? { x: 0, y: 0 };
        const curve = edge.kind === "content" ? CONTENT_EDGE_CURVE : 0;
        const control = {
            x: (source.x + target.x) / 2 - (target.y - source.y) * curve,
            y: (source.y + target.y) / 2 + (target.x - source.x) * curve
        };
        const start = moveToward(source, control, this.nodeElements.get(edge.source)?.radius ?? 0);
        const end = moveToward(target, control, (this.nodeElements.get(edge.target)?.radius ?? 0) + ARROW_GAP);
        return svg("path", {
            class: `edge ${edge.kind}`,
            d: `M${start.x},${start.y} Q${control.x},${control.y} ${end.x},${end.y}`,
            "marker-end": "url(#arrow)"
        });
    }

    private getNodeId(target: EventTarget | null): string | undefined {
        return target instanceof Element
            ? target.closest(".node")?.getAttribute("data-node-id") ?? undefined
            : undefined;
    }

    /**
     * Finds the node that a pointer event is on. Names can cover other nodes, so circles take priority over names.
     */
    private getNodeIdAtPointer(event: MouseEvent): string | undefined {
        // Clicks from assistive technology have no detail, and might not have a position.
        const circle = event.detail > 0
            ? document.elementsFromPoint(event.clientX, event.clientY).find(element => element.matches(".graph .shape"))
            : undefined;
        return this.getNodeId(circle ?? event.target);
    }

    /**
     * Makes one node the tab stop, so that Tab moves past the graph instead of through every node.
     */
    private setActiveNode(nodeId: string | undefined): void {
        if (this.activeId) {
            this.nodeElements.get(this.activeId)?.element.setAttribute("tabindex", "-1");
        }
        this.activeId = nodeId;
        if (nodeId) {
            this.nodeElements.get(nodeId)?.element.setAttribute("tabindex", "0");
        }
    }

    private handleKeyDown(event: KeyboardEvent): void {
        const nodeId = this.getNodeId(event.target);
        if (!nodeId || event.ctrlKey || event.metaKey || event.altKey) {
            return;
        }

        const index = this.nodeIds.indexOf(nodeId);
        const lastIndex = this.nodeIds.length - 1;
        const actions: Record<string, () => void> = {
            PageDown: () => this.focusNode(this.nodeIds[Math.min(index + 1, lastIndex)]),
            PageUp: () => this.focusNode(this.nodeIds[Math.max(index - 1, 0)]),
            Home: () => this.focusNode(this.nodeIds[0]),
            End: () => this.focusNode(this.nodeIds[lastIndex]),
            Enter: () => this.options.onActivate(nodeId),
            " ": () => this.options.onSelect(nodeId),
            Escape: () => this.options.onClearSelection(),
            "+": () => this.zoomIn(),
            "=": () => this.zoomIn(),
            "-": () => this.zoomOut(),
            "0": () => this.fit()
        };
        const direction = DIRECTION_BY_KEY[event.key];
        const action = direction
            ? () => this.focusNode(findNodeInDirection(this.positions, nodeId, direction) ?? nodeId)
            : actions[event.key];
        if (action) {
            event.preventDefault();
            action();
        }
    }

    private handleWheel(event: WheelEvent): void {
        event.preventDefault();
        const { left, top } = this.element.getBoundingClientRect();
        this.zoom(Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0015)), {
            x: event.clientX - left,
            y: event.clientY - top
        });
    }

    private addPointerHandlers(): void {
        const handleClick = createClickHandler(this.options);
        let isDragging = false;

        this.element.addEventListener("pointerdown", event => {
            if (event.button === 0) {
                this.dragStart = { pointer: { x: event.clientX, y: event.clientY }, translation: { ...this.translation } };
                isDragging = false;
            }
        });
        this.element.addEventListener("pointermove", event => {
            const start = this.dragStart;
            if (!start) {
                return;
            }
            const deltaX = event.clientX - start.pointer.x;
            const deltaY = event.clientY - start.pointer.y;
            if (!isDragging && Math.hypot(deltaX, deltaY) > DRAG_THRESHOLD) {
                isDragging = true;
                this.element.setPointerCapture(event.pointerId);
                this.element.classList.add("dragging");
            }
            if (isDragging) {
                this.shouldFitOnResize = false;
                this.translation = { x: start.translation.x + deltaX, y: start.translation.y + deltaY };
                this.applyTransform();
            }
        });
        const endDrag = () => {
            this.dragStart = undefined;
            this.element.classList.remove("dragging");
        };
        this.element.addEventListener("pointerup", endDrag);
        this.element.addEventListener("pointercancel", endDrag);
        this.element.addEventListener("click", event => {
            if (isDragging) {
                isDragging = false;
                return;
            }
            handleClick(event, this.getNodeIdAtPointer(event));
        });
        this.element.addEventListener("mousedown", event => {
            const nodeId = this.getNodeIdAtPointer(event);
            if (nodeId && nodeId !== this.getNodeId(event.target)) {
                // Otherwise, the node whose name is on top gets focus.
                event.preventDefault();
                this.focusNode(nodeId);
            }
        });
    }

    /**
     * Lets people hide a name that appeared because of the pointer or focus, because it can cover other items.
     */
    private addNameHandlers(): void {
        document.addEventListener("keydown", event => {
            if (event.key === "Escape") {
                this.element.classList.add("names-dismissed");
            }
            // The tooltip can stop the event from reaching the document again.
        }, true);
        this.element.addEventListener("pointerover", event => {
            const previousId = this.getNodeId(event.relatedTarget);
            if (this.getNodeId(event.target) !== previousId) {
                this.element.classList.remove("names-dismissed");
            }
        });
    }

    private zoom(factor: number, around?: IPoint): void {
        const { width, height } = this.element.getBoundingClientRect();
        const center = around ?? { x: width / 2, y: height / 2 };
        const scale = clamp(this.scale * factor, MIN_SCALE, MAX_SCALE);
        const ratio = scale / this.scale;
        this.translation = {
            x: center.x - (center.x - this.translation.x) * ratio,
            y: center.y - (center.y - this.translation.y) * ratio
        };
        this.scale = scale;
        this.shouldFitOnResize = false;
        this.applyTransform();
    }

    private centerOn(point: IPoint): void {
        const { width, height } = this.element.getBoundingClientRect();
        this.translation = { x: width / 2 - point.x * this.scale, y: height / 2 - point.y * this.scale };
        this.applyTransform();
    }

    private focusNode(nodeId: string): void {
        this.nodeElements.get(nodeId)?.element.focus();
    }

    /**
     * Moves the graph when keyboard focus lands on a node that's outside the visible area.
     */
    private revealNode(nodeId: string): void {
        const position = this.positions.get(nodeId);
        if (!position) {
            return;
        }
        const { width, height } = this.element.getBoundingClientRect();
        const x = position.x * this.scale + this.translation.x;
        const y = position.y * this.scale + this.translation.y;
        const margin = ((this.nodeElements.get(nodeId)?.radius ?? 0) + FOCUS_RING_SPACE) * this.scale + REVEAL_MARGIN;
        if (x < margin || y < margin || x > width - margin || y > height - margin) {
            this.shouldFitOnResize = false;
            this.centerOn(position);
        }
    }

    private applyTransform(): void {
        this.viewport.setAttribute("transform", `translate(${this.translation.x},${this.translation.y}) scale(${this.scale})`);
        const labelSize = LABEL_FONT_SIZE * Math.max(1, MIN_LABEL_SCALE / this.scale);
        if (labelSize !== this.labelSize) {
            this.labelSize = labelSize;
            this.element.style.setProperty("--label-size", `${labelSize}px`);
            this.scheduleLabels();
        }
    }

    /**
     * Hides the labels that would cover more important ones, before the next frame. The label of a node that's
     * hidden here appears when the pointer or keyboard focus is on the node.
     */
    private scheduleLabels(): void {
        this.labelsFrame = this.labelsFrame ?? requestAnimationFrame(() => {
            this.labelsFrame = undefined;
            const getPriority = (id: string, degree: number) =>
                id === this.selectedId ? Infinity : degree + (this.highlightedIds?.has(id) ? 1e6 : 0);
            const nodes = [...this.nodeElements].map(([id, node]) => ({ id, ...node, priority: getPriority(id, node.degree) }))
                .sort((first, second) => second.priority - first.priority);
            const fittingIds = findFittingLabels(nodes.map(({ id, radius, label }) => {
                const { x, y } = this.positions.get(id) ?? { x: 0, y: 0 };
                const width = label.length * this.labelSize * CHARACTER_WIDTH;
                return {
                    id, left: x - width / 2, top: y + radius + LABEL_GAP, width, height: label.lineCount * this.labelSize * LINE_HEIGHT
                };
            }));
            nodes.forEach(({ id, element }) => element.classList.toggle("label-hidden", !fittingIds.has(id)));
        });
    }
}

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

function getRange(values: number[]): [number, number] {
    return values.reduce<[number, number]>(
        ([min, max], value) => [Math.min(min, value), Math.max(max, value)], [Infinity, -Infinity]);
}

function moveToward(from: IPoint, to: IPoint, distance: number): IPoint {
    const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    return { x: from.x + (to.x - from.x) / length * distance, y: from.y + (to.y - from.y) / length * distance };
}
