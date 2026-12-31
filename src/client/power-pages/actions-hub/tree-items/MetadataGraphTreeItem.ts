/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as vscode from "vscode";
import { Constants } from "../Constants";
import { ActionsHubTreeItem } from "./ActionsHubTreeItem";

/**
 * Tool that opens an interactive graph of the metadata in the current site.
 */
export class MetadataGraphTreeItem extends ActionsHubTreeItem {
    constructor() {
        super(
            Constants.Strings.METADATA_GRAPH,
            vscode.TreeItemCollapsibleState.None,
            Constants.Icons.METADATA_GRAPH,
            Constants.ContextValues.METADATA_GRAPH
        );

        this.tooltip = Constants.Strings.METADATA_GRAPH_TOOLTIP;
        this.command = {
            command: Constants.Commands.SHOW_METADATA_GRAPH,
            title: Constants.Strings.METADATA_GRAPH
        };
    }
}
