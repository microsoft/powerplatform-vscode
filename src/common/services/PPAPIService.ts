/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { getCommonHeaders, powerPlatformAPIAuthentication } from "./AuthenticationProvider";
import {
    VSCODE_EXTENSION_SERVICE_STAMP_NOT_FOUND,
    VSCODE_EXTENSION_GET_PPAPI_WEBSITES_ENDPOINT_UNSUPPORTED_REGION,
    VSCODE_EXTENSION_PPAPI_GET_WEBSITE_BY_ID_COMPLETED,
    VSCODE_EXTENSION_PPAPI_GET_WEBSITE_BY_ID_FAILED,
    VSCODE_EXTENSION_PPAPI_GET_WEBSITE_DETAILS_FAILED,
    VSCODE_EXTENSION_PPAPI_GET_WEBSITE_BY_RECORD_ID_COMPLETED
} from "./TelemetryConstants";
import { ServiceEndpointCategory, PPAPI_WEBSITES_ENDPOINT, PPAPI_WEBSITES_API_VERSION } from "./Constants";
import { oneDSLoggerWrapper } from "../OneDSLoggerTelemetry/oneDSLoggerWrapper";
import { IWebsiteDetails } from "./Interfaces";

export class PPAPIService {
    public static async getWebsiteDetailsById(serviceEndpointStamp: ServiceEndpointCategory, environmentId: string, websitePreviewId: string): Promise<IWebsiteDetails | null> { // websitePreviewId aka portalId

        try {
            const accessToken = await powerPlatformAPIAuthentication(serviceEndpointStamp, true);
            const response = await fetch(await PPAPIService.getPPAPIServiceEndpoint(serviceEndpointStamp, environmentId, websitePreviewId), {
                method: 'GET',
                headers: getCommonHeaders(accessToken)
            });

            if (response.ok) {
                const websiteDetails = await response.json() as unknown as IWebsiteDetails;
                oneDSLoggerWrapper.getLogger().traceInfo(VSCODE_EXTENSION_PPAPI_GET_WEBSITE_BY_ID_COMPLETED, { orgUrl: websiteDetails.dataverseInstanceUrl });
                return websiteDetails;
            }
        }
        catch (error) {
            const safeError = error instanceof Error ? error : new Error(String(error));
            oneDSLoggerWrapper.getLogger().traceError(VSCODE_EXTENSION_PPAPI_GET_WEBSITE_BY_ID_FAILED, safeError.message, safeError);
        }

        return null;
    }

    public static async getWebsiteDetailsByWebsiteRecordId(serviceEndpointStamp: ServiceEndpointCategory | undefined, environmentId: string, websiteRecordId: string): Promise<IWebsiteDetails | null> {

        if (!serviceEndpointStamp) {
            oneDSLoggerWrapper.getLogger().traceInfo(VSCODE_EXTENSION_SERVICE_STAMP_NOT_FOUND, { data: serviceEndpointStamp });
            return null;
        }

        const websiteDetailsResponse = await PPAPIService.getAllWebsiteDetails(serviceEndpointStamp, environmentId);
        const websiteDetails = websiteDetailsResponse?.find((website) => website.websiteRecordId === websiteRecordId); // selecting 1st websiteDetails whose websiteRecordId matches


        if (websiteDetails) {
            oneDSLoggerWrapper.getLogger().traceInfo(VSCODE_EXTENSION_PPAPI_GET_WEBSITE_BY_RECORD_ID_COMPLETED, { orgUrl: websiteDetails.dataverseInstanceUrl });
            return websiteDetails;
        }

        return null;
    }

    /**
     * Retrieves the hosted websites in an environment.
     * @param serviceEndpointStamp Deployment to query.
     * @param environmentId Environment containing the websites.
     * @param throwOnError Propagate failures when callers must distinguish failure from an empty list.
     * @returns Hosted websites, or an empty list on failure unless throwOnError is set.
     */
    static async getAllWebsiteDetails(serviceEndpointStamp: ServiceEndpointCategory, environmentId: string, throwOnError = false): Promise<IWebsiteDetails[]> {
        try {
            const accessToken = await powerPlatformAPIAuthentication(serviceEndpointStamp, true);
            const response = await fetch(await PPAPIService.getPPAPIServiceEndpoint(serviceEndpointStamp, environmentId), {
                method: 'GET',
                headers: getCommonHeaders(accessToken)
            });

            if (response.ok) {
                const parsedResponse = await response.json();
                if (!Array.isArray(parsedResponse.value)) {
                    throw new Error('PPAPI returned an invalid website list');
                }
                const websiteDetailsArray = parsedResponse.value as IWebsiteDetails[];
                return websiteDetailsArray;
            }
            throw new Error(`Failed to fetch website details. Status: ${response.status}`);
        }
        catch (error) {
            const safeError = error instanceof Error ? error : new Error(String(error));
            oneDSLoggerWrapper.getLogger().traceError(VSCODE_EXTENSION_PPAPI_GET_WEBSITE_DETAILS_FAILED, safeError.message, safeError);
            // Initialization must distinguish an empty list from a failed lookup
            // before attempting the Dataverse-only editing path.
            if (throwOnError) {
                throw error;
            }
        }
        return [];
    }

    static async getPPAPIServiceEndpoint(serviceEndpointStamp: ServiceEndpointCategory, environmentId: string, websitePreviewId?: string): Promise<string> {

        let ppApiEndpoint = "";

        switch (serviceEndpointStamp) {
            case ServiceEndpointCategory.TEST:
                ppApiEndpoint = "https://api.test.powerplatform.com";
                break;
            case ServiceEndpointCategory.PREPROD:
                ppApiEndpoint = "https://api.preprod.powerplatform.com";
                break;
            case ServiceEndpointCategory.PROD:
                ppApiEndpoint = "https://api.powerplatform.com";
                break;
            case ServiceEndpointCategory.DOD:
                ppApiEndpoint = "https://api.appsplatform.us";
                break;
            case ServiceEndpointCategory.GCC:
                ppApiEndpoint = "https://api.gov.powerplatform.microsoft.us";
                break;
            case ServiceEndpointCategory.HIGH:
                ppApiEndpoint = "https://api.high.powerplatform.microsoft.us";
                break;
            case ServiceEndpointCategory.MOONCAKE:
                ppApiEndpoint = "https://api.powerplatform.partner.microsoftonline.cn";
                break;
            default:
                oneDSLoggerWrapper.getLogger().traceInfo(VSCODE_EXTENSION_GET_PPAPI_WEBSITES_ENDPOINT_UNSUPPORTED_REGION, { data: serviceEndpointStamp });
                break;
        }

        return PPAPI_WEBSITES_ENDPOINT.replace("{rootURL}", ppApiEndpoint)
            .replace("{environmentId}", environmentId) +
            (websitePreviewId ? `/${websitePreviewId}` : '') +
            `?api-version=${PPAPI_WEBSITES_API_VERSION}`;
    }
}
