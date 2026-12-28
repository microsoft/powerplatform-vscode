/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { IGraphElements } from "./graphFilter";
import { IMetadataGraphEdge, IMetadataGraphNode, ReferenceKind } from "./metadataGraphModel";
import { MetadataNodeType } from "./metadataTypes";

/**
 * How items are arranged: `structure` puts pages below their parent page, and an item below the only item that uses it.
 * `usage` puts pages below their page template, and an item below the only item that it uses.
 */
export type HierarchyMode = "structure" | "usage";

/**
 * A position in the hierarchy. Every item has exactly one.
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
}

/** Lookup columns that point from an item to the item that contains it. */
const CONTAINER_COLUMNS: Partial<Record<MetadataNodeType, readonly string[]>> = {
    webPage: ["parentpageid", "websiteid"],
    webFile: ["parentpageid"],
    advancedFormStep: ["webform"],
    tablePermission: ["parententitypermission"]
};

/** Lookup columns that decide what an item is below when items are arranged by usage, even if it uses more items. */
const MAIN_USAGE_COLUMNS: Partial<Record<MetadataNodeType, readonly string[]>> = {
    webPage: ["pagetemplateid"],
    siteMarker: ["pageid"],
    advancedFormStep: ["webform"],
    tablePermission: ["parententitypermission"]
};

/** People look for page templates by type, so they aren't below the web template that they use. */
const ALWAYS_GROUPED_TYPE: MetadataNodeType = "pageTemplate";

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
 * Arranges a graph as a tree in which every item appears once. The website is at the top. References that the
 * tree doesn't show are links between positions.
 */
export class GraphHierarchy {
    /** References between items that aren't directly above or below each other. */
    public readonly links: readonly IMetadataGraphEdge[];

    private readonly nodesById: ReadonlyMap<string, IMetadataGraphNode>;
    private readonly website: IMetadataGraphNode | undefined;
    private readonly parentIds: ReadonlyMap<string, string>;
    private readonly childIds = new Map<string, string[]>();
    /** Reference kinds of the connections in the tree, by parent and child. */
    private readonly kinds = new Map<string, ReferenceKind>();
    /** Items that are in a group with their type because no single item is above them. */
    private readonly groupedIds: readonly string[];
    private readonly childrenByKey = new Map<string, IHierarchyItem[]>();
    private readonly itemsById = new Map<string, IHierarchyItem>();

    /**
     * @param graph Items and references to show.
     * @param mode How to arrange items.
     * @param fullGraph All items and references. Positions are based on them, so that filters don't move items around.
     */
    constructor(private readonly graph: IGraphElements, private readonly mode: HierarchyMode, fullGraph = graph) {
        this.nodesById = new Map(graph.nodes.map(node => [node.id, node]));
        this.website = graph.nodes.find(node => node.type === "website");
        for (const { source, target, kind } of graph.edges) {
            for (const key of [createPairKey(source, target), createPairKey(target, source)]) {
                if (this.kinds.get(key) !== "configuration") {
                    this.kinds.set(key, kind);
                }
            }
        }
        this.parentIds = this.findParents(fullGraph);
        const websiteId = this.website?.id;
        graph.nodes.forEach(({ id }) => {
            const parentId = this.parentIds.get(id);
            if (parentId) {
                this.childIds.set(parentId, [...this.childIds.get(parentId) ?? [], id]);
            }
        });
        this.groupedIds = graph.nodes.map(node => node.id).filter(id => id !== websiteId && !this.parentIds.has(id));
        this.links = graph.edges.filter(({ source, target }) =>
            this.parentIds.get(source) !== target && this.parentIds.get(target) !== source);
    }

    /**
     * Gets the positions at the top of the hierarchy: the website, or groups of items when it's hidden or missing.
     */
    public getRoots(): IHierarchyItem[] {
        return this.website ? [this.createItem(this.website.id)] : this.createGroups(this.groupByType(this.groupedIds));
    }

    /**
     * Gets the positions directly below a position.
     */
    public getChildren(item: IHierarchyItem): IHierarchyItem[] {
        let children = this.childrenByKey.get(item.key);
        if (!children) {
            children = this.createChildren(item);
            this.childrenByKey.set(item.key, children);
        }
        return children;
    }

    /**
     * Finds the position of an item.
     */
    public findItem(nodeId: string): IHierarchyItem | undefined {
        const knownItem = this.itemsById.get(nodeId);
        if (knownItem || !this.nodesById.has(nodeId)) {
            return knownItem;
        }
        const parentId = this.parentIds.get(nodeId) ?? this.website?.id;
        const parent = parentId !== undefined && parentId !== nodeId ? this.findItem(parentId) : undefined;
        const siblings = parent ? this.getChildren(parent) : this.getRoots();
        siblings.filter(sibling => !sibling.node && sibling.childIds.includes(nodeId)).forEach(group => this.getChildren(group));
        return this.itemsById.get(nodeId);
    }

    /**
     * Gets the positions to expand at first: the top-level pages, or the pages that use each page template.
     */
    public getInitiallyExpandedKeys(): string[] {
        const shouldExpand = this.mode === "usage"
            ? ({ type }: IHierarchyItem) => type === "website" || type === "pageTemplate"
            : ({ type, parent, node }: IHierarchyItem) => type === "website" || (type === "webPage" && !!node && !parent?.parent);
        return this.expand(shouldExpand, MAX_INITIAL_ITEMS).keys;
    }

    /**
     * Gets the positions to expand so that every item is visible, level by level. Very large sites have too many
     * items to draw.
     */
    public getAllExpandableKeys(): IExpansion {
        return this.expand(() => true, MAX_EXPANDED_ITEMS);
    }

