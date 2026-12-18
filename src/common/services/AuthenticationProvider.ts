/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as vscode from "vscode";
import { getUserAgent } from "../utilities/Utils";
import {
    VSCODE_EXTENSION_DATAVERSE_AUTHENTICATION_COMPLETED,
    VSCODE_EXTENSION_DATAVERSE_AUTHENTICATION_FAILED,
    VSCODE_EXTENSION_NPS_AUTHENTICATION_COMPLETED,
    VSCODE_EXTENSION_NPS_AUTHENTICATION_FAILED,
    VSCODE_EXTENSION_NPS_AUTHENTICATION_STARTED,
    VSCODE_EXTENSION_GRAPH_CLIENT_AUTHENTICATION_FAILED,
    VSCODE_EXTENSION_GRAPH_CLIENT_AUTHENTICATION_COMPLETED,
    VSCODE_EXTENSION_DECODE_JWT_TOKEN_FAILED,
    VSCODE_EXTENSION_PPAPI_WEBSITES_AUTHENTICATION_COMPLETED,
    VSCODE_EXTENSION_PPAPI_WEBSITES_AUTHENTICATION_FAILED
} from "./TelemetryConstants";
import { ERROR_CONSTANTS } from "../ErrorConstants";
import {
    PPAPI_GCC_WEBSITES_SERVICE_SCOPE_DEFAULT,
    PPAPI_HIGH_WEBSITES_SERVICE_SCOPE_DEFAULT,
    PPAPI_DOD_WEBSITES_SERVICE_SCOPE_DEFAULT,
    PPAPI_MOONCAKE_WEBSITES_SERVICE_SCOPE_DEFAULT,
    PPAPI_PREPROD_WEBSITES_SERVICE_SCOPE_DEFAULT,
    PPAPI_TEST_WEBSITES_SERVICE_SCOPE_DEFAULT,
    PPAPI_WEBSITES_SERVICE_SCOPE_DEFAULT,
    PROVIDER_ID,
    SCOPE_OPTION_CONTACTS_READ,
    SCOPE_OPTION_DEFAULT,
    SCOPE_OPTION_OFFLINE_ACCESS,
    SCOPE_OPTION_USERS_READ_BASIC_ALL,
    ServiceEndpointCategory
} from "./Constants";
import jwt_decode from 'jwt-decode';
import { showErrorDialog } from "../utilities/errorHandlerUtil";
import { oneDSLoggerWrapper } from "../OneDSLoggerTelemetry/oneDSLoggerWrapper";

export const serviceScopeMapping: { [key in ServiceEndpointCategory]: string } = {
    [ServiceEndpointCategory.NONE]: "",
    [ServiceEndpointCategory.PROD]: PPAPI_WEBSITES_SERVICE_SCOPE_DEFAULT,
    [ServiceEndpointCategory.PREPROD]: PPAPI_PREPROD_WEBSITES_SERVICE_SCOPE_DEFAULT,
    [ServiceEndpointCategory.TEST]: PPAPI_TEST_WEBSITES_SERVICE_SCOPE_DEFAULT,
    [ServiceEndpointCategory.MOONCAKE]: PPAPI_MOONCAKE_WEBSITES_SERVICE_SCOPE_DEFAULT,
    [ServiceEndpointCategory.GCC]: PPAPI_GCC_WEBSITES_SERVICE_SCOPE_DEFAULT,
    [ServiceEndpointCategory.HIGH]: PPAPI_HIGH_WEBSITES_SERVICE_SCOPE_DEFAULT,
    [ServiceEndpointCategory.DOD]: PPAPI_DOD_WEBSITES_SERVICE_SCOPE_DEFAULT
};

export function getCommonHeadersForDataverse(
    accessToken: string,
    useOctetStreamContentType?: boolean
) {
    return {
        authorization: "Bearer " + accessToken,
        "content-type": useOctetStreamContentType
            ? "application/octet-stream"
            : "application/json; charset=utf-8",
        accept: "application/json",
        "OData-MaxVersion": "4.0",
        "OData-Version": "4.0",
        "x-ms-user-agent": getUserAgent()
    };
}

export function getCommonHeaders(
    accessToken: string,
    useOctetStreamContentType?: boolean
) {
    return {
        authorization: "Bearer " + accessToken,
        "content-type": useOctetStreamContentType
            ? "application/octet-stream"
            : "application/json; charset=utf-8",
        accept: "application/json",
    };
}

