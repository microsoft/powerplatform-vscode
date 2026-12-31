/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as vscode from "vscode";
import { IMetadataGraphResult } from "./buildMetadataGraph";
import { IMetadataGraphNode } from "./metadataGraphModel";

export interface IMetadataGraphLoadResult extends IMetadataGraphResult {
    /** Localized message to show when some metadata couldn't be loaded. */
    warning?: string;
}

/**
 * Supplies the metadata of one site, and keeps it so that the graph and the editor can share it. Desktop reads it from
 * disk, and web reads it from Dataverse.
 */
export abstract class MetadataGraphSource {
    private readonly changed = new vscode.EventEmitter<void>();
    /** Fires when the metadata is out of date, and again after it's read. */
    public readonly onDidChange = this.changed.event;
    private latest: IMetadataGraphLoadResult | undefined;
    private nodeIdByRecordId = new Map<string, string>();
    private pendingLoad: Promise<IMetadataGraphLoadResult> | undefined;
    private changeCount = 0;
    private readChangeCount = 0;

    /** Gets the files that can be opened for a set of records. */
    public abstract getFiles(recordIds: readonly string[]): vscode.Uri[];
    /** Gets the records that are in a file. */
    protected abstract getRecordIds(file: vscode.Uri): readonly string[];
    protected abstract read(): Promise<IMetadataGraphLoadResult>;

    /** The metadata that was read last. */
    public get result(): IMetadataGraphLoadResult | undefined {
        return this.latest;
    }

    /** Checks whether the metadata changed since it was read. */
    public get isOutdated(): boolean {
        return this.changeCount !== this.readChangeCount;
    }

    /** Reads the metadata again. */
    public load(): Promise<IMetadataGraphLoadResult> {
        const { changeCount } = this;
        const load = this.read().then(result => {
            if (this.pendingLoad === load) {
                this.pendingLoad = undefined;
                this.latest = result;
                this.readChangeCount = changeCount;
                this.nodeIdByRecordId = new Map([...result.recordIdsByNodeId].flatMap(([nodeId, recordIds]) =>
                    recordIds.map((recordId): [string, string] => [recordId, nodeId])));
                this.changed.fire();
            }
            return result;
        }, error => {
            if (this.pendingLoad === load) {
                this.pendingLoad = undefined;
            }
            throw error;
        });
        this.pendingLoad = load;
        return load;
    }

    /** Gets the current metadata. Only reads it if it isn't known or if it changed. */
    public async getCurrent(): Promise<IMetadataGraphLoadResult> {
        return this.pendingLoad ?? (this.latest && !this.isOutdated ? this.latest : this.load());
    }

    /** Finds the item that a file belongs to. Some files list many items, so they don't belong to one. */
    public findNode(file: vscode.Uri): IMetadataGraphNode | undefined {
        const nodeIds = new Set(this.getRecordIds(file).map(recordId => this.nodeIdByRecordId.get(recordId)));
        const [nodeId] = nodeIds;
        return nodeIds.size === 1 ? this.latest?.graph.nodes.find(node => node.id === nodeId) : undefined;
    }

    protected markOutdated(): void {
        this.changeCount++;
        this.changed.fire();
    }

    public dispose(): void {
        this.changed.dispose();
    }
}