    private expand(shouldExpand: (item: IHierarchyItem) => boolean, maxItemCount: number): IExpansion {
        const keys: string[] = [];
        let itemCount = 0;
        const queue = this.getRoots();
        // The queue grows while it's read.
        for (const item of queue) {
            if (!item.childIds.length || !shouldExpand(item)) {
                continue;
            }
            const children = this.getChildren(item).slice(0, HIERARCHY_PAGE_SIZE);
            itemCount += children.length;
            if (itemCount > maxItemCount) {
                return { keys, isComplete: false };
            }
            keys.push(item.key);
            queue.push(...children);
        }
        return { keys, isComplete: true };
    }

    /**
     * Chooses the item that each item is below. Items without one are in a group with their type.
     */
    private findParents(fullGraph: IGraphElements): Map<string, string> {
        const typesById = new Map(fullGraph.nodes.map(node => [node.id, node.type]));
        /** Items that each item can be below because of a column that decides it. */
        const mainParentIds = new Map<string, string>();
        /** Every other item that each item can be below. An item is only below one of them if there's no other. */
        const otherParentIds = new Map<string, Set<string>>();
        const mainColumns = this.mode === "structure" ? CONTAINER_COLUMNS : MAIN_USAGE_COLUMNS;

        for (const { source, target, kind, via } of fullGraph.edges) {
            const sourceType = typesById.get(source);
            const isAnyColumnIn = (columns: typeof CONTAINER_COLUMNS) =>
                sourceType !== undefined && via.some(column => columns[sourceType]?.includes(column));
            if (isAnyColumnIn(mainColumns)) {
                mainParentIds.set(source, target);
            } else if (this.mode === "usage" && !isAnyColumnIn(CONTAINER_COLUMNS)) {
                addToSet(otherParentIds, source, target);
            } else if (this.mode === "structure" && !(kind === "content" && typesById.get(target) === "webPage")) {
                // A link to a page doesn't make the page part of the item.
                addToSet(otherParentIds, target, source);
            }
        }

        const parentIds = new Map<string, string>();
        for (const { id, type } of fullGraph.nodes) {
            const others = [...otherParentIds.get(id) ?? []];
            const canBeBelowOther = others.length === 1 && !(this.mode === "usage" && type === ALWAYS_GROUPED_TYPE);
            const parentId = mainParentIds.get(id) ?? (canBeBelowOther ? others[0] : undefined);
            if (parentId && type !== "website") {
                parentIds.set(id, parentId);
            }
        }
        this.breakLoops(parentIds);

        // Filters can hide the item that's above another one, or the reference that connects them.
        parentIds.forEach((parentId, id) => {
            if (!this.nodesById.has(parentId) || !this.kinds.has(createPairKey(parentId, id))) {
                parentIds.delete(id);
            }
        });
        return parentIds;
    }

    /**
     * Moves one item of each loop to the group with its type, such as one of two templates that include each other.
     */
    private breakLoops(parentIds: Map<string, string>): void {
        const finishedIds = new Set<string>();
        for (const startId of [...parentIds.keys()]) {
            const pathIds = new Set<string>();
            for (let id: string | undefined = startId; id !== undefined && !finishedIds.has(id); id = parentIds.get(id)) {
                if (pathIds.has(id)) {
                    parentIds.delete(id);
                    break;
                }
                pathIds.add(id);
            }
            pathIds.forEach(id => finishedIds.add(id));
        }
    }

    private createChildren(item: IHierarchyItem): IHierarchyItem[] {
        if (!item.node) {
            return item.childIds.map(id => this.createItem(id, item));
        }
        const idsByType = this.groupByType(this.childIds.get(item.node.id) ?? []);
        const groups = item.parent ? new Map<MetadataNodeType, string[]>() : this.groupByType(this.groupedIds);
        const children: IHierarchyItem[] = [];
        idsByType.forEach((ids, type) => {
            if (idsByType.size + groups.size > 1 && ids.length > MAX_UNGROUPED_ITEMS) {
                groups.set(type, [...ids, ...groups.get(type) ?? []]);
            } else {
                children.push(...ids.map(id => this.createItem(id, item)));
            }
        });
        return [...children, ...this.createGroups(groups, item)];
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

    private createGroups(idsByType: ReadonlyMap<MetadataNodeType, string[]>, parent?: IHierarchyItem): IHierarchyItem[] {
        return [...idsByType].map(([type, childIds]) =>
            ({ key: this.createKey(`type:${type}`, parent), type, kind: "configuration", parent, childIds }));
    }

    private createItem(id: string, parent?: IHierarchyItem): IHierarchyItem {
        const node = this.nodesById.get(id);
        const item: IHierarchyItem = {
            key: this.createKey(id, parent),
            type: node?.type ?? "other",
            node,
            kind: this.kinds.get(createPairKey(this.parentIds.get(id) ?? "", id)) ?? "configuration",
            parent,
            childIds: [...this.childIds.get(id) ?? [], ...(parent ? [] : this.groupedIds)]
        };
        this.itemsById.set(id, item);
        return item;
    }

    private createKey(segment: string, parent?: IHierarchyItem): string {
        return `${parent?.key ?? this.mode}\n${segment}`;
    }
}

function createPairKey(firstId: string, secondId: string): string {
    return `${firstId}\n${secondId}`;
}

function addToSet(sets: Map<string, Set<string>>, key: string, value: string): void {
    const set = sets.get(key);
    if (set) {
        set.add(value);
    } else {
        sets.set(key, new Set([value]));
    }
}
