/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { IMetadataGraphEdge, IMetadataGraphNode, ReferenceKind } from "./metadataGraphModel";
import { MetadataNodeType } from "./metadataTypes";

export interface IGraphElements {
    nodes: IMetadataGraphNode[];
    edges: IMetadataGraphEdge[];
}

/** What's special about an item: nothing refers to it, or content refers to it but it doesn't exist. */
export type NodeState = "unreferenced" | "missing";

export interface IGraphFilter {
    hiddenTypes: ReadonlySet<MetadataNodeType>;
    hiddenKinds: ReadonlySet<ReferenceKind>;
    /** Limits the graph to items in any of these states. Every item is shown when this is empty. */
    states?: ReadonlySet<NodeState>;
    /** Limits the graph to items around one node. */
    focus?: {
        nodeId: string;
        /** Number of references to follow, in either direction. */
        depth: number;
    };
}

/**
 * Checks whether an item is in one of some states.
 * @returns True also when there are no states to check.
 */
export function matchesStates(node: IMetadataGraphNode, states: ReadonlySet<NodeState>): boolean {
    return !states.size || [...states].some(state => node[state]);
}

/**
 * Finds the nodes that can be reached from a node, following references in either direction.
 */
function findNearbyIds(edges: readonly IMetadataGraphEdge[], nodeId: string, depth: number): Set<string> {
    const nearbyIds = new Set([nodeId]);
    for (let level = 0; level < depth; level++) {
        const previousIds = new Set(nearbyIds);
        for (const edge of edges) {
            if (previousIds.has(edge.source)) {
                nearbyIds.add(edge.target);
            }
            if (previousIds.has(edge.target)) {
                nearbyIds.add(edge.source);
            }
        }
    }
    return nearbyIds;
}

/**
 * Gets the part of a graph that matches a filter.
 * @param graph Nodes and edges to filter.
 * @param filter Hidden types and reference kinds, and optional limits.
 * @returns Visible nodes, and the edges between them.
 */
export function filterGraph(graph: IGraphElements, filter: IGraphFilter): IGraphElements {
    let nodes = graph.nodes.filter(node => !filter.hiddenTypes.has(node.type) && matchesStates(node, filter.states ?? new Set()));
    let visibleIds = new Set(nodes.map(node => node.id));
    let edges = graph.edges.filter(edge =>
        !filter.hiddenKinds.has(edge.kind) && visibleIds.has(edge.source) && visibleIds.has(edge.target));

    if (filter.focus && visibleIds.has(filter.focus.nodeId)) {
        visibleIds = findNearbyIds(edges, filter.focus.nodeId, filter.focus.depth);
        nodes = nodes.filter(node => visibleIds.has(node.id));
        edges = edges.filter(edge => visibleIds.has(edge.source) && visibleIds.has(edge.target));
    }

    return { nodes, edges };
}
