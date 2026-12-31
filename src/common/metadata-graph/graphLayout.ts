/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import {
    forceCollide,
    forceLink,
    forceManyBody,
    forceSimulation,
    forceX,
    forceY,
    SimulationLinkDatum,
    SimulationNodeDatum
} from "d3-force";
import { IGraphElements } from "./graphFilter";
import { IMetadataGraphNode } from "./metadataGraphModel";
import { MetadataNodeType } from "./metadataTypes";
import { Steps } from "./timeSlicing";

export interface IPoint {
    x: number;
    y: number;
}

export type Direction = "up" | "down" | "left" | "right";

interface ILayoutNode extends SimulationNodeDatum {
    id: string;
    radius: number;
}

const MIN_RADIUS = 16;
const MAX_RADIUS = 34;
const LABEL_SPACE = 26;
const LINK_LENGTH = 80;
const GRID_COLUMN_WIDTH = 170;
const GRID_ROW_HEIGHT = 85;
const GRID_GAP = 110;
const MIN_GRID_COLUMNS = 6;
const MAX_TICKS = 300;
const LARGE_GRAPH_NODE_COUNT = 1000;
const LARGE_GRAPH_TICKS = 100;
const LABEL_LINE_LENGTH = 22;

/**
 * Gets the radius of a node. Nodes with more references are larger.
 * @param degree Number of references to and from the node.
 * @returns Radius in graph units.
 */
export function getNodeRadius(degree: number): number {
    return Math.min(MAX_RADIUS, MIN_RADIUS + Math.sqrt(degree) * 2);
}

/**
 * Splits a name into short lines. Names are never cut off, so the visible label always matches the name
 * that screen readers announce.
 * @param name Item name.
 * @returns Lines that make up the full name when they're joined.
 */
export function wrapLabel(name: string): string[] {
    const lines = [""];
    for (const part of name.match(/[^\s/._-]*[\s/._-]?/g) ?? []) {
        for (let start = 0; start < part.length; start += LABEL_LINE_LENGTH) {
            const text = part.slice(start, start + LABEL_LINE_LENGTH);
            const line = lines[lines.length - 1];
            if (line && line.length + text.trimEnd().length > LABEL_LINE_LENGTH) {
                lines.push(text);
            } else {
                lines[lines.length - 1] = line + text;
            }
        }
    }
    return lines;
}

/**
 * Counts the references to and from each node.
 * @param graph Nodes and edges.
 * @returns Reference counts by node ID.
 */
export function getDegrees(graph: IGraphElements): Map<string, number> {
    const degrees = new Map(graph.nodes.map(node => [node.id, 0]));
    for (const edge of graph.edges) {
        degrees.set(edge.source, (degrees.get(edge.source) ?? 0) + 1);
        degrees.set(edge.target, (degrees.get(edge.target) ?? 0) + 1);
    }
    return degrees;
}

/**
 * Places unconnected nodes in rows below the network. The rows are about as wide as the network.
 */
function placeInGrid(nodes: IMetadataGraphNode[], positions: Map<string, IPoint>): void {
    const points = [...positions.values()];
    const left = points.reduce((minimum, point) => Math.min(minimum, point.x), 0);
    const right = points.reduce((maximum, point) => Math.max(maximum, point.x), 0);
    const top = points.length ? points.reduce((maximum, point) => Math.max(maximum, point.y), -Infinity) + GRID_GAP : 0;
    const columnCount = Math.max(
        MIN_GRID_COLUMNS,
        Math.floor((right - left) / GRID_COLUMN_WIDTH) + 1,
        Math.ceil(Math.sqrt(nodes.length)));
    const gridLeft = (left + right - (Math.min(columnCount, nodes.length) - 1) * GRID_COLUMN_WIDTH) / 2;
    nodes.forEach((node, index) => positions.set(node.id, {
        x: gridLeft + (index % columnCount) * GRID_COLUMN_WIDTH,
        y: top + Math.floor(index / columnCount) * GRID_ROW_HEIGHT
    }));
}

/**
 * Calculates where to draw each node. Connected nodes are arranged so that items that refer to each other
 * are close together. The result is the same every time for the same graph.
 * @param graph Nodes and edges to arrange. Nodes should be sorted by type.
 * @param lastTypes Types to put after the other unconnected nodes, so that hiding them doesn't leave gaps.
 * @returns Steps that calculate node centers by node ID.
 */
export function* layoutGraph(graph: IGraphElements, lastTypes: readonly MetadataNodeType[] = []): Steps<Map<string, IPoint>> {
    const degrees = getDegrees(graph);
    const connectedNodes: ILayoutNode[] = graph.nodes
        .filter(node => degrees.get(node.id))
        .map(node => ({ id: node.id, radius: getNodeRadius(degrees.get(node.id) ?? 0) }));
    const links: SimulationLinkDatum<ILayoutNode>[] = graph.edges.map(({ source, target }) => ({ source, target }));

    const simulation = forceSimulation(connectedNodes)
        .force("link", forceLink<ILayoutNode, SimulationLinkDatum<ILayoutNode>>(links).id(node => node.id).distance(LINK_LENGTH))
        .force("charge", forceManyBody<ILayoutNode>().strength(-400).distanceMax(600))
        .force("x", forceX<ILayoutNode>(0).strength(0.06))
        .force("y", forceY<ILayoutNode>(0).strength(0.12))
        .force("collide", forceCollide<ILayoutNode>(node => node.radius + LABEL_SPACE))
        .stop();
    const tickCount = connectedNodes.length > LARGE_GRAPH_NODE_COUNT ? LARGE_GRAPH_TICKS : MAX_TICKS;
    for (let tick = 0; tick < tickCount; tick++) {
        yield;
        simulation.tick();
    }

    const positions = new Map<string, IPoint>(connectedNodes.map(({ id, x = 0, y = 0 }) => [id, { x, y }]));
    const unconnectedNodes = graph.nodes.filter(node => !degrees.get(node.id));
    const isLast = (node: IMetadataGraphNode) => lastTypes.includes(node.type);
    placeInGrid([...unconnectedNodes.filter(node => !isLast(node)), ...unconnectedNodes.filter(isLast)], positions);
    return positions;
}

/**
 * Finds the closest node in a direction, for arrow key navigation.
 * @param positions Node centers by node ID.
 * @param currentId Node to move from.
 * @param direction Direction to move in.
 * @returns The ID of the closest node, or undefined when there's no node in that direction.
 */
export function findNodeInDirection(
    positions: ReadonlyMap<string, IPoint>,
    currentId: string,
    direction: Direction
): string | undefined {
    const current = positions.get(currentId);
    if (!current) {
        return undefined;
    }

    const isHorizontal = direction === "left" || direction === "right";
    const sign = direction === "right" || direction === "down" ? 1 : -1;
    let closestId: string | undefined;
    let closestScore = Infinity;
    positions.forEach((position, id) => {
        const deltaX = position.x - current.x;
        const deltaY = position.y - current.y;
        const along = sign * (isHorizontal ? deltaX : deltaY);
        const across = Math.abs(isHorizontal ? deltaY : deltaX);
        // Only consider the 90-degree cone in the direction of the arrow, and prefer nodes straight ahead.
        if (along > 0 && across <= along && along + across * 2 < closestScore) {
            closestId = id;
            closestScore = along + across * 2;
        }
    });
    return closestId;
}
