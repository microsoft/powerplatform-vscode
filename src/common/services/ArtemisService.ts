/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import fetch, { RequestInit } from "node-fetch";
import { oneDSLoggerWrapper } from "../OneDSLoggerTelemetry/oneDSLoggerWrapper";
import { ServiceEndpointCategory } from "./Constants";
import { IArtemisAPIOrgResponse, IArtemisServiceEndpointInformation, IArtemisServiceResponse } from "./Interfaces";
import { VSCODE_EXTENSION_ARTEMIS_FETCH_FAILED } from "./TelemetryConstants";

export class ArtemisService {
    /**
     * Fetches organization routing information, using TEST only when no other deployment resolves.
     * @param orgId Organization ID.
     * @returns Routing information, or null when no endpoint succeeds.
     */
    public static async getArtemisResponse(orgId: string): Promise<IArtemisServiceResponse | null> {
        const endpointDetails = ArtemisService.convertGuidToUrls(orgId);
        const artemisResponses = await ArtemisService.fetchIslandInfo(endpointDetails);

        if (artemisResponses === null || artemisResponses.length === 0) {
            return null;
        }

        // TEST wildcard routing can resolve organizations in other deployments.
        // Retain the PROD override, then prefer the first non-TEST response.
        const prodResponse = artemisResponses.find(result => result.stamp === ServiceEndpointCategory.PROD);
        if (prodResponse && artemisResponses.some(result => result.stamp === ServiceEndpointCategory.TEST)) {
            return prodResponse;
        }

        return artemisResponses.find(result => result.stamp !== ServiceEndpointCategory.TEST) ?? artemisResponses[0];
    }

    static async fetchIslandInfo(endpointDetails: IArtemisServiceEndpointInformation[]): Promise<IArtemisServiceResponse[] | null> {

        const requestInit: RequestInit = {
            method: 'GET',
            redirect: 'follow'
        };

        try {
            const promises = endpointDetails.map(async endpointDetail => {
                try {
                    const response = await fetch(endpointDetail.endpoint, requestInit);
                    if (!response.ok) {
                        throw new Error('Request failed');
                    }
                    return { stamp: endpointDetail.stamp, response: await response.json() as IArtemisAPIOrgResponse };
                } catch (error) {
                    return null;
                }
            });

            const results = await Promise.all(promises);
            const successfulResponses = results.filter(result => result !== null && result.response !== null);
            return successfulResponses as IArtemisServiceResponse[];
        } catch (error) {
            const safeError = error instanceof Error ? error : new Error(String(error));
            oneDSLoggerWrapper.getLogger()?.traceError(VSCODE_EXTENSION_ARTEMIS_FETCH_FAILED, safeError.message, safeError);
            return null;
        }
    }

    /**
     * @param orgId
     * @returns urls
     * ex. orgId: c7809087-d9b8-4a00-a78a-a4b901caa23f
     * TST (note single character zone):  https://c7809087d9b84a00a78aa4b901caa23.f.organization.api.test.powerplatform.com/artemis
     * PreProd (note single character zone):  https://c7809087d9b84a00a78aa4b901caa23.f.organization.api.preprod.powerplatform.com/artemis
     * Prod: https:// c7809087d9b84a00a78aa4b901caa2.3f.organization.api.powerplatform.com/artemis
     */
    static convertGuidToUrls(orgId: string): IArtemisServiceEndpointInformation[] {
        const updatedOrgId = orgId.replace(/-/g, "");
        const domain = updatedOrgId.slice(0, -1);
        const domainProd = updatedOrgId.slice(0, -2);
        const singleDigitSuffix = updatedOrgId.slice(-1);
        const doubleDigitSuffix = updatedOrgId.slice(-2);
        const testUrl = `https://${domain}.${singleDigitSuffix}.organization.api.test.powerplatform.com/gateway/cluster?api-version=1`;
        const preprodUrl = `https://${domain}.${singleDigitSuffix}.organization.api.preprod.powerplatform.com/gateway/cluster?api-version=1`;
        const prodUrl = `https://${domainProd}.${doubleDigitSuffix}.organization.api.powerplatform.com/gateway/cluster?api-version=1`;
        const gccUrl = `https://${domain}.${singleDigitSuffix}.organization.api.gov.powerplatform.microsoft.us/gateway/cluster?api-version=1`;
        const highUrl = `https://${domain}.${singleDigitSuffix}.organization.api.high.powerplatform.microsoft.us/gateway/cluster?api-version=1`;
        const mooncakeUrl = `https://${domain}.${singleDigitSuffix}.organization.api.powerplatform.partner.microsoftonline.cn/gateway/cluster?app-version=1`;
        const dodUrl = `https://${domain}.${singleDigitSuffix}.organization.api.appsplatform.us/gateway/cluster?app-version=1`;

        return [
            { stamp: ServiceEndpointCategory.TEST, endpoint: testUrl },
            { stamp: ServiceEndpointCategory.PREPROD, endpoint: preprodUrl },
            { stamp: ServiceEndpointCategory.PROD, endpoint: prodUrl },
            { stamp: ServiceEndpointCategory.GCC, endpoint: gccUrl },
            { stamp: ServiceEndpointCategory.HIGH, endpoint: highUrl },
            { stamp: ServiceEndpointCategory.MOONCAKE, endpoint: mooncakeUrl },
            { stamp: ServiceEndpointCategory.DOD, endpoint: dodUrl },
        ];
    }

}
