/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as vscode from "vscode";
import { EXTENSION_ID, EXTENSION_NAME, SETTINGS_EXPERIMENTAL_STORE_NAME } from "../constants";
import { CUSTOM_TELEMETRY_FOR_POWER_PAGES_SETTING_NAME } from "../OneDSLoggerTelemetry/telemetryConstants";
import { WorkspaceFolder } from "vscode-languageserver";
import { Progress } from "vscode";
import * as os from "os";

export function getNonce() {
    let text = '';
    const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    for (let i = 0; i < 32; i++) {
        text += possible.charAt(Math.floor(Math.random() * possible.length));
    }
    return text;
}

export async function showInputBoxAndGetOrgUrl() {
    return vscode.window.showInputBox({
        placeHolder: vscode.l10n.t("Enter the environment URL"),
        prompt: vscode.l10n.t("Active auth profile is not found or has expired. To create a new auth profile, enter the environment URL."),
        ignoreFocusOut: true
    });
}

export async function showProgressWithNotification<T>(title: string, cancellable: boolean, task: (progress: Progress<{
    message?: string;
    increment?: number;
}>, token: vscode.CancellationToken) => Promise<T>): Promise<T> {
    return await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title: title,
        cancellable: cancellable
    }, async (progress, token) => {
        return await task(progress, token);
    });
}

export function getExtensionVersion(): string {
    const extension = vscode.extensions.getExtension(EXTENSION_ID);
    return extension ? extension.packageJSON.version : "";
}

export function getExtensionType(): string {
    return vscode.env.uiKind === vscode.UIKind.Desktop ? "Desktop" : "Web";
}

export function getOperatingSystem(): string {
    if (getExtensionType() === 'Web') {
        const userAgent = navigator.userAgent;

        if (userAgent.indexOf("Win") !== -1) {
            return "Windows";
        }

        if (userAgent.indexOf("Mac") !== -1) {
            return "macOS";
        }


        if (userAgent.indexOf("Linux") !== -1) {
            return "Linux";
        }

        return "Unknown OS";
    }

    const platform = os.platform();
    switch (platform) {
        case 'win32':
            return 'Windows';
        case 'darwin':
            return 'macOS';
        case 'linux':
            return 'Linux';
        default:
            return 'Unknown OS';
    }
}

export function getOperatingSystemVersion(): string {
    if (getExtensionType() === 'Web') {
        return "";
    }

    return os.release();
}

export function getOperatingSystemLabel(): string {
    if (getExtensionType() === 'Web') {
        return "";
    }

    return os.version();
}

export function isCustomTelemetryEnabled(): boolean {
    const isCustomTelemetryEnabled = vscode.workspace
        .getConfiguration(SETTINGS_EXPERIMENTAL_STORE_NAME)
        .get(CUSTOM_TELEMETRY_FOR_POWER_PAGES_SETTING_NAME);
    return isCustomTelemetryEnabled as boolean;
}

export function getUserAgent(): string {
    const userAgent = "{product}/{product-version} {comment}";

    return userAgent
        .replace("{product}", EXTENSION_NAME)
        .replace("{product-version}", getExtensionVersion())
        .replace("{comment}", "(" + getExtensionType() + '; )');
}

export function getECSOrgLocationValue(clusterName: string, clusterNumber: string): string {
    // Find the position of the identifier in the input string
    const identifierPosition = clusterName.indexOf("il" + clusterNumber);

    // If the identifier is not found, return an empty string
    if (identifierPosition === -1) {
        return '';
    }

    // Calculate the starting position of the substring "SIN" or "SEAS" or "SFR" in the input string
    const startPosition = identifierPosition + clusterNumber.length;

    // Extract the substring "sin" from the input string
    const extractedSubstring = clusterName.substring(startPosition);

    return extractedSubstring;
}

export function getWorkspaceFolders(): WorkspaceFolder[] {
    return vscode.workspace.workspaceFolders?.map(
        (fl) => ({ ...fl, uri: fl.uri.fsPath } as WorkspaceFolder)
    ) || [];
}
