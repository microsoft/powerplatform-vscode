/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as path from "path";
import * as vscode from "vscode";
import { glob } from "glob";
import { WEBSITE_YML } from "../../../../../common/constants";
import { buildMetadataGraph } from "../../../../../common/metadata-graph/buildMetadataGraph";
import { IMetadataGraphLoadResult, IMetadataGraphSource, MetadataGraphPanel } from "../../../../../common/metadata-graph/MetadataGraphPanel";
import { checkWorkspaceTrust } from "../../../../../common/metadata-graph/workspaceTrust";
import { findWebsiteYmlFolder, getWebsiteName } from "../../../../../common/utilities/WorkspaceInfoFinderUtil";
import { Constants } from "../../Constants";
import { traceError, traceInfo } from "../../TelemetryHelper";
import { readSiteMetadata } from "./readSiteMetadata";

/**
 * Supplies the metadata of a site that was downloaded to a local folder.
 */
class LocalMetadataGraphSource implements IMetadataGraphSource {
    private filesByRecordId = new Map<string, string[]>();

    constructor(private readonly siteFolder: string) { }

    public async load(): Promise<IMetadataGraphLoadResult> {
        const { records, filesByRecordId, unreadableFiles } = await readSiteMetadata(this.siteFolder);
        this.filesByRecordId = filesByRecordId;
        const siteName = getWebsiteName(this.siteFolder) || path.basename(this.siteFolder);
        return {
            ...await buildMetadataGraph(records, { siteName }),
            warning: unreadableFiles.length
                ? Constants.StringFunctions.METADATA_GRAPH_UNREADABLE_FILES(unreadableFiles)
                : undefined
        };
    }

    public getFiles(recordIds: readonly string[]): vscode.Uri[] {
        const files = new Set(recordIds.flatMap(recordId => this.filesByRecordId.get(recordId) ?? []));
        return [...files].map(file => vscode.Uri.file(file));
    }
}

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
 * @returns Command handler.
 */
export const showMetadataGraph = (extensionUri: vscode.Uri) => async (): Promise<void> => {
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

        await MetadataGraphPanel.show(extensionUri, new LocalMetadataGraphSource(siteFolder), {
            loaded: properties => traceInfo(Constants.EventNames.ACTIONS_HUB_METADATA_GRAPH_LOADED, properties),
            failed: error => traceError(Constants.EventNames.ACTIONS_HUB_METADATA_GRAPH_FAILED, error),
            fileOpened: properties => traceInfo(Constants.EventNames.ACTIONS_HUB_METADATA_GRAPH_FILE_OPENED, properties)
        });
    } catch (error) {
        traceError(Constants.EventNames.ACTIONS_HUB_METADATA_GRAPH_FAILED, error as Error, { methodName: showMetadataGraph.name });
        await vscode.window.showErrorMessage(Constants.Strings.METADATA_GRAPH_FAILED);
    }
};
