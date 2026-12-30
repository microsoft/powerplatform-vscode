/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as path from "path";
import * as vscode from "vscode";
import { buildMetadataGraph } from "../../../../../common/metadata-graph/buildMetadataGraph";
import { IMetadataGraphLoadResult, MetadataGraphSource } from "../../../../../common/metadata-graph/MetadataGraphSource";
import { MetadataNodeType } from "../../../../../common/metadata-graph/metadataTypes";
import { getWebsiteName } from "../../../../../common/utilities/WorkspaceInfoFinderUtil";
import { Constants } from "../../Constants";
import { readSiteMetadata } from "./readSiteMetadata";

/** Saving several files, or switching branches, changes many files in a short time. */
const MIN_CHANGE_DELAY_IN_MS = 1000;
/** Large sites take a few seconds to read, so they're read less often while people keep saving files. */
const CHANGE_DELAY_PER_READ_TIME = 5;

/**
 * Supplies the metadata of a site that was downloaded to a local folder, and watches its files.
 */
class LocalMetadataGraphSource extends MetadataGraphSource {
    private filesByRecordId = new Map<string, string[]>();
    private recordIdsByFile = new Map<string, string[]>();
    private readTimeInMs = 0;
    private changeTimer: ReturnType<typeof setTimeout> | undefined;
    private readonly watcher: vscode.FileSystemWatcher;

    constructor(private readonly siteFolder: string) {
        super();
        this.watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(siteFolder), "**/*"));
        const handleChange = () => {
            clearTimeout(this.changeTimer);
            this.changeTimer = setTimeout(
                () => this.markOutdated(), Math.max(MIN_CHANGE_DELAY_IN_MS, this.readTimeInMs * CHANGE_DELAY_PER_READ_TIME));
        };
        this.watcher.onDidCreate(handleChange);
        this.watcher.onDidChange(handleChange);
        this.watcher.onDidDelete(handleChange);
    }

    protected async read(): Promise<IMetadataGraphLoadResult> {
        const startTime = Date.now();
        const { records, filesByRecordId, unreadableFiles, unreadableTypes, hasLargeWebFiles } = await readSiteMetadata(this.siteFolder);
        const siteName = getWebsiteName(this.siteFolder) || path.basename(this.siteFolder);
        const result = await buildMetadataGraph(records, {
            siteName,
            unavailableTypes: unreadableTypes,
            uncheckedTypes: new Set<MetadataNodeType>(hasLargeWebFiles ? ["webFile"] : [])
        });

        this.filesByRecordId = filesByRecordId;
        this.recordIdsByFile = new Map();
        filesByRecordId.forEach((files, recordId) => files.forEach(file => {
            const recordIds = this.recordIdsByFile.get(file);
            if (recordIds) {
                recordIds.push(recordId);
            } else {
                this.recordIdsByFile.set(file, [recordId]);
            }
        }));
        this.readTimeInMs = Date.now() - startTime;
        return {
            ...result,
            warning: unreadableFiles.length
                ? Constants.StringFunctions.METADATA_GRAPH_UNREADABLE_FILES(unreadableFiles)
                : undefined
        };
    }

    public getFiles(recordIds: readonly string[]): vscode.Uri[] {
        const files = new Set(recordIds.flatMap(recordId => this.filesByRecordId.get(recordId) ?? []));
        return [...files].map(file => vscode.Uri.file(file));
    }

    protected getRecordIds(file: vscode.Uri): readonly string[] {
        return file.scheme === "file" ? this.recordIdsByFile.get(file.fsPath) ?? [] : [];
    }

    public dispose(): void {
        clearTimeout(this.changeTimer);
        this.watcher.dispose();
        super.dispose();
    }
}

/**
 * Keeps the metadata of each site that's in use, so that the graph and the editor only read it once.
 */
export class LocalMetadataGraphSources implements vscode.Disposable {
    private readonly sources = new Map<string, LocalMetadataGraphSource>();
    private readonly changed = new vscode.EventEmitter<void>();
    /** Fires when the metadata of any site changes. */
    public readonly onDidChange = this.changed.event;

    /**
     * @param siteFolder Folder that contains `website.yml`.
     */
    public get(siteFolder: string): MetadataGraphSource {
        // On Windows, drive letters are uppercase in some paths, and VS Code makes them lowercase.
        const folder = vscode.Uri.file(siteFolder).fsPath;
        let source = this.sources.get(folder);
        if (!source) {
            source = new LocalMetadataGraphSource(folder);
            source.onDidChange(() => this.changed.fire());
            this.sources.set(folder, source);
        }
        return source;
    }

    public dispose(): void {
        this.sources.forEach(source => source.dispose());
        this.sources.clear();
        this.changed.dispose();
    }
}