export async function dataverseAuthentication(
    dataverseOrgURL: string,
    firstTimeAuth = false
): Promise<{ accessToken: string, userId: string }> {
    let accessToken = "";
    let userId = "";
    try {
        let session = await vscode.authentication.getSession(
            PROVIDER_ID,
            [
                `${dataverseOrgURL}${SCOPE_OPTION_DEFAULT}`,
                `${SCOPE_OPTION_OFFLINE_ACCESS}`,
            ],
            { silent: true }
        );

        if (!session) {
            session = await vscode.authentication.getSession(
                PROVIDER_ID,
                [
                    `${dataverseOrgURL}${SCOPE_OPTION_DEFAULT}`,
                    `${SCOPE_OPTION_OFFLINE_ACCESS}`,
                ],
                { createIfNone: true }
            );
        }

        accessToken = session?.accessToken ?? "";
        userId = getOIDFromToken(accessToken);
        if (!accessToken) {
            throw new Error(ERROR_CONSTANTS.NO_ACCESS_TOKEN);
        }

        if (firstTimeAuth) {
            oneDSLoggerWrapper.getLogger().traceInfo(
                VSCODE_EXTENSION_DATAVERSE_AUTHENTICATION_COMPLETED,
                { userId }
            );
        }
    } catch (error) {
        const errorMessage = (error as Error)?.message ?? String(error);
        const safeError = error instanceof Error ? error : new Error(errorMessage);
        showErrorDialog(
            vscode.l10n.t(
                "Authorization Failed. Please run again to authorize it"
            ),
            vscode.l10n.t("There was a permissions problem with the server")
        );
        oneDSLoggerWrapper.getLogger().traceError(
            VSCODE_EXTENSION_DATAVERSE_AUTHENTICATION_FAILED,
            errorMessage,
            safeError
        );
    }

    return { accessToken, userId };
}

export async function npsAuthentication(
    cesSurveyAuthorizationEndpoint: string,
    silentOnly = false
): Promise<string> {
    let accessToken = "";
    oneDSLoggerWrapper.getLogger().traceInfo(VSCODE_EXTENSION_NPS_AUTHENTICATION_STARTED);
    try {
        let session = await vscode.authentication.getSession(
            PROVIDER_ID,
            [cesSurveyAuthorizationEndpoint, SCOPE_OPTION_OFFLINE_ACCESS],
            { silent: true }
        );
        if (!session && !silentOnly) {
            session = await vscode.authentication.getSession(
                PROVIDER_ID,
                [cesSurveyAuthorizationEndpoint, SCOPE_OPTION_OFFLINE_ACCESS],
                { createIfNone: true }
            );
        }
        accessToken = session?.accessToken ?? "";
        if (!accessToken) {
            throw new Error(ERROR_CONSTANTS.NO_ACCESS_TOKEN);
        }
        oneDSLoggerWrapper.getLogger().traceInfo(VSCODE_EXTENSION_NPS_AUTHENTICATION_COMPLETED);
    } catch (error) {
        const errorMessage = (error as Error)?.message ?? "";
        const safeError = error instanceof Error ? error : new Error(errorMessage);
        const isCesSurveyServicePrincipalDisabledError = errorMessage.includes("AADSTS500014");
        if (!silentOnly && !isCesSurveyServicePrincipalDisabledError) {
            showErrorDialog(
                vscode.l10n.t(
                    "Authorization Failed. Please run again to authorize it"
                ),
                vscode.l10n.t("There was a permissions problem with the server")
            );
        }
        oneDSLoggerWrapper.getLogger().traceError(
            VSCODE_EXTENSION_NPS_AUTHENTICATION_FAILED,
            errorMessage,
            safeError
        );
    }

    return accessToken;
}

export async function graphClientAuthentication(
    firstTimeAuth = false
): Promise<string> {
    let accessToken = "";
    try {
        let session = await vscode.authentication.getSession(
            PROVIDER_ID,
            [
                SCOPE_OPTION_CONTACTS_READ,
                SCOPE_OPTION_USERS_READ_BASIC_ALL,
                SCOPE_OPTION_OFFLINE_ACCESS
            ],
            { silent: true }
        );

        if (!session) {
            session = await vscode.authentication.getSession(
                PROVIDER_ID,
                [
                    SCOPE_OPTION_CONTACTS_READ,
                    SCOPE_OPTION_USERS_READ_BASIC_ALL,
                    SCOPE_OPTION_OFFLINE_ACCESS
                ],
                { createIfNone: true }
            );
        }

        accessToken = session?.accessToken ?? "";
        if (!accessToken) {
            throw new Error(ERROR_CONSTANTS.NO_ACCESS_TOKEN);
        }

        if (firstTimeAuth) {
            oneDSLoggerWrapper.getLogger().traceInfo(
                VSCODE_EXTENSION_GRAPH_CLIENT_AUTHENTICATION_COMPLETED,
                { userId: getOIDFromToken(accessToken) }
            );
        }
    } catch (error) {
        const errorMessage = (error as Error)?.message ?? String(error);
        const safeError = error instanceof Error ? error : new Error(errorMessage);
        showErrorDialog(
            vscode.l10n.t(
                "Authorization Failed. Please run again to authorize it"
            ),
            vscode.l10n.t("There was a permissions problem with the server")
        );
        oneDSLoggerWrapper.getLogger().traceError(
            VSCODE_EXTENSION_GRAPH_CLIENT_AUTHENTICATION_FAILED,
            errorMessage,
            safeError
        );
    }

    return accessToken;
}

