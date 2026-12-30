/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as path from "path";
import * as vscode from "vscode";
import { glob } from "glob";
import { WEBSITE_YML } from "../../../../../common/constants";
import { IMetadataGraphTelemetry, MetadataGraphPanel } from "../../../../../common/metadata-graph/MetadataGraphPanel";
import { ReferenceCodeLensProvider } from "../../../../../common/metadata-graph/ReferenceCodeLensProvider";
import { checkWorkspaceTrust } from "../../../../../common/metadata-graph/workspaceTrust";
import { findWebsiteYmlFolder, getWebsiteName } from "../../../../../common/utilities/WorkspaceInfoFinderUtil";
import { Constants } from "../../Constants";
import { traceError, traceInfo } from "../../TelemetryHelper";
import { LocalMetadataGraphSources } from "./LocalMetadataGraphSource";

const TELEMETRY: IMetadataGraphTelemetry = {
    loaded: properties => traceInfo(Constants.EventNames.ACTIONS_HUB_METADATA_GRAPH_LOADED, properties),
    failed: error => traceError(Constants.EventNames.ACTIONS_HUB_METADATA_GRAPH_FAILED, error),
    fileOpened: properties => traceInfo(Constants.EventNames.ACTIONS_HUB_METADATA_GRAPH_FILE_OPENED, properties)
};

/** Files that can have the main content of an item. */
const CONTENT_FILE_PATTERN = "**/*.{html,css,js,liquid,txt,json,yml}";

/**
 * Finds the sites in the open folders. Also finds the site when a folder inside it is open.
 */
async function findSiteFolders(): Promise<string[]> {
    const workspaceFolders = (vscode.workspace.workspaceFolders ?? []).map(folder => folder.uri.fsPath);
    const siteFolders = await Promise.all(workspaceFolders.map(async workspaceFolder => {
        const websiteFiles = await glob(`**/${WEBSITE_YML}`, {
            cwd: workspaceFolder,
            dot: true,
            absolute: true,
            ignore: ["**/node_modules/**", "**/.git/**"]
        });
        const parentSiteFolder = websiteFiles.length ? null : findWebsiteYmlFolder(workspaceFolder);
        return parentSiteFolder ? [parentSiteFolder] : websiteFiles.map(file => path.dirname(file));
    }));
    return [...new Set(siteFolders.flat())].sort((first, second) => first.localeCompare(second));
}

/**
 * Chooses the site to show: the only site, the site of the active file, or the one the user picks.
 */
async function selectSiteFolder(siteFolders: readonly string[]): Promise<string | undefined> {
    if (siteFolders.length === 1) {
        return siteFolders[0];
    }

    const activeFile = vscode.window.activeTextEditor?.document.uri.fsPath;
    const activeSiteFolder = activeFile && findWebsiteYmlFolder(path.dirname(activeFile));
    if (activeSiteFolder && siteFolders.includes(activeSiteFolder)) {
        return activeSiteFolder;
    }

    const selection = await vscode.window.showQuickPick(
        siteFolders.map(siteFolder => ({
            label: getWebsiteName(siteFolder) || path.basename(siteFolder),
            description: vscode.workspace.asRelativePath(siteFolder),
            siteFolder
        })),
        { placeHolder: Constants.Strings.METADATA_GRAPH_SELECT_SITE }
    );
    return selection?.siteFolder;
}

/**
 * Creates the command that opens the metadata graph for a site in the workspace.
 * @param extensionUri Location of the extension.
 * @param sources Metadata of the sites in the workspace.
 * @returns Command handler.
 */
export const showMetadataGraph = (extensionUri: vscode.Uri, sources: LocalMetadataGraphSources) => async (): Promise<void> => {
    traceInfo(Constants.EventNames.ACTIONS_HUB_METADATA_GRAPH_CALLED, { methodName: showMetadataGraph.name });

    try {
        if (!await checkWorkspaceTrust()) {
            return;
        }

        const siteFolders = await findSiteFolders();
        if (!siteFolders.length) {
            const selection = await vscode.window.showInformationMessage(
                Constants.Strings.METADATA_GRAPH_NO_SITE, Constants.Strings.METADATA_GRAPH_OPEN_FOLDER);
            if (selection === Constants.Strings.METADATA_GRAPH_OPEN_FOLDER) {
                await vscode.commands.executeCommand("vscode.openFolder");
            }
            return;
        }

        const siteFolder = await selectSiteFolder(siteFolders);
        if (!siteFolder) {
            return;
        }

        await MetadataGraphPanel.show(extensionUri, sources.get(siteFolder), TELEMETRY);
    } catch (error) {
        traceError(Constants.EventNames.ACTIONS_HUB_METADATA_GRAPH_FAILED, error as Error, { methodName: showMetadataGraph.name });
        await vscode.window.showErrorMessage(Constants.Strings.METADATA_GRAPH_FAILED);
    }
};

/** Finds the site that a file in the workspace belongs to. */
function findSiteFolder(file: vscode.Uri): string | undefined {
    const isInWorkspace = file.scheme === "file" && vscode.workspace.getWorkspaceFolder(file) !== undefined;
    return isInWorkspace ? findWebsiteYmlFolder(path.dirname(file.fsPath)) ?? undefined : undefined;
}

/**
 * Creates the command that shows the item of a file in the metadata graph.
 * @param extensionUri Location of the extension.
 * @param sources Metadata of the sites in the workspace.
 * @returns Command handler.
 */
export const showFileInMetadataGraph = (extensionUri: vscode.Uri, sources: LocalMetadataGraphSources) => async (file: vscode.Uri): Promise<void> => {
    traceInfo(Constants.EventNames.ACTIONS_HUB_METADATA_GRAPH_CALLED, { methodName: showFileInMetadataGraph.name });
    const siteFolder = findSiteFolder(file);
    if (siteFolder && await checkWorkspaceTrust()) {
        await MetadataGraphPanel.show(extensionUri, sources.get(siteFolder), TELEMETRY, file);
    }
};

/**
 * Adds the metadata graph's commands, and the number of references above the content of each item.
 * @param extensionUri Location of the extension.
 */
export function registerMetadataGraph(extensionUri: vscode.Uri): vscode.Disposable[] {
    const sources = new LocalMetadataGraphSources();
    const codeLensProvider = new ReferenceCodeLensProvider({
        getSource: file => {
            const siteFolder = findSiteFolder(file);
            return siteFolder ? sources.get(siteFolder) : undefined;
        },
        onDidChange: sources.onDidChange,
        command: Constants.Commands.SHOW_FILE_IN_METADATA_GRAPH
    });
    return [
        sources,
        codeLensProvider,
        vscode.languages.registerCodeLensProvider({ scheme: "file", pattern: CONTENT_FILE_PATTERN }, codeLensProvider),
        vscode.commands.registerCommand(Constants.Commands.SHOW_METADATA_GRAPH, showMetadataGraph(extensionUri, sources)),
        vscode.commands.registerCommand(Constants.Commands.SHOW_FILE_IN_METADATA_GRAPH, showFileInMetadataGraph(extensionUri, sources))
    ];
}
