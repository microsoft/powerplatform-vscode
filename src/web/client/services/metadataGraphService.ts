/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { createMetadataRecord, IMetadataRecord } from "../../../common/metadata-graph/metadataRecord";
import { getTypeForComponentType, MetadataNodeType, MetadataRecordType } from "../../../common/metadata-graph/metadataTypes";
import { getCommonHeadersForDataverse } from "../../../common/services/AuthenticationProvider";
import { ODATA_NEXT_LINK } from "../common/constants";
import { isPortalVersionV2 } from "../utilities/commonUtil";
import { createHttpResponseError } from "../utilities/errorHandlerUtil";
import WebExtensionContext from "../WebExtensionContext";

export interface IDataverseSiteMetadata {
    records: IMetadataRecord[];
    /** Types that couldn't be loaded. */
    unavailableTypes: Set<MetadataRecordType>;
    /** Types that can be referenced in data that isn't requested, so items without references can't be found. */
    uncheckedTypes: Set<MetadataNodeType>;
}

type DataverseRow = Record<string, unknown>;

interface IStandardModelQuery {
    type: MetadataRecordType;
    entitySet: string;
    select: string;
    expand?: string;
}

const API_PATH = "api/data/v9.2";
/**
 * Each page waits for the one before it, so small pages make large sites slow to load. Dataverse allows up to 5,000
 * rows, but rows include page and template source, and pages that large would be slow to download again after a failure.
 * See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query/page-results
 */
const ROWS_PER_PAGE = 1000;
const WEB_PAGE_ACCESS_RULE_COMPONENT = 10;
const WEB_ROLE_COMPONENT = 11;
const TABLE_PERMISSION_COMPONENT = 18;

/** Only names are requested for site settings, because setting values can contain secrets. */
const STANDARD_MODEL_QUERIES: readonly IStandardModelQuery[] = [
    {
        type: "webPage", entitySet: "adx_webpages",
        select: "adx_webpageid,adx_name,adx_partialurl,adx_copy,adx_summary,adx_customcss,adx_customjavascript,"
            + "_adx_pagetemplateid_value,_adx_parentpageid_value,_adx_rootwebpageid_value,_adx_entityform_value,"
            + "_adx_entitylist_value,_adx_webform_value,_adx_navigation_value,_adx_image_value"
    },
    { type: "pageTemplate", entitySet: "adx_pagetemplates", select: "adx_pagetemplateid,adx_name,adx_isdefault,_adx_webtemplateid_value" },
    { type: "webTemplate", entitySet: "adx_webtemplates", select: "adx_webtemplateid,adx_name,adx_source" },
    { type: "contentSnippet", entitySet: "adx_contentsnippets", select: "adx_contentsnippetid,adx_name,adx_value" },
    { type: "webFile", entitySet: "adx_webfiles", select: "adx_webfileid,adx_name,adx_partialurl,_adx_parentpageid_value" },
    {
        type: "basicForm", entitySet: "adx_entityforms",
        select: "adx_entityformid,adx_name,adx_registerstartupscript,adx_instructions,adx_successmessage,adx_settings,_adx_redirectwebpage_value"
    },
    {
        type: "advancedForm", entitySet: "adx_webforms", select: "adx_webformid,adx_name,_adx_startstep_value",
        expand: "adx_webformstep_webform($select=adx_webformstepid,adx_name,adx_registerstartupscript,adx_instructions,"
            + "adx_successmessage,adx_settings,_adx_webform_value,_adx_nextstep_value,_adx_conditiondefaultnextstep_value,_adx_redirectwebpage_value)"
    },
    {
        type: "list", entitySet: "adx_entitylists",
        select: "adx_entitylistid,adx_name,adx_registerstartupscript,adx_settings,_adx_webpageforcreate_value,_adx_webpagefordetailsview_value"
    },
    {
        type: "webLinkSet", entitySet: "adx_weblinksets", select: "adx_weblinksetid,adx_name",
        expand: "adx_weblinkset_weblink($select=adx_weblinkid,adx_name,_adx_weblinksetid_value,_adx_pageid_value)"
    },
    { type: "siteMarker", entitySet: "adx_sitemarkers", select: "adx_sitemarkerid,adx_name,_adx_pageid_value" },
    { type: "siteSetting", entitySet: "adx_sitesettings", select: "adx_sitesettingid,adx_name" },
    {
        type: "tablePermission", entitySet: "adx_entitypermissions",
        select: "adx_entitypermissionid,adx_entityname,_adx_parententitypermission_value",
        expand: "adx_entitypermission_webrole($select=adx_webroleid)"
    },
    { type: "webRole", entitySet: "adx_webroles", select: "adx_webroleid,adx_name" },
    { type: "serverLogic", entitySet: "adx_serverlogics", select: "adx_serverlogicid,adx_name" }
];

/** Child rows that arrive inside their parent's row. */
const EXPANDED_CHILD_TYPES: Readonly<Record<string, MetadataRecordType>> = {
    adx_webformstep_webform: "advancedFormStep",
    adx_weblinkset_weblink: "webLink"
};

async function fetchRows(path: string): Promise<DataverseRow[]> {
    const rows: DataverseRow[] = [];
    let requestUrl: string | undefined = `${WebExtensionContext.orgUrl.replace(/\/+$/, "")}/${API_PATH}/${path}`;
    while (requestUrl) {
        const response = await WebExtensionContext.concurrencyHandler.handleRequest(requestUrl, {
            headers: {
                ...getCommonHeadersForDataverse(WebExtensionContext.dataverseAccessToken),
                Prefer: `odata.maxpagesize=${ROWS_PER_PAGE}`
            }
        }, () => WebExtensionContext.refreshDataverseToken());
        if (!response.ok) {
            throw await createHttpResponseError(response);
        }
        const result = await response.json();
        rows.push(...(Array.isArray(result.value) ? result.value : [result]));
        requestUrl = result[ODATA_NEXT_LINK];
    }
    return rows;
}

