/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as vscode from "vscode";
import { getNonce } from "../utilities/Utils";
import { IMetadataGraphResult } from "./buildMetadataGraph";
import { getMetadataGraphHtml } from "./metadataGraphHtml";
import { METADATA_GRAPH_ICON } from "./metadataGraphIcon";
import { IMetadataGraphNode, MetadataGraphHostMessage, MetadataGraphWebviewMessage } from "./metadataGraphModel";
import { getMetadataGraphStrings } from "./metadataGraphStrings";
import { findRecordOffset, orderFiles } from "./recordFiles";

export interface IMetadataGraphLoadResult extends IMetadataGraphResult {
    /** Localized message to show when some metadata couldn't be loaded. */
    warning?: string;
}

/**
 * Supplies the metadata of one site. Desktop reads it from disk, and web reads it from Dataverse.
 */
export interface IMetadataGraphSource {
    load(): Promise<IMetadataGraphLoadResult>;
    /**
     * Gets the files that can be opened for a set of records.
     */
    getFiles(recordIds: readonly string[]): vscode.Uri[];
}

export interface IMetadataGraphTelemetry {
    loaded(properties: Record<string, string>): void;
    failed(error: Error): void;
    fileOpened(properties: Record<string, string>): void;
}

const VIEW_TYPE = "powerPagesMetadataGraph";

/**
 * Gets the start of a record in a file that lists several records.
 * @returns The position, or undefined when the file should open at the top.
 */
async function findRecord(file: vscode.Uri, recordIds: readonly string[]): Promise<vscode.Range | undefined> {
    if (!file.path.endsWith(".yml")) {
        return undefined;
    }
    try {
        const document = await vscode.workspace.openTextDocument(file);
        const offset = findRecordOffset(document.getText(), recordIds);
        const position = offset === undefined ? undefined : document.positionAt(offset);
        return position && new vscode.Range(position, position);
    } catch {
        // Opening the file shows VS Code's own message when the file can't be read.
        return undefined;
    }
}

/**
 * Shows a site's metadata as an interactive graph. Only one panel is open at a time.
 */
export class MetadataGraphPanel {
    private static current: MetadataGraphPanel | undefined;

    private readonly disposables: vscode.Disposable[] = [];
    private result: IMetadataGraphLoadResult | undefined;
    private lastMessage: MetadataGraphHostMessage = { type: "loading" };
    private loadCount = 0;

    private constructor(
        private readonly panel: vscode.WebviewPanel,
        extensionUri: vscode.Uri,
        private source: IMetadataGraphSource,
        private readonly telemetry: IMetadataGraphTelemetry
    ) {
        this.disposables.push(
            panel.onDidDispose(() => this.dispose()),
            panel.webview.onDidReceiveMessage((message: MetadataGraphWebviewMessage) => this.handleMessage(message))
        );
        // VS Code 1.107 and earlier don't support theme icons here, and show the tab without an icon.
        panel.iconPath = METADATA_GRAPH_ICON;
        panel.webview.html = getMetadataGraphHtml({
            language: vscode.env.language,
            cspSource: panel.webview.cspSource,
            nonce: getNonce(),
            scriptUri: panel.webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "dist", "webview", "metadataGraph.js")).toString(),
            styleUri: panel.webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "metadataGraph.css")).toString(),
            strings: getMetadataGraphStrings()
        });
    }

    /**
     * Opens the graph, or shows new metadata in the panel that's already open.
     * @param extensionUri Location of the extension.
     * @param source Metadata to show.
     * @param telemetry Host-specific telemetry.
     */
    public static async show(
        extensionUri: vscode.Uri,
        source: IMetadataGraphSource,
        telemetry: IMetadataGraphTelemetry
    ): Promise<void> {
        if (MetadataGraphPanel.current) {
            MetadataGraphPanel.current.source = source;
            MetadataGraphPanel.current.panel.reveal();
        } else {
            const panel = vscode.window.createWebviewPanel(
                VIEW_TYPE,
                vscode.l10n.t("Site metadata graph"),
                vscode.ViewColumn.Active,
                {
                    enableScripts: true,
                    localResourceRoots: [
                        vscode.Uri.joinPath(extensionUri, "dist", "webview"),
                        vscode.Uri.joinPath(extensionUri, "media")
                    ]
                }
            );
            MetadataGraphPanel.current = new MetadataGraphPanel(panel, extensionUri, source, telemetry);
        }
        await MetadataGraphPanel.current.load();
    }

    private async load(): Promise<void> {
        const loadId = ++this.loadCount;
        const startTime = Date.now();
        this.post({ type: "loading" });
        try {
            const result = await this.source.load();
            if (loadId !== this.loadCount) {
                return;
            }
            this.result = result;
            this.post({ type: "graph", graph: result.graph, warning: result.warning });
            this.telemetry.loaded({
                durationInMs: String(Date.now() - startTime),
                nodeCount: String(result.graph.nodes.length),
                edgeCount: String(result.graph.edges.length),
                missingCount: String(result.graph.nodes.filter(node => node.missing).length),
                isPartial: String(result.warning !== undefined)
            });
        } catch (error) {
            if (loadId !== this.loadCount) {
                return;
            }
            this.post({ type: "error", message: vscode.l10n.t("The site metadata couldn't be loaded.") });
            this.telemetry.failed(error instanceof Error ? error : new Error(String(error)));
        }
    }

    /**
     * Sends a message, and keeps it so that it can be sent again when VS Code recreates a hidden webview.
     */
    private post(message: MetadataGraphHostMessage): void {
        this.lastMessage = message;
        void this.panel.webview.postMessage(message);
    }

    private async handleMessage(message: MetadataGraphWebviewMessage): Promise<void> {
        switch (message.type) {
            case "ready":
                this.post(this.lastMessage);
                break;
            case "refresh":
                await this.load();
                break;
            case "openFile": {
                const node = this.result?.graph.nodes.find(candidate => candidate.id === message.nodeId);
                if (node) {
                    await this.openFile(node, message.shouldChoose);
                }
                break;
            }
        }
    }

    private async openFile(node: IMetadataGraphNode, shouldChoose: boolean): Promise<void> {
        const recordIds = this.result?.recordIdsByNodeId.get(node.id) ?? [];
        const files = orderFiles(this.source.getFiles(recordIds), uri => uri.path);
        if (!files.length) {
            void vscode.window.showInformationMessage(vscode.l10n.t({
                message: "No file is available for {0}. If the site is still loading, wait a moment, and then try again.",
                args: [node.name],
                comment: ["{0} is the name of a site metadata item, such as a web page"]
            }));
            return;
        }

        const file = files.length === 1 || !shouldChoose ? files[0] : (await vscode.window.showQuickPick(
            files.map(uri => ({
                label: uri.path.slice(uri.path.lastIndexOf("/") + 1),
                description: vscode.workspace.asRelativePath(vscode.Uri.joinPath(uri, "..")),
                uri
            })),
            {
                title: node.name,
                placeHolder: vscode.l10n.t("Select a file to open")
            }
        ))?.uri;

        if (file) {
            await vscode.commands.executeCommand("vscode.open", file, {
                // ViewColumn.Beside is relative to the last file that had focus, so each click would add a column.
                viewColumn: (this.panel.viewColumn ?? vscode.ViewColumn.One) + 1,
                selection: await findRecord(file, recordIds)
            });
            this.telemetry.fileOpened({ type: node.type });
        }
    }

    private dispose(): void {
        this.loadCount++;
        this.disposables.forEach(disposable => disposable.dispose());
        MetadataGraphPanel.current = undefined;
    }
}
