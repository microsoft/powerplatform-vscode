/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import fetch, { RequestInit } from "node-fetch";
import { COPILOT_UNAVAILABLE, EUROPE_GEO } from "../copilot/constants";
import { sendTelemetryEvent } from "../copilot/telemetry/copilotTelemetry";
import { CopilotArtemisFailureEvent, CopilotArtemisSuccessEvent, CopilotGovernanceCheckEnabled } from "../copilot/telemetry/telemetryConstants";
import { ServiceEndpointCategory } from "./Constants";
import { IArtemisAPIOrgResponse, IArtemisServiceEndpointInformation, IArtemisServiceResponse, IIntelligenceAPIEndpointInformation } from "./Interfaces";
import { getCopilotGovernanceSetting, isCopilotDisabledInGeo, isCopilotGovernanceCheckEnabled, isCopilotSupportedInGeo } from "../copilot/utils/copilotUtil";
import { BAPService } from "./BAPService";
import { PPAPIService } from "./PPAPIService";

export class ArtemisService {
    public static async getIntelligenceEndpoint(orgId: string, sessionID: string, environmentId: string, websiteId?: string | null): Promise<IIntelligenceAPIEndpointInformation> {

        const artemisResponse = await ArtemisService.getArtemisResponse(orgId, sessionID);

        if (artemisResponse === null) {
            return { intelligenceEndpoint: null, geoName: null, crossGeoDataMovementEnabledPPACFlag: false };
        }

        const endpointStamp = artemisResponse.stamp;
        const { geoName, environment, clusterNumber } = artemisResponse.response as IArtemisAPIOrgResponse;
        sendTelemetryEvent({ eventName: CopilotArtemisSuccessEvent, copilotSessionId: sessionID, geoName: String(geoName), orgId: orgId });

        if (geoName === EUROPE_GEO) {
            return { intelligenceEndpoint: COPILOT_UNAVAILABLE, geoName, crossGeoDataMovementEnabledPPACFlag: false, isDeprecatedInRegion: true };
        }

        // Check if governance FCB is enabled
        const isGovernanceCheckEnabled = isCopilotGovernanceCheckEnabled();

        if (isGovernanceCheckEnabled) {

            const copilotGovernanceSetting = getCopilotGovernanceSetting();

            sendTelemetryEvent({ eventName: CopilotGovernanceCheckEnabled, copilotSessionId: sessionID, orgId: orgId, isGovernanceCheckEnabled: isGovernanceCheckEnabled, copilotGovernanceSetting: copilotGovernanceSetting});

            // Use PPAPIService for governance flag check
            const governanceResult = await PPAPIService.getGovernanceFlag(
                artemisResponse.stamp,
                environmentId,
                sessionID,
                copilotGovernanceSetting,
                websiteId ?? null
            );

            if (!governanceResult) {
                // Governance flag is disabled
                return { intelligenceEndpoint: COPILOT_UNAVAILABLE, geoName: null, crossGeoDataMovementEnabledPPACFlag: false };
            }
        }

        const crossGeoDataMovementEnabledPPACFlag = await BAPService.getCrossGeoCopilotDataMovementEnabledFlag(artemisResponse.stamp, environmentId);

        if (isCopilotDisabledInGeo().includes(geoName) ||
            (crossGeoDataMovementEnabledPPACFlag !== true && !isCopilotSupportedInGeo().includes(geoName))) {
            return { intelligenceEndpoint: COPILOT_UNAVAILABLE, geoName: geoName, crossGeoDataMovementEnabledPPACFlag: crossGeoDataMovementEnabledPPACFlag };
        }

        const intelligenceEndpoint = `https://aibuildertextapiservice.${geoName}-${'il' + clusterNumber}.gateway.${environment}.island.powerapps.com/v1.0/${orgId}/appintelligence/chat`

        return { intelligenceEndpoint: intelligenceEndpoint, geoName: geoName, crossGeoDataMovementEnabledPPACFlag: crossGeoDataMovementEnabledPPACFlag, endpointStamp: endpointStamp };
    }

    /**
     * Fetches organization routing information, preferring PROD when TEST also resolves.
     * @param orgId Organization ID.
     * @param sessionID Telemetry session ID.
     * @returns Routing information, or null when no endpoint succeeds.
     */
    public static async getArtemisResponse(orgId: string, sessionID: string): Promise<IArtemisServiceResponse | null> {
        const endpointDetails = ArtemisService.convertGuidToUrls(orgId);
        const artemisResponses = await ArtemisService.fetchIslandInfo(endpointDetails, sessionID);

        if (artemisResponses === null || artemisResponses.length === 0) {
            return null;
        }

        // TEST wildcard routing can also resolve PROD organizations, so prefer PROD when both succeed.
        const prodResponse = artemisResponses.find(result => result.stamp === ServiceEndpointCategory.PROD);
        if (prodResponse && artemisResponses.some(result => result.stamp === ServiceEndpointCategory.TEST)) {
            return prodResponse;
        }

        return artemisResponses[0];
    }

    static async fetchIslandInfo(endpointDetails: IArtemisServiceEndpointInformation[], sessionID: string): Promise<IArtemisServiceResponse[] | null> {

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
            sendTelemetryEvent({ eventName: CopilotArtemisFailureEvent, copilotSessionId: sessionID, error: error as Error })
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
