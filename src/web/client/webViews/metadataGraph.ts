/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as vscode from "vscode";
import { buildMetadataGraph } from "../../../common/metadata-graph/buildMetadataGraph";
import { getMetadataGraphStrings } from "../../../common/metadata-graph/metadataGraphStrings";
import { IMetadataGraphLoadResult, IMetadataGraphSource, MetadataGraphPanel } from "../../../common/metadata-graph/MetadataGraphPanel";
import { METADATA_NODE_TYPES, MetadataNodeType } from "../../../common/metadata-graph/metadataTypes";
import { checkWorkspaceTrust } from "../../../common/metadata-graph/workspaceTrust";
import { webExtensionTelemetryEventNames } from "../../../common/OneDSLoggerTelemetry/web/client/webExtensionTelemetryEvents";
import { fetchSiteMetadata } from "../services/metadataGraphService";
import WebExtensionContext from "../WebExtensionContext";

/** Types that have files in the virtual file system. */
const EDITABLE_TYPES: ReadonlySet<MetadataNodeType> = new Set<MetadataNodeType>([
    "webPage", "webTemplate", "contentSnippet", "webFile", "basicForm", "advancedFormStep", "list", "serverLogic"
]);

const dataverseMetadataGraphSource: IMetadataGraphSource = {
    load: async (): Promise<IMetadataGraphLoadResult> => {
        const { records, unavailableTypes } = await fetchSiteMetadata();
        const { typeNames } = getMetadataGraphStrings();
        const unavailableTypeNames = METADATA_NODE_TYPES
            .filter(type => unavailableTypes.has(type))
            .map(type => typeNames[type]);
        return {
            ...await buildMetadataGraph(records, {
                siteName: WebExtensionContext.websiteName,
                unavailableTypes,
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
    },
    getFiles: recordIds => recordIds.flatMap(recordId =>
        [...WebExtensionContext.entityDataMap.getEntityMap.get(recordId)?.filePath ?? []].map(file => vscode.Uri.parse(file)))
};

/**
 * Opens an interactive graph of the metadata in the current site.
 */
export async function showMetadataGraph(): Promise<void> {
    const { telemetry } = WebExtensionContext;
    telemetry.sendInfoTelemetry(webExtensionTelemetryEventNames.WEB_EXTENSION_METADATA_GRAPH_TRIGGERED);
    if (!await checkWorkspaceTrust()) {
        return;
    }
    await MetadataGraphPanel.show(WebExtensionContext.extensionUri, dataverseMetadataGraphSource, {
        loaded: properties => telemetry.sendInfoTelemetry(webExtensionTelemetryEventNames.WEB_EXTENSION_METADATA_GRAPH_LOADED, properties),
        failed: error => telemetry.sendErrorTelemetry(
            webExtensionTelemetryEventNames.WEB_EXTENSION_METADATA_GRAPH_FAILED, showMetadataGraph.name, error.message, error),
        fileOpened: properties => telemetry.sendInfoTelemetry(webExtensionTelemetryEventNames.WEB_EXTENSION_METADATA_GRAPH_FILE_OPENED, properties)
    });
}