export function getOIDFromToken(token: string) {
    try {
        const decoded = jwt_decode(token);
        return decoded?.oid ?? "";
    } catch (error) {
        const errorMessage = (error as Error)?.message ?? String(error);
        const safeError = error instanceof Error ? error : new Error(errorMessage);
        oneDSLoggerWrapper.getLogger().traceError(
            VSCODE_EXTENSION_DECODE_JWT_TOKEN_FAILED,
            errorMessage,
            safeError
        );
    }
    return "";
}

export async function powerPlatformAPIAuthentication(
    serviceEndpointStamp: ServiceEndpointCategory,
    firstTimeAuth = false
): Promise<string> {
    let accessToken = "";
    const PPAPI_WEBSITES_ENDPOINT = serviceScopeMapping[serviceEndpointStamp];
    try {
        let session = await vscode.authentication.getSession(
            PROVIDER_ID,
            [PPAPI_WEBSITES_ENDPOINT, SCOPE_OPTION_OFFLINE_ACCESS],
            { silent: true }
        );

        if (!session) {
            session = await vscode.authentication.getSession(
                PROVIDER_ID,
                [PPAPI_WEBSITES_ENDPOINT, SCOPE_OPTION_OFFLINE_ACCESS],
                { createIfNone: true }
            );
        }

        accessToken = session?.accessToken ?? "";
        if (!accessToken) {
            throw new Error(ERROR_CONSTANTS.NO_ACCESS_TOKEN);
        }

        if (firstTimeAuth) {
            oneDSLoggerWrapper.getLogger().traceInfo(
                VSCODE_EXTENSION_PPAPI_WEBSITES_AUTHENTICATION_COMPLETED,
                {
                    userId:
                        session?.account.id.split("/").pop() ??
                        session?.account.id ??
                        "",
                }
            );
        }
    } catch (error) {
        const errorMessage = (error as Error)?.message ?? String(error);
        const safeError = error instanceof Error ? error : new Error(errorMessage);
        showErrorDialog(
            vscode.l10n.t(
                "Authorization Failed. Please run again to authorize it"
            ),
            vscode.l10n.t("There was a permissions problem with the server")
        );
        oneDSLoggerWrapper.getLogger().traceError(
            VSCODE_EXTENSION_PPAPI_WEBSITES_AUTHENTICATION_FAILED,
            errorMessage,
            safeError
        );
    }

    return accessToken;
}

/**
 * Authenticate the user using Microsoft as authentication provider.
 * @param isSilent - If true, the authentication will be done silently without showing a dialog.
 * @returns A promise that resolves when the authentication is complete.
 *
 */
export async function authenticateUserInVSCode(isSilent = false): Promise<void> {
    if (isSilent) {
        await authenticateUserInternal(false);
    } else {
        const isAuthenticated = await authenticateUserInternal(true);
        if (!isAuthenticated) {
            await authenticateUserInternal(false);
        }
    }
}

/**
 * Authenticate the user using the authentication provider.
 * @param createIfNone - If true, an authentication dialog will be shown to user.
 * @returns A promise that resolves to true if authentication is successful, false otherwise.
 */
async function authenticateUserInternal(createIfNone: boolean): Promise<boolean> {
    try {
        const session = await vscode.authentication.getSession(PROVIDER_ID, [SCOPE_OPTION_OFFLINE_ACCESS], { createIfNone: createIfNone });

        if (session) {
            const userId = getOIDFromToken(session.accessToken);
            oneDSLoggerWrapper.getLogger().traceInfo("VSCodeDesktopUserAuthenticationSuccessful", { userId, createIfNone });
            return true;
        }
    } catch (error) {
        const errorMessage = error as Error;
        oneDSLoggerWrapper.getLogger().traceError("VSCodeDesktopUserAuthenticationFailed", errorMessage.message, errorMessage, { createIfNone });
    }
    return false;
}
