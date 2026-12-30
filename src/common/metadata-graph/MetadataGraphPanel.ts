/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as vscode from "vscode";
import { getNonce } from "../utilities/Utils";
import { findLocation } from "./contentLocation";
import { getMetadataGraphHtml } from "./metadataGraphHtml";
import { METADATA_GRAPH_ICON } from "./metadataGraphIcon";
import { IMetadataGraphNode, MetadataGraphHostMessage, MetadataGraphWebviewMessage } from "./metadataGraphModel";
import { MetadataGraphSource } from "./MetadataGraphSource";
import { getMetadataGraphStrings } from "./metadataGraphStrings";
import { findRecordOffset, orderFiles } from "./recordFiles";

export interface IMetadataGraphTelemetry {
    loaded(properties: Record<string, string>): void;
    failed(error: Error): void;
    fileOpened(properties: Record<string, string>): void;
}

const VIEW_TYPE = "powerPagesMetadataGraph";

async function openDocument(file: vscode.Uri): Promise<vscode.TextDocument | undefined> {
    try {
        return await vscode.workspace.openTextDocument(file);
    } catch {
        // Images and other binary files. When a file can't be read, opening it shows VS Code's own message.
        return undefined;
    }
}

function getRange(document: vscode.TextDocument | undefined, offset: number | undefined): vscode.Range | undefined {
    const position = offset === undefined ? undefined : document?.positionAt(offset);
    return position && new vscode.Range(position, position);
}

/** A file whose item should be selected in the graph. */
interface IRevealRequest {
    file: vscode.Uri;
    /** False when the file was only opened in the editor. */
    isRequested: boolean;
}

/**
 * Shows a site's metadata as an interactive graph. Only one panel is open at a time.
 */
export class MetadataGraphPanel {
    private static current: MetadataGraphPanel | undefined;

    private readonly disposables: vscode.Disposable[] = [];
    private sourceListener: vscode.Disposable | undefined;
    private lastMessage: MetadataGraphHostMessage = { type: "loading" };
    private loadCount = 0;
    private isLoading = false;
    /** False until the page in the panel can receive messages. VS Code recreates the page whenever the panel is shown. */
    private isReady = false;
    private pendingReveal: IRevealRequest | undefined;
    /** File that was opened to show a reference. */
    private referenceFile: string | undefined;

