/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { MetadataNodeType } from "./metadataTypes";

/**
 * Where a reference comes from: a lookup column, or Liquid, HTML, or JavaScript content.
 */
export type ReferenceKind = "configuration" | "content";

/** Where an item's content refers to another item. */
export interface IReferenceLocation {
    /** Code that makes the reference: its line, or part of the line when it's long. */
    text: string;
    /** Line number in the content, starting at 0. It's out of date after the content is edited. */
    line: number;
}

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
    /** True when nothing refers to this item, and Power Pages isn't known to use it by itself. */
    unreferenced?: boolean;
}

export interface IMetadataGraphEdge {
    /** Node that holds the reference. */
    source: string;
    /** Node that is referred to. */
    target: string;
    kind: ReferenceKind;
    /** Columns, Liquid tags, or attributes that make the reference. */
    via: string[];
    /** The first place that makes the reference. Undefined when the reference is a lookup column. */
    location?: IReferenceLocation;
}

/** An unreferenced item's name in the content of another item. It might be a reference that can't be recognized. */
export interface IMetadataGraphMention {
    /** Node whose content has the name. */
    source: string;
    /** Node that has the name. */
    target: string;
    location: IReferenceLocation;
}

export interface IMetadataGraph {
    siteName: string;
    nodes: IMetadataGraphNode[];
    edges: IMetadataGraphEdge[];
    mentions: IMetadataGraphMention[];
    /** Types whose unreferenced items are marked. Empty when the site is incomplete, because references might be missing too. */
    checkedTypes: MetadataNodeType[];
}

/** Messages sent from the extension host to the graph webview. */
export type MetadataGraphHostMessage =
    | { type: "loading" }
    | {
        type: "graph";
        graph: IMetadataGraph;
        warning?: string;
        /** True when the graph changed because files did, and not because someone asked for it. */
        isUpdate?: boolean;
    }
    | {
        type: "reveal";
        nodeId: string;
        /** False when the item belongs to the file that's open in the editor. People can turn that off. */
        isRequested: boolean;
    }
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
    }
    | {
        /** Opens the file that has a reference or a mention, at its line. */
        type: "openReference";
        source: string;
        target: string;
    };
