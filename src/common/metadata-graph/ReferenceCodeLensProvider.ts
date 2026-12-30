/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as vscode from "vscode";
import { IMetadataGraphLoadResult, MetadataGraphSource } from "./MetadataGraphSource";
import { isMainFile } from "./recordFiles";

const CONFIGURATION_SECTION = "powerPlatform.pages";
const SETTING = "enableReferenceCounts";

export interface IReferenceCodeLensOptions {
    /** Finds the metadata of the site that a file is in. Returns nothing when the metadata shouldn't be read yet. */
    getSource(file: vscode.Uri): MetadataGraphSource | undefined;
    /** Fires when the metadata of any site changes. */
    onDidChange: vscode.Event<void>;
    /** Command that shows the item of a file in the graph. Its argument is the location of the file. */
    command: string;
}

/**
 * Shows above an item's content how many other items refer to it.
 */
export class ReferenceCodeLensProvider implements vscode.CodeLensProvider, vscode.Disposable {
    private readonly changed = new vscode.EventEmitter<void>();
    public readonly onDidChangeCodeLenses = this.changed.event;
    private readonly disposables: vscode.Disposable[];

    constructor(private readonly options: IReferenceCodeLensOptions) {
        this.disposables = [
            this.changed,
            options.onDidChange(() => this.changed.fire()),
            vscode.workspace.onDidGrantWorkspaceTrust(() => this.changed.fire()),
            vscode.workspace.onDidChangeConfiguration(event => {
                if (event.affectsConfiguration(`${CONFIGURATION_SECTION}.${SETTING}`)) {
                    this.changed.fire();
                }
            })
        ];
    }

    public async provideCodeLenses({ uri }: vscode.TextDocument): Promise<vscode.CodeLens[]> {
        const isEnabled = vscode.workspace.getConfiguration(CONFIGURATION_SECTION).get<boolean>(SETTING, true);
        const source = isEnabled && vscode.workspace.isTrusted ? this.options.getSource(uri) : undefined;
        if (!source) {
            return [];
        }
        let result: IMetadataGraphLoadResult;
        try {
            result = await source.getCurrent();
        } catch {
            // The graph explains the problem. The editor works without this information.
            return [];
        }

        const node = source.findNode(uri);
        if (!node || !isMainFile(uri, source.getFiles(result.recordIdsByNodeId.get(node.id) ?? []), file => file.path)) {
            return [];
        }
        const count = new Set(result.graph.edges.filter(edge => edge.target === node.id).map(edge => edge.source)).size;
        if (!count && !node.unreferenced) {
            // Power Pages can use the item by itself.
            return [];
        }
        const title = count === 0
            ? vscode.l10n.t("No references found")
            : count === 1
                ? vscode.l10n.t("Referenced by 1 item")
                : vscode.l10n.t({
                    message: "Referenced by {0} items",
                    args: [count],
                    comment: ["{0} is a number that's larger than 1. Shown above the content of a site metadata item, such as a web template."]
                });
        return [new vscode.CodeLens(new vscode.Range(0, 0, 0, 0), {
            title: `$(type-hierarchy) ${title}`,
            tooltip: vscode.l10n.t("Show in the site metadata graph"),
            command: this.options.command,
            arguments: [uri]
        })];
    }

    public dispose(): void {
        this.disposables.forEach(disposable => disposable.dispose());
    }
}