    private constructor(
        private readonly panel: vscode.WebviewPanel,
        extensionUri: vscode.Uri,
        private source: MetadataGraphSource,
        private readonly telemetry: IMetadataGraphTelemetry
    ) {
        this.disposables.push(
            panel.onDidDispose(() => this.dispose()),
            panel.onDidChangeViewState(() => {
                this.isReady = this.isReady && panel.visible;
            }),
            panel.webview.onDidReceiveMessage((message: MetadataGraphWebviewMessage) => this.handleMessage(message)),
            vscode.window.onDidChangeActiveTextEditor(editor => this.followEditor(editor))
        );
        this.setSource(source);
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
     * @param file File whose item should be selected. The graph then opens beside the file.
     */
    public static async show(
        extensionUri: vscode.Uri,
        source: MetadataGraphSource,
        telemetry: IMetadataGraphTelemetry,
        file?: vscode.Uri
    ): Promise<void> {
        const activeEditor = vscode.window.activeTextEditor;
        const isCurrent = MetadataGraphPanel.current?.source === source && source.result !== undefined;
        if (MetadataGraphPanel.current) {
            MetadataGraphPanel.current.setSource(source);
            MetadataGraphPanel.current.panel.reveal();
        } else {
            const panel = vscode.window.createWebviewPanel(
                VIEW_TYPE,
                vscode.l10n.t("Site metadata graph"),
                file ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active,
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
        // Items can only be selected after the new metadata is there, so loading has to start first.
        const load = file && isCurrent ? undefined : MetadataGraphPanel.current.load();
        if (file) {
            MetadataGraphPanel.current.reveal({ file, isRequested: true });
        } else {
            // VS Code doesn't have an active text editor anymore once the panel has focus.
            MetadataGraphPanel.current.followEditor(activeEditor);
        }
        await load;
    }

    private setSource(source: MetadataGraphSource): void {
        this.sourceListener?.dispose();
        this.source = source;
        this.sourceListener = source.onDidChange(() => this.update());
    }

    private async load(): Promise<void> {
        const loadId = ++this.loadCount;
        const startTime = Date.now();
        let isOutdated = false;
        this.isLoading = true;
        this.post({ type: "loading" });
        try {
            const result = await this.source.load();
            if (loadId !== this.loadCount) {
                return;
            }
            this.post({ type: "graph", graph: result.graph, warning: result.warning });
            this.telemetry.loaded({
                durationInMs: String(Date.now() - startTime),
                nodeCount: String(result.graph.nodes.length),
                edgeCount: String(result.graph.edges.length),
                missingCount: String(result.graph.nodes.filter(node => node.missing).length),
                unreferencedCount: String(result.graph.nodes.filter(node => node.unreferenced).length),
                isPartial: String(result.warning !== undefined)
            });
            isOutdated = this.source.isOutdated;
        } catch (error) {
            if (loadId !== this.loadCount) {
                return;
            }
            this.post({ type: "error", message: vscode.l10n.t("The site metadata couldn't be loaded.") });
            this.telemetry.failed(error instanceof Error ? error : new Error(String(error)));
        }
        this.isLoading = false;
        this.sendReveal();
        if (isOutdated) {
            // Files changed while they were read.
            this.update();
        }
    }

    /**
     * Shows metadata that changed, without interrupting people who are using the graph.
     */
    private update(): void {
        if (this.isLoading) {
            return;
        }
        if (this.source.isOutdated) {
            if (this.panel.visible) {
                // This method runs again when the metadata is ready. If it can't be read, the graph stays as it is.
                this.source.getCurrent().catch(() => undefined);
            }
        } else if (this.source.result) {
            const { graph, warning } = this.source.result;
            this.post({ type: "graph", graph, warning, isUpdate: true });
        }
    }

    /**
     * Sends a message, and keeps it so that it can be sent again when VS Code recreates a hidden webview.
     */
    private post(message: MetadataGraphHostMessage): void {
        this.lastMessage = message;
        void this.panel.webview.postMessage(message);
    }

    private followEditor(editor: vscode.TextEditor | undefined): void {
        const file = editor?.document.uri;
        if (!file || file.toString() === this.referenceFile) {
            // Going through an item's references would otherwise select a different item each time.
            return;
        }
        this.referenceFile = undefined;
        this.reveal({ file, isRequested: false });
    }

    /** Selects an item in the graph. Waits until the graph is there. */
    private reveal(request: IRevealRequest): void {
        if (request.isRequested || !this.pendingReveal?.isRequested) {
            this.pendingReveal = request;
            this.sendReveal();
        }
    }

    private sendReveal(): void {
        if (!this.pendingReveal || !this.isReady || this.isLoading) {
            return;
        }
        const { file, isRequested } = this.pendingReveal;
        this.pendingReveal = undefined;
        const nodeId = this.source.findNode(file)?.id;
        if (nodeId) {
            const message: MetadataGraphHostMessage = { type: "reveal", nodeId, isRequested };
            void this.panel.webview.postMessage(message);
        }
    }

    private async handleMessage(message: MetadataGraphWebviewMessage): Promise<void> {
        switch (message.type) {
            case "ready":
                this.isReady = true;
                this.post(this.lastMessage);
                this.sendReveal();
                if (this.source.isOutdated) {
                    this.update();
                }
                break;
            case "refresh":
                await this.load();
                break;
            case "openFile": {
                const node = this.findNode(message.nodeId);
                if (node) {
                    await this.openFile(node, message.shouldChoose);
                }
                break;
            }
            case "openReference":
                await this.openReference(message.source, message.target);
                break;
        }
    }

    private findNode(nodeId: string): IMetadataGraphNode | undefined {
        return this.source.result?.graph.nodes.find(node => node.id === nodeId);
    }

    /** Gets an item's files, with the main one first. */
    private getFiles(nodeId: string): vscode.Uri[] {
        return orderFiles(this.source.getFiles(this.source.result?.recordIdsByNodeId.get(nodeId) ?? []), uri => uri.path);
    }

    /**
     * Opens the file that refers to an item, at the line that does it. Opens the item's main file when that line isn't
     * there anymore, or when the file stores it in another form.
     */
    private async openReference(sourceId: string, targetId: string): Promise<void> {
        const { edges = [], mentions = [] } = this.source.result?.graph ?? {};
        const location = [...edges, ...mentions]
            .find(({ source, target, location }) => source === sourceId && target === targetId && location)?.location;
        const node = this.findNode(sourceId);
        if (!node || !location) {
            return;
        }
        for (const file of this.getFiles(sourceId)) {
            const document = await openDocument(file);
            const offset = document && findLocation(document.getText(), location)?.offset;
            if (offset !== undefined) {
                this.referenceFile = file.toString();
                await this.open(file, getRange(document, offset));
                this.telemetry.fileOpened({ type: node.type, isReference: "true" });
                return;
            }
        }
        this.referenceFile = this.getFiles(sourceId)[0]?.toString();
        await this.openFile(node, false);
    }

    private async open(file: vscode.Uri, selection: vscode.Range | undefined): Promise<void> {
        const column = this.panel.viewColumn ?? vscode.ViewColumn.One;
        await vscode.commands.executeCommand("vscode.open", file, {
            // ViewColumn.Beside is relative to the last file that had focus, so each click would add a column.
            viewColumn: column > vscode.ViewColumn.One ? column - 1 : column + 1,
            selection
        });
    }

    private async openFile(node: IMetadataGraphNode, shouldChoose: boolean): Promise<void> {
        const files = this.getFiles(node.id);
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
            const document = file.path.endsWith(".yml") ? await openDocument(file) : undefined;
            const recordIds = this.source.result?.recordIdsByNodeId.get(node.id) ?? [];
            await this.open(file, getRange(document, document && findRecordOffset(document.getText(), recordIds)));
            this.telemetry.fileOpened({ type: node.type });
        }
    }

    private dispose(): void {
        this.loadCount++;
        this.sourceListener?.dispose();
        this.disposables.forEach(disposable => disposable.dispose());
        MetadataGraphPanel.current = undefined;
    }
}
