/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as vscode from "vscode";
import { MetadataNodeType } from "./metadataTypes";

/**
 * Gets the localized text for the metadata graph. The webview receives these strings when it loads
 * because it can't use the VS Code localization API.
 * @returns Localized strings. Placeholders such as {0} are filled in by the webview.
 */
export function getMetadataGraphStrings() {
    const typeNames: Record<MetadataNodeType, string> = {
        website: vscode.l10n.t("Website"),
        webPage: vscode.l10n.t("Web page"),
        pageTemplate: vscode.l10n.t("Page template"),
        webTemplate: vscode.l10n.t("Web template"),
        contentSnippet: vscode.l10n.t("Content snippet"),
        webFile: vscode.l10n.t("Web file"),
        basicForm: vscode.l10n.t("Basic form"),
        advancedForm: vscode.l10n.t("Multistep form"),
        advancedFormStep: vscode.l10n.t("Form step"),
        list: vscode.l10n.t("List"),
        webLinkSet: vscode.l10n.t("Web link set"),
        siteMarker: vscode.l10n.t("Site marker"),
        siteSetting: vscode.l10n.t("Site setting"),
        tablePermission: vscode.l10n.t("Table permission"),
        webRole: vscode.l10n.t("Web role"),
        serverLogic: vscode.l10n.t("Server logic"),
        other: vscode.l10n.t("Other")
    };

    return {
        typeNames,
        title: vscode.l10n.t("Site metadata graph"),
        titleWithSite: vscode.l10n.t({ message: "Site metadata graph: {0}", args: ["{0}"], comment: ["{0} is the site name"] }),
        loading: vscode.l10n.t("Loading site metadata..."),
        arranging: vscode.l10n.t({ message: "Arranging items: {0}. This can take a few seconds.", args: ["{0}"], comment: ["{0} is the number of items in a graph that's about to be shown"] }),
        tryAgain: vscode.l10n.t("Try again"),
        refresh: vscode.l10n.t("Refresh"),
        followEditor: vscode.l10n.t("Follow the open file"),
        search: vscode.l10n.t("Search by name"),
        searchHint: vscode.l10n.t("Press Enter to go to the next match."),
        viewGroup: vscode.l10n.t("View"),
        hierarchyView: vscode.l10n.t("Hierarchy"),
        graphView: vscode.l10n.t("Graph"),
        listView: vscode.l10n.t("List"),
        arrangeBy: vscode.l10n.t("Arrange by"),
        siteStructure: vscode.l10n.t("Site structure"),
        itemUsage: vscode.l10n.t("Where items are used"),
        expandAll: vscode.l10n.t("Expand all"),
        collapseAll: vscode.l10n.t("Collapse all"),
        itemsBelow: vscode.l10n.t({ message: "Items below: {0}", args: ["{0}"], comment: ["{0} is a number. Describes an item in a hierarchy."] }),
        expandLimit: vscode.l10n.t({ message: "This site has too many items to expand at once. Items expanded: {0}. To see more, expand the other items one at a time.", args: ["{0}"], comment: ["{0} is a number"] }),
        linkLimit: vscode.l10n.t("There are too many connections to show at once. Select an item to see its connections."),
        showMore: vscode.l10n.t("Show more"),
        showPrevious: vscode.l10n.t("Show previous"),
        itemsLeft: vscode.l10n.t({ message: "Items left: {0}", args: ["{0}"], comment: ["{0} is the number of items in a long list that aren't shown yet"] }),
        hierarchyLabel: vscode.l10n.t("Site metadata hierarchy"),
        zoomGroup: vscode.l10n.t("Zoom"),
        zoomIn: vscode.l10n.t("Zoom in"),
        zoomOut: vscode.l10n.t("Zoom out"),
        fit: vscode.l10n.t("Fit to window"),
        panGroup: vscode.l10n.t("Move the view"),
        panLeft: vscode.l10n.t("Move left"),
        panRight: vscode.l10n.t("Move right"),
        panUp: vscode.l10n.t("Move up"),
        panDown: vscode.l10n.t("Move down"),
        legend: vscode.l10n.t("Legend"),
        itemTypes: vscode.l10n.t("Item types"),
        showAll: vscode.l10n.t("Show all"),
        hideAll: vscode.l10n.t("Hide all"),
        unreferencedOnly: vscode.l10n.t({ message: "Only show unreferenced items ({0})", args: ["{0}"], comment: ["{0} is a number. Unreferenced items are items that no other item refers to."] }),
        referenceTypes: vscode.l10n.t("Reference types"),
        configurationReferences: vscode.l10n.t("Configuration (solid line)"),
        contentReferences: vscode.l10n.t("Content (dashed line)"),
        missingLegend: vscode.l10n.t("Dashed outline: referenced, but not found"),
        details: vscode.l10n.t("Details"),
        detailsEmpty: vscode.l10n.t("Select an item to see what it references and what references it."),
        openFile: vscode.l10n.t("Open file"),
        chooseFile: vscode.l10n.t("Choose a file to open"),
        clearSelection: vscode.l10n.t("Clear selection"),
        relatedItems: vscode.l10n.t("Show in graph"),
        relatedAll: vscode.l10n.t("All items"),
        relatedDirect: vscode.l10n.t("Direct references only"),
        relatedTwoLevels: vscode.l10n.t("Up to 2 levels away"),
        relatedThreeLevels: vscode.l10n.t("Up to 3 levels away"),
        references: vscode.l10n.t({ message: "References ({0})", args: ["{0}"], comment: ["{0} is a number. Heading for the items that the selected item refers to."] }),
        referencedBy: vscode.l10n.t({ message: "Referenced by ({0})", args: ["{0}"], comment: ["{0} is a number. Heading for the items that refer to the selected item."] }),
        openReference: vscode.l10n.t({ message: "Open the file at: {0}", args: ["{0}"], comment: ["{0} is a line of code"] }),
        mentionedIn: vscode.l10n.t({ message: "Mentioned in ({0})", args: ["{0}"], comment: ["{0} is a number. Heading for the items that have the name of the selected item in their content."] }),
        mentionDescription: vscode.l10n.t("These items have the name in their content, but it might not be a reference."),
        none: vscode.l10n.t("None"),
        url: vscode.l10n.t({ message: "URL: {0}", args: ["{0}"], comment: ["{0} is the address of a web page or web file, such as /about-us"] }),
        typeWithNames: vscode.l10n.t({ message: "{0}: {1}", args: ["{0}", "{1}"], comment: ["{0} is an item type, such as Web page. {1} is a list of items of that type, such as Home, About us"] }),
        moreNames: vscode.l10n.t({ message: "{0}, and {1} more", args: ["{0}", "{1}"], comment: ["{0} is a list of item names, such as Home, About us. {1} is the number of items that aren't in the list."] }),
        notFoundDescription: vscode.l10n.t("Site content references this item, but it isn't in the site metadata. Check the name, or add the item."),
        unreferencedDescription: vscode.l10n.t("No references found. Power Pages, a script, or another app might still use this item, so check before you delete it."),
        typeNotFound: vscode.l10n.t({ message: "{0} (not found)", args: ["{0}"], comment: ["{0} is an item type, such as Web template"] }),
        nodeLabel: vscode.l10n.t({ message: "{0}, {1}. References: {2}. Referenced by: {3}.", args: ["{0}", "{1}", "{2}", "{3}"], comment: ["{0} is an item name. {1} is an item type, such as Web template. {2} and {3} are numbers."] }),
        graphLabel: vscode.l10n.t("Site metadata items"),
        hierarchyHelp: vscode.l10n.t("Each item appears once. Curved lines show its other connections. Select an item to highlight them. To open its file, double-click the item, or hold Ctrl (Cmd on macOS) and select it. With a keyboard, use the Up and Down arrow keys to move between items, and the Right and Left arrow keys to expand and collapse them. Press Space to select an item, or Enter to open its file. Use + and - to zoom, and 0 to fit the hierarchy to the window."),
        graphHelp: vscode.l10n.t("Select an item to highlight its connections. To open its file, double-click the item, or hold Ctrl (Cmd on macOS) and select it. With a keyboard, use the arrow keys to move between nearby items, and Page Up and Page Down to move through all items. Press Space to select an item, or Enter to open its file. Use + and - to zoom, and 0 to fit the graph to the window."),
        listHelp: vscode.l10n.t("Select an item to see its details. To open its file, double-click the item, or hold Ctrl (Cmd on macOS) and select it. With a keyboard, press Space to select an item, or Enter to open its file."),
        noItems: vscode.l10n.t("No items to show. Select more item types in the legend."),
        noUnreferencedItems: vscode.l10n.t("No unreferenced items to show. Select more item types in the legend, or show all items."),
        noMetadata: vscode.l10n.t("No site metadata was found."),
        nameColumn: vscode.l10n.t("Name"),
        typeColumn: vscode.l10n.t("Type"),
        referencesColumn: vscode.l10n.t("References"),
        referencedByColumn: vscode.l10n.t("Referenced by"),
        itemCount: vscode.l10n.t({ message: "Items shown: {0} of {1}. References shown: {2}.", args: ["{0}", "{1}", "{2}"], comment: ["{0}, {1}, and {2} are numbers"] }),
        matchCount: vscode.l10n.t({ message: "Matching items: {0}.", args: ["{0}"], comment: ["{0} is a number"] }),
        hiddenMatchCount: vscode.l10n.t({ message: "Matching items in hidden types: {0}.", args: ["{0}"], comment: ["{0} is a number. Hidden types are item types that aren't selected in the legend."] }),
        selected: vscode.l10n.t({ message: "Selected: {0}", args: ["{0}"], comment: ["{0} describes the selected item"] })
    };
}

export type IMetadataGraphStrings = ReturnType<typeof getMetadataGraphStrings>;
