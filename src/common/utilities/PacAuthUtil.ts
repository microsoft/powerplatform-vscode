/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as vscode from "vscode";
import { PacWrapper } from "../../client/pac/PacWrapper";
import { SUCCESS } from "../constants";
import { showInputBoxAndGetOrgUrl, showProgressWithNotification } from "./Utils";

export async function createAuthProfileExp(pacWrapper: PacWrapper | undefined) {
    const userOrgUrl = await showInputBoxAndGetOrgUrl();
    if (!userOrgUrl) {
        return;
    }

    if (!pacWrapper) {
        vscode.window.showErrorMessage(vscode.l10n.t("Error creating auth profile for org"));
        return;
    }

    const pacAuthCreateOutput = await showProgressWithNotification(
        vscode.l10n.t('Creating new authentication profile'),
        false,
        async () => { return await pacWrapper?.authCreateNewAuthProfileForOrg(userOrgUrl); }
    );
    if (pacAuthCreateOutput && pacAuthCreateOutput.Status !== SUCCESS) {
        vscode.window.showErrorMessage(vscode.l10n.t("Error creating auth profile for org"));
        return;
    }

    return pacAuthCreateOutput;
}
