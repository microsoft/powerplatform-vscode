/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as vscode from "vscode";
import { buildMetadataGraph } from "../../../common/metadata-graph/buildMetadataGraph";
import { getMetadataGraphStrings } from "../../../common/metadata-graph/metadataGraphStrings";
import { MetadataGraphPanel } from "../../../common/metadata-graph/MetadataGraphPanel";
import { IMetadataGraphLoadResult, MetadataGraphSource } from "../../../common/metadata-graph/MetadataGraphSource";
import { METADATA_NODE_TYPES, MetadataNodeType } from "../../../common/metadata-graph/metadataTypes";
import { ReferenceCodeLensProvider } from "../../../common/metadata-graph/ReferenceCodeLensProvider";
import { checkWorkspaceTrust } from "../../../common/metadata-graph/workspaceTrust";
import { webExtensionTelemetryEventNames } from "../../../common/OneDSLoggerTelemetry/web/client/webExtensionTelemetryEvents";
import { PORTALS_URI_SCHEME } from "../common/constants";
import { fetchSiteMetadata } from "../services/metadataGraphService";
import WebExtensionContext from "../WebExtensionContext";
import { PowerPagesNavigationConstants } from "./constants/powerPagesNavigationConstants";

/** Types that have files in the virtual file system. */
const EDITABLE_TYPES: ReadonlySet<MetadataNodeType> = new Set<MetadataNodeType>([
    "webPage", "webTemplate", "contentSnippet", "webFile", "basicForm", "advancedFormStep", "list", "serverLogic"
]);

/** Web files refer to each other in style sheets and scripts, which aren't part of the metadata from Dataverse. */
const UNCHECKED_TYPES: ReadonlySet<MetadataNodeType> = new Set<MetadataNodeType>(["webFile"]);

class DataverseMetadataGraphSource extends MetadataGraphSource {
    protected async read(): Promise<IMetadataGraphLoadResult> {
        const { records, unavailableTypes } = await fetchSiteMetadata();
        const { typeNames } = getMetadataGraphStrings();
        const unavailableTypeNames = METADATA_NODE_TYPES
            .filter(type => unavailableTypes.has(type))
            .map(type => typeNames[type]);
        return {
            ...await buildMetadataGraph(records, {
                siteName: WebExtensionContext.websiteName,
                unavailableTypes,
                uncheckedTypes: UNCHECKED_TYPES,
                canOpen: type => EDITABLE_TYPES.has(type)
            }),
            warning: unavailableTypeNames.length
                ? vscode.l10n.t({
                    message: "Some site metadata couldn't be loaded, so the graph is incomplete. Affected types: {0}. Select Refresh to try again.",
                    args: [unavailableTypeNames.join(", ")],
                    comment: ["{0} is a list of site metadata types, such as Web page, Page template"]
                })
                : undefined
        };
    }

    public getFiles(recordIds: readonly string[]): vscode.Uri[] {
        return recordIds.flatMap(recordId =>
            [...WebExtensionContext.entityDataMap.getEntityMap.get(recordId)?.filePath ?? []].map(file => vscode.Uri.parse(file)));
    }

    protected getRecordIds(file: vscode.Uri): readonly string[] {
        const recordId = file.scheme === PORTALS_URI_SCHEME
            ? WebExtensionContext.fileDataMap.getFileMap.get(file.fsPath)?.entityId
            : undefined;
        return recordId ? [recordId.toLowerCase()] : [];
    }
}

const source = new DataverseMetadataGraphSource();

/**
 * Opens an interactive graph of the metadata in the current site.
 * @param file File whose item should be selected.
 */
async function openMetadataGraph(file?: vscode.Uri): Promise<void> {
    const { telemetry } = WebExtensionContext;
    telemetry.sendInfoTelemetry(webExtensionTelemetryEventNames.WEB_EXTENSION_METADATA_GRAPH_TRIGGERED, { hasFile: String(file !== undefined) });
    if (!await checkWorkspaceTrust()) {
        return;
    }
    await MetadataGraphPanel.show(WebExtensionContext.extensionUri, source, {
        loaded: properties => telemetry.sendInfoTelemetry(webExtensionTelemetryEventNames.WEB_EXTENSION_METADATA_GRAPH_LOADED, properties),
        failed: error => telemetry.sendErrorTelemetry(
            webExtensionTelemetryEventNames.WEB_EXTENSION_METADATA_GRAPH_FAILED, openMetadataGraph.name, error.message, error),
        fileOpened: properties => telemetry.sendInfoTelemetry(webExtensionTelemetryEventNames.WEB_EXTENSION_METADATA_GRAPH_FILE_OPENED, properties)
    }, file);
}

/**
 * Adds the metadata graph's commands, and the number of references above the content of each item. The numbers appear
 * after the graph is opened, because the metadata takes many requests to load.
 */
export function registerMetadataGraph(): vscode.Disposable[] {
    const { SHOW_METADATA_GRAPH, SHOW_FILE_IN_METADATA_GRAPH } = PowerPagesNavigationConstants.commands;
    const codeLensProvider = new ReferenceCodeLensProvider({
        getSource: () => source.result ? source : undefined,
        onDidChange: source.onDidChange,
        command: SHOW_FILE_IN_METADATA_GRAPH
    });
    return [
        codeLensProvider,
        vscode.languages.registerCodeLensProvider({ scheme: PORTALS_URI_SCHEME }, codeLensProvider),
        vscode.commands.registerCommand(SHOW_METADATA_GRAPH, () => openMetadataGraph()),
        vscode.commands.registerCommand(SHOW_FILE_IN_METADATA_GRAPH, (file: vscode.Uri) => openMetadataGraph(file))
    ];
}
