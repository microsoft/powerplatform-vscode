/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as vscode from 'vscode';
import { oneDSLoggerWrapper } from '../../common/OneDSLoggerTelemetry/oneDSLoggerWrapper';
import { ActiveOrgOutput, OrgListOutput, PacOrgListOutput, PacOrgWhoOutput, PacSolutionListOutput, SolutionListing } from '../pac/PacTypes';
import { PacWrapper } from '../pac/PacWrapper';
import { getActiveOrgFromOutput, isActiveEnvironment } from './EnvironmentSelection';
import { isNonEmptyString, isSafeHttpsUrl } from './PanelValidation';

// Tracks genuine EnvOrSolutionTreeItem instances created by EnvAndSolutionTreeView.
// WeakSet.has() checks object identity without triggering property getters or Proxy traps.
const validEnvOrSolutionTreeItems = new WeakSet<EnvOrSolutionTreeItem>();

/**
 * Checks whether an untrusted command argument is a genuine EnvOrSolutionTreeItem created by this view.
 * @param item Candidate argument received by a command handler.
 * @returns True if item is a valid EnvOrSolutionTreeItem instance.
 */
function isValidEnvOrSolutionTreeItem(item: unknown): item is EnvOrSolutionTreeItem {
    return typeof item === 'object' && item !== null && validEnvOrSolutionTreeItems.has(item as EnvOrSolutionTreeItem);
}

/**
 * Type guard distinguishing SolutionListing models from OrgListOutput models.
 * @param model Tree item model.
 * @returns True if model is a SolutionListing.
 */
function isSolutionListing(model: OrgListOutput | SolutionListing): model is SolutionListing {
    return 'SolutionUniqueName' in model;
}

/**
 * Extracts a validated OrgListOutput model from an untrusted command argument.
 * @param item Candidate argument received by an environment command handler.
 * @returns The environment model if valid, otherwise undefined.
 */
function getEnvironmentModel(item: unknown): OrgListOutput | undefined {
    if (!isValidEnvOrSolutionTreeItem(item) || isSolutionListing(item.model)) {
        return undefined;
    }
    return item.model;
}

/**
 * Extracts a validated SolutionListing model from an untrusted command argument.
 * @param item Candidate argument received by a solution command handler.
 * @returns The solution model if valid, otherwise undefined.
 */
function getSolutionModel(item: unknown): SolutionListing | undefined {
    if (!isValidEnvOrSolutionTreeItem(item) || !isSolutionListing(item.model)) {
        return undefined;
    }
    return item.model;
}

/**
 * Writes text to the VS Code clipboard only if the value is a non-empty string.
 * @param value Candidate text to copy.
 */
function copyNonEmptyText(value: unknown): void {
    if (isNonEmptyString(value)) {
        vscode.env.clipboard.writeText(value);
    }
}

export class EnvAndSolutionTreeView implements vscode.TreeDataProvider<EnvOrSolutionTreeItem>, vscode.Disposable {
    private readonly _disposables: vscode.Disposable[] = [];
    private _refreshTimeout?: NodeJS.Timeout;
    private _pickingEnvironment = false;
    private _onDidChangeTreeData: vscode.EventEmitter<EnvOrSolutionTreeItem | undefined | void> = new vscode.EventEmitter<EnvOrSolutionTreeItem | undefined | void>();
    readonly onDidChangeTreeData: vscode.Event<EnvOrSolutionTreeItem | undefined | void> = this._onDidChangeTreeData.event;

    constructor(
        public readonly envDataSource: () => Promise<PacOrgListOutput>,
        public readonly solutionDataSource: (environmentUrl: string) => Promise<PacSolutionListOutput>,
        authChanged: vscode.Event<unknown>,
        pacWrapper: PacWrapper,
        private readonly activeOrgDataSource?: () => Promise<PacOrgWhoOutput>){

        this._disposables.push(...this.registerPanel(pacWrapper),
            authChanged(() => this.refresh()));
    }

    dispose() {
        this._disposables.forEach(d => d.dispose());
    }

    // Some actions like OrgSelect cause changes to the AuthProfile file, which the
    // AuthPanelView is watching.  When the AuthPanel refreshes, this panel also
    // refreshes via the authChanged event passed in at construction time.
    // However, the OS can prevent or limit the number of available file watches, so
    // use a backup refresh on a 200ms delay to ensure the panel is refreshed.
    private delayRefresh(): void {
        if (!this._refreshTimeout) {
            this._refreshTimeout = setTimeout(() => this.refresh(), 200);
        }
    }

    refresh(): void {
        if (this._refreshTimeout) {
            clearTimeout(this._refreshTimeout);
            this._refreshTimeout = undefined;
        }
        this._onDidChangeTreeData.fire();
    }