function parseContent(content: unknown): DataverseRow {
    try {
        const parsed: unknown = typeof content === "string" ? JSON.parse(content) : undefined;
        return parsed !== null && typeof parsed === "object" ? parsed as DataverseRow : {};
    } catch {
        return {};
    }
}

function createRecord(type: MetadataRecordType, row: DataverseRow): IMetadataRecord {
    return createMetadataRecord(type, row, { id: `${type}:${JSON.stringify(row)}`, name: type });
}

/**
 * Checks whether any table permission's content lists the roles that it's assigned to.
 */
function hasRolesInContent(components: readonly DataverseRow[]): boolean {
    const roleIds = components
        .filter(component => component.powerpagecomponenttype === WEB_ROLE_COMPONENT)
        .map(component => String(component.powerpagecomponentid));
    return components.some(component => component.powerpagecomponenttype === TABLE_PERMISSION_COMPONENT
        && roleIds.some(roleId => String(component.content).includes(roleId)));
}

/**
 * Loads a site that uses the enhanced data model, which keeps every component in one table.
 */
async function fetchEnhancedModelMetadata(): Promise<IDataverseSiteMetadata> {
    const { websiteId } = WebExtensionContext;
    const siteFilter = `_powerpagesiteid_value eq ${websiteId}`;
    const roleAssignmentFilter = `(powerpagecomponenttype eq ${TABLE_PERMISSION_COMPONENT} or powerpagecomponenttype eq ${WEB_PAGE_ACCESS_RULE_COMPONENT})`;
    const [sites, components, roleAssignments] = await Promise.all([
        fetchRows(`powerpagesites(${websiteId})?$select=powerpagesiteid,name,content`),
        fetchRows(`powerpagecomponents?$filter=${siteFilter}&$select=powerpagecomponentid,name,content,powerpagecomponenttype`),
        // Role assignments are many-to-many associations, so the content column might not include them.
        fetchRows(`powerpagecomponents?$filter=${siteFilter} and ${roleAssignmentFilter}&$select=powerpagecomponentid`
            + "&$expand=powerpagecomponent_powerpagecomponent($select=powerpagecomponentid)").catch(() => undefined)
    ]);

    const rolesById = new Map(roleAssignments?.map(row => [row.powerpagecomponentid, row.powerpagecomponent_powerpagecomponent]));
    const createComponentRecord = (type: MetadataRecordType, componentId: unknown, row: DataverseRow): IMetadataRecord => {
        const id = String(componentId).toLowerCase();
        const name = String(row.name);
        const fields = { ...parseContent(row.content), webrole: rolesById.get(componentId) };
        return { ...createMetadataRecord(type, fields, { id, name }), id, name };
    };

    return {
        records: [
            ...sites.map(site => createComponentRecord("website", site.powerpagesiteid, site)),
            ...components.map(component => createComponentRecord(
                getTypeForComponentType(Number(component.powerpagecomponenttype)), component.powerpagecomponentid, component))
        ],
        unavailableTypes: new Set(roleAssignments || hasRolesInContent(components) ? [] : ["webRole"]),
        // Web files refer to each other in style sheets and scripts, which are stored outside this table.
        uncheckedTypes: new Set(["webFile"])
    };
}

/**
 * Loads a site that uses the standard data model, which keeps each kind of metadata in its own table.
 */
async function fetchStandardModelMetadata(): Promise<IDataverseSiteMetadata> {
    const { websiteId } = WebExtensionContext;
    const sites = await fetchRows(
        `adx_websites(${websiteId})?$select=adx_websiteid,adx_name,_adx_headerwebtemplateid_value,_adx_footerwebtemplateid_value`);
    const results = await Promise.allSettled(STANDARD_MODEL_QUERIES.map(({ entitySet, select, expand }) => fetchRows(
        `${entitySet}?$filter=_adx_websiteid_value eq ${websiteId}&$select=${select}${expand ? `&$expand=${expand}` : ""}`)));

    const records = sites.map(site => createRecord("website", site));
    const unavailableTypes = new Set<MetadataRecordType>();
    results.forEach((result, index) => {
        const { type } = STANDARD_MODEL_QUERIES[index];
        if (result.status === "rejected") {
            unavailableTypes.add(type);
            return;
        }
        for (const row of result.value) {
            for (const [column, childType] of Object.entries(EXPANDED_CHILD_TYPES)) {
                const children = row[column];
                delete row[column];
                if (Array.isArray(children)) {
                    records.push(...children.map(child => createRecord(childType, child)));
                }
            }
            records.push(createRecord(type, row));
        }
    });

    if (unavailableTypes.size === STANDARD_MODEL_QUERIES.length) {
        throw new Error("Every site metadata request failed.");
    }
    // Subgrids can open basic forms, and that's in basic form metadata, which isn't requested.
    return { records, unavailableTypes, uncheckedTypes: new Set(["webFile", "basicForm"]) };
}

/**
 * Loads the metadata of the open site from Dataverse. The virtual file system isn't enough because it only
 * has content that can be edited, and it leaves out page templates, site markers, and table permissions.
 * @returns Metadata records, and the types that couldn't be loaded.
 */
export async function fetchSiteMetadata(): Promise<IDataverseSiteMetadata> {
    return isPortalVersionV2() ? fetchEnhancedModelMetadata() : fetchStandardModelMetadata();
}
