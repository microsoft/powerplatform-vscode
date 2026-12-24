/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as vscode from "vscode";
import { GeneratorAcquisition, IGeneratorAcquisitionContext } from "../../lib/GeneratorAcquisition";
import { sendTelemetryEvent, TriggerPoint, UserFileCreateEvent } from "../../../common/OneDSLoggerTelemetry/telemetry/telemetry";
import { createContentSnippet } from "./Contentsnippet";
import { CONTENT_SNIPPET, Tables, WEBFILE } from "./CreateOperationConstants";
import { createPageTemplate } from "./PageTemplate";
import { ensureWorkspaceTrusted, getSelectedWorkspaceFolder } from "./utils/CommonUtils";
import { createWebfile } from "./Webfile";
import { createWebpage } from "./Webpage";
import { createWebTemplate } from "./WebTemplate";
const activeEditor = vscode.window.activeTextEditor;
let generatorInitialization: Promise<void> | undefined;

/**
 * Starts one installation per trusted extension host and registers Create commands on success.
 * @param context Extension lifetime and command subscriptions.
 * @param cliContext Generator storage and notifications.
 * @returns The current initialization, or a completed promise for an untrusted workspace.
 */
export function initializeGenerator(
    context: vscode.ExtensionContext,
    cliContext: IGeneratorAcquisitionContext
): Promise<void> {
    if (!vscode.workspace.isTrusted) {
        return Promise.resolve();
    }
    if (generatorInitialization) {
        return generatorInitialization;
    }

    const generator = new GeneratorAcquisition(cliContext);
    const initialization = generator.ensureInstalled().then(async yoCommandPath => {
        // A disposed activation must not register commands or reset a newer installation.
        if (generatorInitialization !== initialization) {
            return;
        }
        if (!yoCommandPath || !vscode.workspace.isTrusted) {
            generatorInitialization = undefined;
            return;
        }
        registerCreateCommands(context, yoCommandPath);
        await Promise.all([
            vscode.commands.executeCommand("setContext", "powerpages.generatorReady", true),
            vscode.workspace.getConfiguration("powerPlatform").update("generatorInstalled", true, true),
        ]);
    });
    generatorInitialization = initialization;
    context.subscriptions.push(generator, {
        dispose: () => {
            if (generatorInitialization === initialization) {
                generatorInitialization = undefined;
            }
        },
    });
    return initialization;
}

function registerCreateCommands(
    context: vscode.ExtensionContext,
    yoCommandPath: string
) {
    context.subscriptions.push(
        vscode.commands.registerCommand(
            "microsoft-powerapps-portals.contentsnippet",
            async (uri) => {
                if (!ensureWorkspaceTrusted()) {
                    return;
                }
                const triggerPoint = uri ? TriggerPoint.CONTEXT_MENU : TriggerPoint.COMMAND_PALETTE;
                sendTelemetryEvent({ methodName: registerCreateCommands.name, eventName: UserFileCreateEvent, fileEntityType: CONTENT_SNIPPET, triggerPoint: triggerPoint });
                const selectedWorkspaceFolder = await getSelectedWorkspaceFolder(
                    uri,
                    activeEditor,
                );
                await createContentSnippet(
                    context,
                    selectedWorkspaceFolder,
                    yoCommandPath
                );
            }
        ),

        vscode.commands.registerCommand(
            "microsoft-powerapps-portals.webtemplate",
            async (uri) => {
                if (!ensureWorkspaceTrusted()) {
                    return;
                }
                const triggerPoint = uri ? TriggerPoint.CONTEXT_MENU : TriggerPoint.COMMAND_PALETTE;
                sendTelemetryEvent({ methodName: registerCreateCommands.name, eventName: UserFileCreateEvent, fileEntityType: Tables.WEBTEMPLATE, triggerPoint: triggerPoint });
                const selectedWorkspaceFolder = await getSelectedWorkspaceFolder(
                    uri,
                    activeEditor,
                );
                await createWebTemplate(
                    context,
                    selectedWorkspaceFolder,
                    yoCommandPath
                );
            }
        ),

        vscode.commands.registerCommand(
            "microsoft-powerapps-portals.webpage",
            async (uri) => {
                if (!ensureWorkspaceTrusted()) {
                    return;
                }
                const triggerPoint = uri ? TriggerPoint.CONTEXT_MENU : TriggerPoint.COMMAND_PALETTE;
                sendTelemetryEvent({ methodName: registerCreateCommands.name, eventName: UserFileCreateEvent, fileEntityType: Tables.WEBPAGE, triggerPoint: triggerPoint });
                const selectedWorkspaceFolder = await getSelectedWorkspaceFolder(
                    uri,
                    activeEditor,
                );
                await createWebpage(
                    context,
                    selectedWorkspaceFolder,
                    yoCommandPath
                );
            }
        ),

        vscode.commands.registerCommand(
            "microsoft-powerapps-portals.pagetemplate",
            async (uri) => {
                if (!ensureWorkspaceTrusted()) {
                    return;
                }
                const triggerPoint = uri ? TriggerPoint.CONTEXT_MENU : TriggerPoint.COMMAND_PALETTE;
                sendTelemetryEvent({ methodName: registerCreateCommands.name, eventName: UserFileCreateEvent, fileEntityType: Tables.PAGETEMPLATE, triggerPoint: triggerPoint });
                const selectedWorkspaceFolder = await getSelectedWorkspaceFolder(
                    uri,
                    activeEditor,
                );
                await createPageTemplate(
                    context,
                    selectedWorkspaceFolder,
                    yoCommandPath
                );
            }
        ),

        vscode.commands.registerCommand(
            "microsoft-powerapps-portals.webfile",
            async (uri) => {
                if (!ensureWorkspaceTrusted()) {
                    return;
                }
                const triggerPoint = uri ? TriggerPoint.CONTEXT_MENU : TriggerPoint.COMMAND_PALETTE;
                sendTelemetryEvent({ methodName: registerCreateCommands.name, eventName: UserFileCreateEvent, fileEntityType: WEBFILE, triggerPoint: triggerPoint });
                const selectedWorkspaceFolder = await getSelectedWorkspaceFolder(
                    uri,
                    activeEditor,
                );
                await createWebfile(
                    selectedWorkspaceFolder,
                    yoCommandPath
                );
            }
        )
    );
}
