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

export interface IGraphFilter {
    hiddenTypes: ReadonlySet<MetadataNodeType>;
    hiddenKinds: ReadonlySet<ReferenceKind>;
    /** True to only show items that nothing refers to. */
    unreferencedOnly?: boolean;
    /** Limits the graph to items around one node. */
    focus?: {
        nodeId: string;
        /** Number of references to follow, in either direction. */
        depth: number;
    };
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
    let nodes = graph.nodes.filter(node => !filter.hiddenTypes.has(node.type) && (!filter.unreferencedOnly || node.unreferenced));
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
