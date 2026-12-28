/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import advancedForms from "../../../client/portal_fileicons/icons/light/advanced_forms.svg";
import basicForms from "../../../client/portal_fileicons/icons/light/basic_forms.svg";
import contentSnippets from "../../../client/portal_fileicons/icons/light/content_snippets.svg";
import lists from "../../../client/portal_fileicons/icons/light/lists.svg";
import pageTemplates from "../../../client/portal_fileicons/icons/light/page_templates.svg";
import siteMarkers from "../../../client/portal_fileicons/icons/light/site_markers.svg";
import siteSettings from "../../../client/portal_fileicons/icons/light/site_settings.svg";
import tablePermissions from "../../../client/portal_fileicons/icons/light/table_permissions.svg";
import webFiles from "../../../client/portal_fileicons/icons/light/web_files.svg";
import webLinkSets from "../../../client/portal_fileicons/icons/light/weblink_sets.svg";
import webPages from "../../../client/portal_fileicons/icons/light/web_pages.svg";
import webRoles from "../../../client/portal_fileicons/icons/light/webroles.svg";
import website from "../../../client/portal_fileicons/icons/light/website.svg";
import webTemplates from "../../../client/portal_fileicons/icons/light/web_templates.svg";
import { MetadataNodeType } from "../metadataTypes";
import { svg } from "./dom";
import advancedFormSteps from "./icons/advanced_form_steps.svg";
import other from "./icons/other.svg";
import serverLogic from "./icons/server_logic.svg";

/**
 * Icons that identify each type, so that a type never depends on color alone. They're the same icons that the
 * file icon theme shows in the Explorer. The theme doesn't cover form steps, server logic, and other metadata.
 */
const TYPE_ICONS: Readonly<Record<MetadataNodeType, string>> = {
    website,
    webPage: webPages,
    pageTemplate: pageTemplates,
    webTemplate: webTemplates,
    contentSnippet: contentSnippets,
    webFile: webFiles,
    basicForm: basicForms,
    advancedForm: advancedForms,
    advancedFormStep: advancedFormSteps,
    list: lists,
    webLinkSet: webLinkSets,
    siteMarker: siteMarkers,
    siteSetting: siteSettings,
    tablePermission: tablePermissions,
    webRole: webRoles,
    serverLogic,
    other
};

/**
 * Creates the symbols that nodes refer to. Only the shapes are used, because some of the theme's colors don't
 * have enough contrast. The style sheet colors them to suit each theme.
 */
export function createTypeSymbols(): SVGSVGElement {
    const parser = new DOMParser();
    return svg("svg", { class: "symbols", "aria-hidden": "true" }, svg("defs", {},
        ...Object.entries(TYPE_ICONS).map(([type, markup]) => {
            const paths = parser.parseFromString(markup, "image/svg+xml").querySelectorAll("path");
            return svg("symbol", { id: `icon-${type}`, class: "icon", viewBox: "0 0 32 32" },
                ...Array.from(paths, path => svg("path", {
                    d: path.getAttribute("d") ?? "",
                    "fill-rule": path.getAttribute("fill-rule") ?? undefined
                })));
        })));
}
