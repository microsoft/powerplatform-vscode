/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { IGraphElements } from "./graphFilter";
import { IMetadataGraphEdge, IMetadataGraphNode, ReferenceKind } from "./metadataGraphModel";
import { MetadataNodeType } from "./metadataTypes";

/**
 * How items are arranged: `structure` puts an item above what it contains and uses, starting at the website.
 * `usage` puts an item above the items that use it, so that a page template is above its pages.
 */
export type HierarchyMode = "structure" | "usage";

/**
 * One position in the hierarchy. An item that's used in several places has a position in each of them.
 */
export interface IHierarchyItem {
    /** Identifies the position. Stays the same when the site is loaded again. */
    key: string;
    type: MetadataNodeType;
    /** The item at this position. Undefined for a group of items that have the same type. */
    node?: IMetadataGraphNode;
    /** How the item is connected to the item above it. */
    kind: ReferenceKind;
    parent?: IHierarchyItem;
    /** Items directly below this one. */
    childIds: readonly string[];
    /** True when the same item is also above this position. It isn't expanded again, so loops end here. */
    isRepeated: boolean;
}

/** Lookup columns that point from an item to the item that contains it. */
const CONTAINER_COLUMNS: Partial<Record<MetadataNodeType, readonly string[]>> = {
    webPage: ["parentpageid", "websiteid"],
    webFile: ["parentpageid"],
    advancedFormStep: ["webform"],
    tablePermission: ["parententitypermission"]
};

/** Items of one type are grouped when there are more than this many next to items of other types. */
const MAX_UNGROUPED_ITEMS = 20;

/** Number of items to show below a position at first. Drawing thousands of items at once would freeze the view. */
export const HIERARCHY_PAGE_SIZE = 200;
const MAX_INITIAL_ITEMS = 400;
export const MAX_EXPANDED_ITEMS = 2000;

export interface IExpansion {
    /** Positions to expand. */
    keys: string[];
    /** False when there are too many items to expand all of them. */
    isComplete: boolean;
}

/**
 * Arranges a graph as a hierarchy. Positions are created on demand, because a graph with shared items and
 * loops has far more positions than items.
 */
export class GraphHierarchy {
    private readonly nodesById: ReadonlyMap<string, IMetadataGraphNode>;
    /** IDs and reference kinds of the items below each item, in display order. */
    private readonly childrenById: ReadonlyMap<string, ReadonlyMap<string, ReferenceKind>>;

    constructor(private readonly graph: IGraphElements, private readonly mode: HierarchyMode) {
        this.nodesById = new Map(graph.nodes.map(node => [node.id, node]));
        this.childrenById = this.connectItems();
    }

    /**
     * Gets the positions at the top of the hierarchy.
     */
    public getRoots(): IHierarchyItem[] {
        if (this.mode === "usage") {
            return this.createGroups(this.graph.nodes.map(node => node.id));
        }
        const websites = this.graph.nodes.filter(node => node.type === "website");
        const reachedIds = new Set<string>();
        websites.forEach(website => this.markReachable(website.id, reachedIds));
        return [
            ...websites.map(website => this.createItem(website.id)),
            ...this.createGroups(this.findTopIds(reachedIds))
        ];
    }

    /**
     * Gets the positions directly below a position.
     */
    public getChildren(item: IHierarchyItem): IHierarchyItem[] {
        if (!item.node) {
            return item.childIds.map(id => this.createItem(id, item));
        }
        const idsByType = this.groupByType(item.childIds);
        return [...idsByType].flatMap(([type, ids]) => idsByType.size > 1 && ids.length > MAX_UNGROUPED_ITEMS
            ? [this.createGroup(type, ids, item)]
            : ids.map(id => this.createItem(id, item)));
    }

    /**
     * Finds the position of an item that's closest to the top.
     */
    public findItem(nodeId: string): IHierarchyItem | undefined {
        const queue = this.getRoots();
        const visitedIds = new Set<string>();
        for (const item of queue) {
            if (item.node?.id === nodeId) {
                return item;
            }
            if (item.node && visitedIds.has(item.node.id)) {
                continue;
            }
            if (item.node) {
                visitedIds.add(item.node.id);
            }
            queue.push(...this.getChildren(item));
        }
        return undefined;
    }

    /**
     * Gets the positions to expand at first: the top-level pages, or the pages that use each page template.
     */
    public getInitiallyExpandedKeys(): string[] {
        const expandedTypes: readonly MetadataNodeType[] = this.mode === "usage" ? ["pageTemplate"] : ["website", "webPage"];
        return this.expand(item => expandedTypes.includes(item.type) && !item.parent?.parent, MAX_INITIAL_ITEMS).keys;
    }

    /**
     * Gets the positions to expand so that every item's content is visible once, level by level. Expanding every
     * position isn't possible for sites with many shared items, and very large sites have too many items to draw.
     */
    public getAllExpandableKeys(): IExpansion {
        return this.expand(() => true, MAX_EXPANDED_ITEMS);
    }

