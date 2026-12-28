/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import jwtDecode from "jwt-decode";
import { dataverseAuthentication, getCommonHeadersForDataverse } from "../../../common/services/AuthenticationProvider";
import { WebsiteDataModel } from "../../../common/services/Constants";
import { IWebsiteDetails } from "../../../common/services/Interfaces";
import { portal_schema_V1, portal_schema_V2 } from "../schema/portalSchema";
import { createHttpResponseError } from "../utilities/errorHandlerUtil";

export type WebsiteEditingDetails = Pick<IWebsiteDetails,
    'id' | 'name' | 'websiteUrl' | 'tenantId' | 'websiteRecordId' | 'dataverseInstanceUrl' |
    'dataverseOrganizationId' | 'dataModel' | 'siteVisibility'>;

/**
 * Resolves an unhosted website from authenticated Dataverse records.
 * @param orgUrl Dataverse organization URL from the launch request.
 * @param orgId Expected organization ID.
 * @param websiteId Website record ID.
 * @returns Editing metadata, or null if neither data model contains the website.
 */
export async function getDataverseWebsiteDetails(orgUrl: string, orgId: string, websiteId: string): Promise<WebsiteEditingDetails | null> {
    const guidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const url = new URL(orgUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' ||
        url.search || url.hash || !guidPattern.test(orgId) || !guidPattern.test(websiteId)) {
        throw new Error('Invalid Dataverse website lookup parameters');
    }

    const { accessToken } = await dataverseAuthentication(url.origin, true);
    if (!accessToken) {
        throw new Error('Dataverse authentication did not return an access token');
    }
    const { tid: tenantId } = jwtDecode(accessToken) as { tid?: string };
    if (!tenantId) {
        throw new Error('Dataverse authentication did not return a tenant ID');
    }

    const requestInit: RequestInit = {
        method: 'GET',
        headers: getCommonHeadersForDataverse(accessToken),
        redirect: 'error',
    };
    const dataSource = portal_schema_V2.entities.dataSourceProperties;
    const apiUrl = `${url.origin}/${dataSource.api}/${dataSource.data}/${dataSource.version}`;
    const identityResponse = await fetch(`${apiUrl}/WhoAmI`, requestInit);
    if (!identityResponse.ok) {
        throw await createHttpResponseError(identityResponse);
    }
    const identity = await identityResponse.json() as { OrganizationId?: string };
    if (identity.OrganizationId?.toLowerCase() !== orgId.toLowerCase()) {
        throw new Error('Dataverse organization does not match the launch request');
    }

    // Inactive sites have Dataverse records but no PPAPI hosting record. Probe both
    // schemas instead of trusting the launch schema, and only fall through on 404.
    for (const [schema, dataModel] of [
        [portal_schema_V2, WebsiteDataModel.Enhanced],
        [portal_schema_V1, WebsiteDataModel.Standard],
    ] as const) {
        const websiteEntity = schema.entities.entity.find(entity => entity._vscodeentityname === 'websites');
        if (!websiteEntity) {
            throw new Error('The portal schema does not define the website entity');
        }
        const idField = websiteEntity._primaryidfield;
        const nameField = websiteEntity._primarynamefield;
        const response = await fetch(
            `${apiUrl}/${websiteEntity._dataverseenityname}(${websiteId})?$select=${idField},${nameField}`,
            requestInit
        );
        if (response.status === 404) {
            continue;
        }
        if (!response.ok) {
            throw await createHttpResponseError(response);
        }
        const website = await response.json() as Record<string, unknown> | null;
        const recordId = website?.[idField];
        const name = website?.[nameField];
        if (typeof recordId !== 'string' || recordId.toLowerCase() !== websiteId.toLowerCase() || typeof name !== 'string') {
            throw new Error('Dataverse returned an invalid website record');
        }
        return {
            name,
            websiteUrl: '',
            tenantId,
            websiteRecordId: recordId,
            dataverseInstanceUrl: url.origin,
            dataverseOrganizationId: identity.OrganizationId,
            dataModel,
            siteVisibility: undefined,
        };
    }
    return null;
}