    public getTreeItem(element: EnvOrSolutionTreeItem): vscode.TreeItem | Thenable<vscode.TreeItem> {
        return element;
    }

    public async getChildren(element?: EnvOrSolutionTreeItem): Promise<EnvOrSolutionTreeItem[]> {
        if (!element) {
            // root
            const [envOutput, activeOrgOutput] = await Promise.all([
                this.envDataSource(),
                this.getActiveOrgOutput()
            ]);
            if (envOutput && envOutput.Status === "Success" && envOutput.Results) {
                const activeOrg = getActiveOrgFromOutput(activeOrgOutput);
                return envOutput.Results.map(item => new EnvOrSolutionTreeItem(item, activeOrg))
            } else {
                return [];
            }
        } else if (!isValidEnvOrSolutionTreeItem(element) || isSolutionListing(element.model)) {
            // element is invalid or is a solution
            return [];
        } else {
            // element is environment
            if (!isSafeHttpsUrl(element.model.EnvironmentUrl)) {
                return [];
            }
            const solutionOutput = await this.solutionDataSource(element.model.EnvironmentUrl);
            if (solutionOutput && solutionOutput.Status === "Success" && solutionOutput.Results) {
                return solutionOutput.Results.map(item => new EnvOrSolutionTreeItem(item))
            } else {
                return [];
            }
        }
    }

    /**
     * A refresh can invalidate the tree handle before VS Code dispatches the command.
     * https://github.com/microsoft/vscode/blob/69047191fc427f2f92828279aae1d90d8eeda7ab/src/vs/workbench/api/common/extHostTreeViews.ts#L518-L520
     * @returns The explicitly chosen URL, never a guess based on a stale label.
     */
    private async pickEnvironmentUrl(): Promise<string | undefined> {
        // Repeated clicks while the list loads must not open competing pickers.
        if (this._pickingEnvironment) {
            return undefined;
        }

        this._pickingEnvironment = true;
        try {
            const output = await this.envDataSource();
            if (output?.Status !== "Success" || !Array.isArray(output.Results)) {
                void vscode.window.showErrorMessage(vscode.l10n.t("Couldn't load environments. Refresh the list and try again."));
                return undefined;
            }

            const choices = output.Results
                .filter(env => isSafeHttpsUrl(env.EnvironmentUrl))
                .map(env => ({ label: env.FriendlyName, detail: env.EnvironmentUrl }));
            if (!choices.length) {
                void vscode.window.showErrorMessage(vscode.l10n.t("No environments are available to select."));
                return undefined;
            }

            const choice = await vscode.window.showQuickPick(choices, {
                placeHolder: vscode.l10n.t("Select an environment"),
                matchOnDetail: true,
            });
            return choice?.detail;
        } finally {
            this._pickingEnvironment = false;
        }
    }

    private registerPanel(pacWrapper: PacWrapper): vscode.Disposable[] {
        return [
            vscode.window.registerTreeDataProvider("pacCLI.envAndSolutionsPanel", this),
            vscode.commands.registerCommand("pacCLI.envAndSolutionsPanel.refresh", () => this.refresh()),
            vscode.commands.registerCommand("pacCLI.envAndSolutionsPanel.copyDisplayName", (item?: unknown) => {
                const model = getEnvironmentModel(item);
                if (!model) {
                    return;
                }
                copyNonEmptyText(model.FriendlyName);
            }),
            vscode.commands.registerCommand("pacCLI.envAndSolutionsPanel.copyEnvironmentId", (item?: unknown) => {
                const model = getEnvironmentModel(item);
                if (!model) {
                    return;
                }
                copyNonEmptyText(model.EnvironmentIdentifier?.Id);
            }),
            vscode.commands.registerCommand("pacCLI.envAndSolutionsPanel.copyEnvironmentUrl", (item?: unknown) => {
                const model = getEnvironmentModel(item);
                if (!model) {
                    return;
                }
                copyNonEmptyText(model.EnvironmentUrl);
            }),
            vscode.commands.registerCommand("pacCLI.envAndSolutionsPanel.selectEnvironment", async (item?: unknown) => {
                try {
                    const url = item === undefined
                        ? await this.pickEnvironmentUrl()
                        : getEnvironmentModel(item)?.EnvironmentUrl;
                    if (!isSafeHttpsUrl(url)) {
                        return;
                    }

                    const result = await pacWrapper.orgSelect(url);
                    if (result?.Status === "Success") {
                        this.delayRefresh();
                        return;
                    }
                } catch (error) {
                    // PAC can reject or return a failure result. Don't expose raw CLI output.
                    const reason = error instanceof Error ? error.name : 'UnknownError';
                    oneDSLoggerWrapper.getLogger()?.traceError('EnvAndSolutionSelectEnvironmentFailed', reason, new Error(reason));
                }
                void vscode.window.showErrorMessage(vscode.l10n.t("Couldn't switch environments. Refresh the list and try again."));
            }),
            vscode.commands.registerCommand("pacCLI.envAndSolutionsPanel.copyOrganizationId", (item?: unknown) => {
                const model = getEnvironmentModel(item);
                if (!model) {
                    return;
                }
                copyNonEmptyText(model.OrganizationId);
            }),
            vscode.commands.registerCommand("pacCLI.envAndSolutionsPanel.copyFriendlyName", (item?: unknown) => {
                const model = getSolutionModel(item);
                if (!model) {
                    return;
                }
                copyNonEmptyText(model.FriendlyName);
            }),
            vscode.commands.registerCommand("pacCLI.envAndSolutionsPanel.copyUniqueName", (item?: unknown) => {
                const model = getSolutionModel(item);
                if (!model) {
                    return;
                }
                copyNonEmptyText(model.SolutionUniqueName);
            }),
            vscode.commands.registerCommand("pacCLI.envAndSolutionsPanel.copyVersionNumber", (item?: unknown) => {
                const model = getSolutionModel(item);
                if (!model) {
                    return;
                }
                copyNonEmptyText(model.VersionNumber);
            })
        ];
    }

