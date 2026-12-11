/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as vscode from 'vscode';
import { PacWrapper } from '../pac/PacWrapper';
import { AuthTreeView } from './AuthPanelView';
import { EnvAndSolutionTreeView } from './EnvAndSolutionTreeView';

/**
 * Registers authentication and environment panels that don't require ECS initialization
 * @param pacWrapper - The PAC wrapper instance
 * @returns Array of disposable objects
 */
export function RegisterBasicPanels(pacWrapper: PacWrapper): vscode.Disposable[] {
    const authPanel = new AuthTreeView(() => pacWrapper.authList(), pacWrapper);
    const envAndSolutionPanel = new EnvAndSolutionTreeView(
        () => pacWrapper.orgList(),
        (environmentUrl) => pacWrapper.solutionListFromEnvironment(environmentUrl),
        authPanel.onDidChangeTreeData,
        pacWrapper,
        () => pacWrapper.activeOrg());

    // Gates the declarative view/title buttons in package.json so they can't be clicked before
    // their commands are registered (above), which on first run is delayed by slow CLI
    // acquisition. Avoids "command 'pacCLI.authPanel.refresh' not found" (issue #1601).
    vscode.commands.executeCommand("setContext", "pacCLI.panelsRegistered", true);

    return [authPanel, envAndSolutionPanel];
}
