/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import {
    IMetadataGraph, IMetadataGraphEdge, IMetadataGraphNode, IReferenceLocation, ReferenceKind
} from "./metadataGraphModel";

export const EMPTY_GRAPH: IMetadataGraph = { siteName: "", nodes: [], edges: [], mentions: [], checkedTypes: [] };

/** End of a reference: the item that has it, or the item that it refers to. */
export type ReferenceEnd = "source" | "target";

/** An item that's at the other end of a reference. */
export interface IRelatedItem {
    node: IMetadataGraphNode;
    /** Lookup columns that make the reference. */
    columns: string[];
    /** The first place in the content that makes the reference. */
    location?: IReferenceLocation;
    /** "configuration" when any lookup column makes the reference. Undefined for a mention, which might not be one. */
    kind?: ReferenceKind;
}

export interface IReferenceCounts {
    outgoing: number;
    incoming: number;
}

/**
 * Finds the items of a site and their references without searching the whole graph each time.
 */
export class SiteItems {
    private readonly nodesById = new Map<string, IMetadataGraphNode>();
    private readonly indexesById = new Map<string, number>();
    private readonly edgesByEnd: Readonly<Record<ReferenceEnd, Map<string, IMetadataGraphEdge[]>>> = {
        source: new Map(), target: new Map()
    };

    constructor(public readonly graph: IMetadataGraph) {
        graph.nodes.forEach((node, index) => {
            this.nodesById.set(node.id, node);
            this.indexesById.set(node.id, index);
        });
        for (const end of ["source", "target"] as const) {
            for (const edge of graph.edges) {
                const edges = this.edgesByEnd[end].get(edge[end]);
                if (edges) {
                    edges.push(edge);
                } else {
                    this.edgesByEnd[end].set(edge[end], [edge]);
                }
            }
        }
    }

    public get(nodeId: string | undefined): IMetadataGraphNode | undefined {
        return nodeId === undefined ? undefined : this.nodesById.get(nodeId);
    }

    /** Counts the items that an item refers to, and the ones that refer to it. */
    public getCounts(nodeId: string): IReferenceCounts {
        const count = (ownEnd: ReferenceEnd, otherEnd: ReferenceEnd) =>
            new Set((this.edgesByEnd[ownEnd].get(nodeId) ?? []).map(edge => edge[otherEnd])).size;
        return { outgoing: count("source", "target"), incoming: count("target", "source") };
    }

    /**
     * Finds the items that an item refers to, or that refer to it, in the order of the graph's items.
     * @param nodeId Item at one end of the references.
     * @param ownEnd End that the item is at.
     */
    public getRelatedItems(nodeId: string, ownEnd: ReferenceEnd): IRelatedItem[] {
        const otherEnd = ownEnd === "source" ? "target" : "source";
        const items = new Map<string, IRelatedItem>();
        for (const edge of this.edgesByEnd[ownEnd].get(nodeId) ?? []) {
            const node = this.nodesById.get(edge[otherEnd]);
            if (!node) {
                continue;
            }
            const item = items.get(node.id);
            items.set(node.id, {
                node,
                columns: [...item?.columns ?? [], ...edge.kind === "configuration" ? edge.via : []],
                location: item?.location ?? edge.location,
                kind: item?.kind === "configuration" ? item.kind : edge.kind
            });
        }
        return this.sort([...items.values()]);
    }

    /** Finds the items that have the name of an unreferenced item in their content. */
    public getMentions(nodeId: string): IRelatedItem[] {
        return this.sort(this.graph.mentions.flatMap(({ source, target, location }) => {
            const node = target === nodeId ? this.nodesById.get(source) : undefined;
            return node ? [{ node, columns: [], location }] : [];
        }));
    }

    private sort(items: IRelatedItem[]): IRelatedItem[] {
        const getIndex = ({ node }: IRelatedItem) => this.indexesById.get(node.id) ?? 0;
        return items.sort((first, second) => getIndex(first) - getIndex(second));
    }
}