    private async getActiveOrgOutput(): Promise<PacOrgWhoOutput | undefined> {
        if (!this.activeOrgDataSource) {
            return undefined;
        }

        try {
            return await this.activeOrgDataSource();
        } catch (error) {
            const exceptionError = error instanceof Error ? error : new Error(String(error));
            oneDSLoggerWrapper.getLogger().traceError('EnvAndSolutionActiveOrgLoadFailed', exceptionError.message, exceptionError);
            return undefined;
        }
    }
}

class EnvOrSolutionTreeItem extends vscode.TreeItem {
    constructor(public readonly model: OrgListOutput | SolutionListing, activeOrg?: ActiveOrgOutput){
        super(EnvOrSolutionTreeItem.createLabel(model), EnvOrSolutionTreeItem.setCollapsibleState(model));
        if ("SolutionUniqueName" in model) {
            this.contextValue = "SOLUTION";
            const solutionType = model.IsManaged
                ? vscode.l10n.t("Managed")
                : vscode.l10n.t("Unmanaged");
            this.tooltip = vscode.l10n.t(
                {
                    message: "Display Name: {0}\nUnique Name: {1}\nVersion: {2}\nType: {3}",
                    args: [model.FriendlyName, model.SolutionUniqueName, model.VersionNumber, solutionType],
                    comment: [
                        "This is a multi-line tooltip",
                        "The {0} represents Solution's Friendly / Display name",
                        "The {1} represents Solution's unique name",
                        "The {2} represents Solution's Version number",
                        "The {3} represents Solution's Type (Managed or Unmanaged), but that test is localized separately."
                    ]
                }
            );
            if (model.IsManaged) {
                this.iconPath = new vscode.ThemeIcon("lock");
            }
        } else {
            this.contextValue = "ENVIRONMENT";
            this.tooltip = vscode.l10n.t(
                {
                    message: "Name: {0}\nURL: {1}\nEnvironment ID: {2}\nOrganization ID: {3}",
                    args: [model.FriendlyName, model.EnvironmentUrl, model.EnvironmentIdentifier?.Id ?? "", model.OrganizationId],
                    comment: [
                        "This is a multi-line tooltip",
                        "The {0} represents Dataverse Environment's Friendly / Display name",
                        "The {1} represents Dataverse Environment's URL",
                        "The {2} represents Dataverse Environment's Environment ID (GUID)",
                        "The {3} represents Dataverse Environment's Organization ID (GUID)"
                    ]
                }
            );
            if (isActiveEnvironment(model, activeOrg)) {
                this.iconPath = new vscode.ThemeIcon("star-full");
            }
        }
        validEnvOrSolutionTreeItems.add(this);
    }

    private static createLabel(model: OrgListOutput | SolutionListing): string {
        if ("SolutionUniqueName" in model){
            return `${model.FriendlyName}, Version: ${model.VersionNumber}`;
        } else {
            return `${model.FriendlyName}`
        }
    }

    private static setCollapsibleState(model: OrgListOutput | SolutionListing): vscode.TreeItemCollapsibleState {
        if ("SolutionUniqueName" in model){
            return vscode.TreeItemCollapsibleState.None;
        }
        return vscode.TreeItemCollapsibleState.Collapsed;
    }
}
