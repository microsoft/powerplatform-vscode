/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as vscode from "vscode";

/**
 * Checks that people trust the workspace before the extension reads the site in it. Offers to manage trust if they don't.
 * @returns True when the workspace is trusted.
 */
export async function checkWorkspaceTrust(): Promise<boolean> {
    if (vscode.workspace.isTrusted) {
        return true;
    }
    const manageTrust = vscode.l10n.t("Manage workspace trust");
    const selection = await vscode.window.showWarningMessage(
        vscode.l10n.t("Trust this workspace before opening the site metadata graph."), manageTrust);
    if (selection === manageTrust) {
        await vscode.commands.executeCommand("workbench.trust.manage");
    }
    return false;
}