    private expand(shouldExpand: (item: IHierarchyItem) => boolean, maxItemCount: number): IExpansion {
        const keys: string[] = [];
        const expandedIds = new Set<string>();
        let itemCount = 0;
        const queue = this.getRoots();
        // The queue grows while it's read.
        for (const item of queue) {
            if (!item.childIds.length || (item.node && expandedIds.has(item.node.id)) || !shouldExpand(item)) {
                continue;
            }
            const children = this.getChildren(item).slice(0, HIERARCHY_PAGE_SIZE);
            itemCount += children.length;
            if (itemCount > maxItemCount) {
                return { keys, isComplete: false };
            }
            if (item.node) {
                expandedIds.add(item.node.id);
            }
            keys.push(item.key);
            queue.push(...children);
        }
        return { keys, isComplete: true };
    }

    private connectItems(): Map<string, Map<string, ReferenceKind>> {
        const order = new Map(this.graph.nodes.map((node, index) => [node.id, index]));
        const childrenById = new Map(this.graph.nodes.map(node => [node.id, new Map<string, ReferenceKind>()]));
        const relations = this.graph.edges
            .map(edge => ({ ...this.getRelation(edge), kind: edge.kind }))
            .sort((first, second) => (order.get(first.childId ?? "") ?? 0) - (order.get(second.childId ?? "") ?? 0));
        for (const { parentId, childId, kind } of relations) {
            const children = parentId ? childrenById.get(parentId) : undefined;
            if (children && childId && children.get(childId) !== "configuration") {
                children.set(childId, kind);
            }
        }
        return childrenById;
    }

    private getRelation({ source, target, kind, via }: IMetadataGraphEdge): { parentId?: string; childId?: string } {
        const sourceType = this.nodesById.get(source)?.type;
        const containerColumns = sourceType && CONTAINER_COLUMNS[sourceType];
        const isContained = via.some(column => containerColumns?.includes(column));
        if (this.mode === "usage") {
            // Being inside an item isn't the same as using it.
            return isContained ? {} : { parentId: target, childId: source };
        }
        if (kind === "content" && this.nodesById.get(target)?.type === "webPage") {
            // A link to a page doesn't make the page part of the item. Pages are below their parent page.
            return {};
        }
        return isContained ? { parentId: target, childId: source } : { parentId: source, childId: target };
    }

    private markReachable(nodeId: string, reachedIds: Set<string>): void {
        const stack = [nodeId];
        for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
            if (!reachedIds.has(id)) {
                reachedIds.add(id);
                stack.push(...this.childrenById.get(id)?.keys() ?? []);
            }
        }
    }

    /**
     * Finds the items to show at the top so that every item that isn't part of the website is in the hierarchy.
     */
    private findTopIds(reachedIds: Set<string>): string[] {
        const childIds = new Set([...this.childrenById.values()].flatMap(children => [...children.keys()]));
        const topIds = new Set<string>();
        const addTopIds = (nodes: IMetadataGraphNode[]) => nodes.forEach(({ id }) => {
            if (!reachedIds.has(id)) {
                topIds.add(id);
                this.markReachable(id, reachedIds);
            }
        });
        addTopIds(this.graph.nodes.filter(node => !childIds.has(node.id)));
        // Only items in loops are left, such as two unused templates that include each other.
        addTopIds(this.graph.nodes);
        return this.graph.nodes.map(node => node.id).filter(id => topIds.has(id));
    }

    private groupByType(ids: readonly string[]): Map<MetadataNodeType, string[]> {
        const idsByType = new Map<MetadataNodeType, string[]>();
        for (const id of ids) {
            const type = this.nodesById.get(id)?.type ?? "other";
            const typeIds = idsByType.get(type);
            if (typeIds) {
                typeIds.push(id);
            } else {
                idsByType.set(type, [id]);
            }
        }
        return idsByType;
    }

    private createGroups(ids: readonly string[]): IHierarchyItem[] {
        return [...this.groupByType(ids)].map(([type, typeIds]) => this.createGroup(type, typeIds));
    }

    private createGroup(type: MetadataNodeType, childIds: readonly string[], parent?: IHierarchyItem): IHierarchyItem {
        return { key: this.createKey(`type:${type}`, parent), type, kind: "configuration", parent, childIds, isRepeated: false };
    }

    private createItem(id: string, parent?: IHierarchyItem): IHierarchyItem {
        const node = this.nodesById.get(id);
        let isRepeated = false;
        let container: IMetadataGraphNode | undefined;
        for (let ancestor = parent; ancestor; ancestor = ancestor.parent) {
            container = container ?? ancestor.node;
            isRepeated = isRepeated || ancestor.node?.id === id;
        }
        return {
            key: this.createKey(id, parent),
            type: node?.type ?? "other",
            node,
            kind: (container && this.childrenById.get(container.id)?.get(id)) ?? "configuration",
            parent,
            childIds: isRepeated ? [] : [...this.childrenById.get(id)?.keys() ?? []],
            isRepeated
        };
    }

    private createKey(segment: string, parent?: IHierarchyItem): string {
        return `${parent?.key ?? this.mode}\n${segment}`;
    }
}
