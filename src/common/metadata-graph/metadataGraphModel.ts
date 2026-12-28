/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { MetadataNodeType } from "./metadataTypes";

/**
 * Where a reference comes from: a lookup column, or Liquid, HTML, or JavaScript content.
 */
export type ReferenceKind = "configuration" | "content";

export interface IMetadataGraphNode {
    id: string;
    type: MetadataNodeType;
    name: string;
    /** Address of a page or web file, from the root of the site. Undefined when it isn't known. */
    url?: string;
    /** True when content refers to this item but the site metadata doesn't contain it. */
    missing: boolean;
    /** True when the item has files that can be opened in the editor. */
    canOpen: boolean;
}

export interface IMetadataGraphEdge {
    /** Node that holds the reference. */
    source: string;
    /** Node that is referred to. */
    target: string;
    kind: ReferenceKind;
    /** Columns, Liquid tags, or attributes that make the reference. */
    via: string[];
}

export interface IMetadataGraph {
    siteName: string;
    nodes: IMetadataGraphNode[];
    edges: IMetadataGraphEdge[];
}

/** Messages sent from the extension host to the graph webview. */
export type MetadataGraphHostMessage =
    | { type: "loading" }
    | { type: "graph"; graph: IMetadataGraph; warning?: string }
    | { type: "error"; message: string };

/** Messages sent from the graph webview to the extension host. */
export type MetadataGraphWebviewMessage =
    | { type: "ready" }
    | { type: "refresh" }
    | {
        type: "openFile";
        nodeId: string;
        /** True to ask which file to open when the item has several. Otherwise, its main file opens. */
        shouldChoose: boolean;
    };
