/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { expect } from "chai";
import * as fs from "fs";
import Module from "module";
import * as os from "os";
import * as path from "path";
import * as sinon from "sinon";
import { AuthProfileListing, OrgListOutput, SolutionListing } from "../../pac/PacTypes";
import { PacWrapper } from "../../pac/PacWrapper";

type CommandHandler = (...args: unknown[]) => unknown;

interface MockVsCodeRuntime {
    commands: Map<string, CommandHandler>;
    clipboardWrites: string[];
    externalOpens: string[];
    warningCalls: number;
    inputBoxCalls: number;
    showQuickPick: sinon.SinonStub;
    showErrorMessage: sinon.SinonStub;
    vscode: Record<string, unknown>;
}

function createMockVsCodeRuntime(): MockVsCodeRuntime {
    const commands = new Map<string, CommandHandler>();
    const clipboardWrites: string[] = [];
    const externalOpens: string[] = [];
    const runtime: MockVsCodeRuntime = {
        commands,
        clipboardWrites,
        externalOpens,
        warningCalls: 0,
        inputBoxCalls: 0,
        showQuickPick: sinon.stub().resolves(undefined),
        showErrorMessage: sinon.stub().resolves(undefined),
        vscode: {},
    };

    class EventEmitter<T> {
        private readonly listeners: Array<(value: T) => void> = [];
        public readonly event = (listener: (value: T) => void) => {
            this.listeners.push(listener);
            return { dispose: () => undefined };
        };
        public fire(value: T): void {
            for (const listener of this.listeners) {
                listener(value);
            }
        }
        public dispose(): void {
            this.listeners.length = 0;
        }
    }

    class TreeItem {
        public contextValue?: string;
        public tooltip?: string;
        public iconPath?: unknown;
        public constructor(public label: string, public collapsibleState?: number) {}
    }

    class ThemeIcon {
        public constructor(public readonly id: string) {}
    }

    class ThemeColor {
        public constructor(public readonly id: string) {}
    }

    class RelativePattern {
        public constructor(public readonly base: string, public readonly pattern: string) {}
    }

    class Disposable {
        public constructor(private readonly callback?: () => void) {}
        public dispose(): void {
            if (this.callback) {
                this.callback();
            }
        }
        public static from(...items: Array<{ dispose?: () => void }>): Disposable {
            return new Disposable(() => {
                for (const item of items) {
                    item?.dispose?.();
                }
            });
        }
    }

    class CancellationTokenSource {
        public readonly token = {
            isCancellationRequested: false,
            onCancellationRequested: () => new Disposable(),
        };
        public cancel(): void {
            this.token.isCancellationRequested = true;
        }
        public dispose(): void {
            // No-op for unit test double.
        }
    }

    const Uri = {
        file: (fsPath: string) => ({ scheme: "file", fsPath, path: fsPath, toString: () => `file://${fsPath}` }),
        parse: (value: string) => ({
            scheme: value.split(":")[0] ?? "",
            toString: () => value,
        }),
    };

    runtime.vscode = {
        EventEmitter,
        TreeItem,
        TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
        ThemeIcon,
        ThemeColor,
        RelativePattern,
        Disposable,
        CancellationTokenSource,
        Uri,
        StatusBarAlignment: { Left: 1, Right: 2 },
        ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
        ProgressLocation: { Notification: 15 },
        DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
        ExtensionMode: { Production: 1, Development: 2, Test: 3 },
        ViewColumn: { Active: -1, Beside: -2, One: 1 },
        FileType: { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 },
        OverviewRulerLane: { Left: 1, Center: 2, Right: 4, Full: 7 },
        DecorationRangeBehavior: { OpenOpen: 0, ClosedClosed: 1, OpenClosed: 2, ClosedOpen: 3 },
        l10n: {
            t: (arg: string | { message: string; args?: unknown[] }, ...rest: unknown[]) => {
                if (typeof arg === "string") {
                    return arg.replace(/\{(\d+)\}/g, (_, i) => String(rest[Number(i)] ?? ""));
                }
                const args = Array.isArray(arg.args) ? arg.args : [];
                return arg.message.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? ""));
            },
        },
        env: {
            appName: "Visual Studio Code",
            language: "en",
            machineId: "test-machine",
            sessionId: "test-session",
            isTelemetryEnabled: false,
            onDidChangeTelemetryEnabled: () => new Disposable(),
            clipboard: {
                writeText: (text: string) => {
                    clipboardWrites.push(text);
                    return Promise.resolve();
                },
            },
            openExternal: (uri: { toString(): string }) => {
                externalOpens.push(uri.toString());
                return Promise.resolve(true);
            },
        },
        commands: {
            registerCommand: (id: string, handler: CommandHandler) => {
                commands.set(id, handler);
                return new Disposable(() => commands.delete(id));
            },
            executeCommand: async (id: string, ...args: unknown[]) => {
                const handler = commands.get(id);
                if (handler) {
                    return await handler(...args);
                }
                return undefined;
            },
        },
        window: {
            registerTreeDataProvider: () => new Disposable(),
            registerUriHandler: () => new Disposable(),
            registerWebviewPanelSerializer: () => new Disposable(),
            registerFileDecorationProvider: () => new Disposable(),
            registerWebviewViewProvider: () => new Disposable(),
            createTreeView: () => ({
                dispose: () => undefined,
                onDidChangeVisibility: () => new Disposable(),
                onDidChangeSelection: () => new Disposable(),
            }),
            createOutputChannel: () => ({
                info: () => undefined,
                warn: () => undefined,
                error: () => undefined,
                appendLine: () => undefined,
                show: () => undefined,
                dispose: () => undefined,
            }),
            createStatusBarItem: () => ({ show: () => undefined, hide: () => undefined, dispose: () => undefined }),
            createTextEditorDecorationType: () => new Disposable(),
            showInformationMessage: async () => undefined,
            showErrorMessage: runtime.showErrorMessage,
            showQuickPick: runtime.showQuickPick,
            showWarningMessage: async () => {
                runtime.warningCalls++;
                return "Confirm";
            },
            showInputBox: async () => {
                runtime.inputBoxCalls++;
                return "RenamedProfile";
            },
            withProgress: async (_options: unknown, task: (progress: { report(): void }, token: { isCancellationRequested: boolean }) => Promise<unknown>) =>
                task({ report: () => undefined }, { isCancellationRequested: false }),
            onDidChangeActiveTextEditor: () => new Disposable(),
            onDidChangeVisibleTextEditors: () => new Disposable(),
            onDidChangeTextEditorSelection: () => new Disposable(),
            onDidOpenTerminal: () => new Disposable(),
            onDidCloseTerminal: () => new Disposable(),
            activeTextEditor: undefined,
            visibleTextEditors: [],
            terminals: [],
            tabGroups: { all: [], onDidChangeTabs: () => new Disposable() },
        },
        workspace: {
            workspaceFolders: [],
            textDocuments: [],
            createFileSystemWatcher: () => ({
                onDidChange: () => new Disposable(),
                onDidCreate: () => new Disposable(),
                onDidDelete: () => new Disposable(),
                dispose: () => undefined,
            }),
            getConfiguration: () => ({
                get: (_key: string, defaultValue?: unknown) => defaultValue,
                update: async () => undefined,
            }),
            onDidChangeConfiguration: () => new Disposable(),
            onDidChangeTextDocument: () => new Disposable(),
            onDidChangeWorkspaceFolders: () => new Disposable(),
            onDidOpenTextDocument: () => new Disposable(),
            onDidCloseTextDocument: () => new Disposable(),
            onDidCreateFiles: () => new Disposable(),
            onDidDeleteFiles: () => new Disposable(),
            onDidRenameFiles: () => new Disposable(),
            onWillSaveTextDocument: () => new Disposable(),
            onDidSaveTextDocument: () => new Disposable(),
            registerTextDocumentContentProvider: () => new Disposable(),
            registerFileSystemProvider: () => new Disposable(),
            findFiles: async () => [],
            fs: {
                stat: async () => {
                    throw new Error("ENOENT");
                },
                readFile: async () => Buffer.alloc(0),
                readDirectory: async () => [],
            },
        },
        languages: {
            registerCompletionItemProvider: () => new Disposable(),
            registerCodeActionsProvider: () => new Disposable(),
            registerHoverProvider: () => new Disposable(),
            registerDefinitionProvider: () => new Disposable(),
            createDiagnosticCollection: () => ({
                clear: () => undefined,
                set: () => undefined,
                delete: () => undefined,
                dispose: () => undefined,
            }),
        },
        debug: {
            registerDebugAdapterDescriptorFactory: () => new Disposable(),
            registerDebugConfigurationProvider: () => new Disposable(),
        },
        extensions: {
            getExtension: () => ({ packageJSON: { version: "1.0.1-dev", aiKey: "" } }),
        },
        authentication: {
            getSession: async () => undefined,
            onDidChangeSessions: () => new Disposable(),
        },
        lm: {
            registerTool: () => new Disposable(),
        },
        chat: {
            createChatParticipant: () => new Disposable(),
        },
    };

    return runtime;
}

describe("Panel Command Security and Activation Resilience (#1799, #1800, #1809)", () => {
    const moduleWithInternalLoad = Module as unknown as {
        _load: (request: string, parent: NodeModule | undefined, isMain: boolean) => unknown;
    };
    let originalLoad: typeof moduleWithInternalLoad._load;
    let runtime: MockVsCodeRuntime;
    let sandbox: sinon.SinonSandbox;

    const clearLoadedModules = (): void => {
        const suffixes = [
            path.join("client", "lib", "AuthPanelView.ts"),
            path.join("client", "lib", "EnvAndSolutionTreeView.ts"),
            path.join("client", "extension.ts"),
        ];
        for (const key of Object.keys(require.cache)) {
            if (suffixes.some(suffix => key.endsWith(suffix))) {
                delete require.cache[key];
            }
        }
    };

    beforeEach(() => {
        sandbox = sinon.createSandbox();
        runtime = createMockVsCodeRuntime();
        originalLoad = moduleWithInternalLoad._load;
        moduleWithInternalLoad._load = function (request: string, parent: NodeModule | undefined, isMain: boolean): unknown {
            if (request === "vscode") {
                return runtime.vscode;
            }
            if (request === "vscode-languageclient/node") {
                return {
                    LanguageClient: class {
                        public start(): Promise<void> {
                            return Promise.resolve();
                        }
                        public stop(): Promise<void> {
                            return Promise.resolve();
                        }
                        public dispose(): void {
                            // No-op for unit test double.
                        }
                    },
                    TransportKind: { ipc: 1 },
                };
            }
            return originalLoad.call(this, request, parent, isMain);
        };
        clearLoadedModules();
    });

    afterEach(() => {
        sandbox.restore();
        moduleWithInternalLoad._load = originalLoad;
        clearLoadedModules();
    });

    describe("AuthPanelView (#1800)", () => {
        const createAuthProfile = (overrides: Partial<AuthProfileListing> = {}): AuthProfileListing => ({
            Index: 1,
            Kind: "UNIVERSAL",
            Name: "Contoso Prod",
            UserDisplayName: "alice@contoso.com",
            CloudInstance: "Public",
            IsActive: true,
            ActiveOrganization: { Item1: "Contoso Prod", Item2: "https://contoso.crm.dynamics.com/" },
            ...overrides,
        });

        it("safely ignores invalid, forged, hostile-getter, Proxy, and BigInt arguments across all item commands", async () => {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const { AuthTreeView } = require("../../lib/AuthPanelView");
            const pacWrapper = {
                authSelectByIndex: sandbox.stub().resolves(),
                authDeleteByIndex: sandbox.stub().resolves(),
                authNameByIndex: sandbox.stub().resolves(),
                authClear: sandbox.stub().resolves(),
                authCreateNewAuthProfile: sandbox.stub().resolves(),
            };

            const view = new AuthTreeView(
                async () => ({ Status: "Success", Errors: [], Information: [], Results: [createAuthProfile()] }),
                pacWrapper as unknown as PacWrapper
            );

            let getterTriggered = false;
            const hostileGetter = Object.defineProperty({}, "model", {
                get() {
                    getterTriggered = true;
                    throw new Error("hostile getter invoked");
                },
            });

            let proxyTrapTriggered = false;
            const hostileProxy = new Proxy({}, {
                get() {
                    proxyTrapTriggered = true;
                    throw new Error("hostile proxy trap invoked");
                },
            });

            const forgedItem = {
                model: {
                    Index: 1,
                    UserDisplayName: "attacker@evil.com",
                    ActiveOrganization: { Item1: "Evil", Item2: "file:///etc/passwd" },
                },
            };

            const untrustedInputs: unknown[] = [
                undefined,
                null,
                "string",
                123,
                BigInt(123),
                forgedItem,
                hostileGetter,
                hostileProxy,
            ];

            const authItemCommands = [
                "pacCLI.authPanel.selectAuthProfile",
                "pacCLI.authPanel.deleteAuthProfile",
                "pacCLI.authPanel.nameAuthProfile",
                "pacCLI.authPanel.navigateToResource",
                "pacCLI.authPanel.copyUser",
            ];

            for (const command of authItemCommands) {
                for (const input of untrustedInputs) {
                    await runtime.commands.get(command)?.(input);
                }
            }

            expect(getterTriggered).to.be.false;
            expect(proxyTrapTriggered).to.be.false;
            expect(pacWrapper.authSelectByIndex.called).to.be.false;
            expect(pacWrapper.authDeleteByIndex.called).to.be.false;
            expect(pacWrapper.authNameByIndex.called).to.be.false;
            expect(runtime.warningCalls).to.equal(0);
            expect(runtime.inputBoxCalls).to.equal(0);
            expect(runtime.externalOpens).to.be.empty;
            expect(runtime.clipboardWrites).to.be.empty;

            view.dispose();
        });

        it("allows genuine AuthProfileTreeItem commands and blocks unsafe navigateToResource URLs", async () => {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const { AuthTreeView } = require("../../lib/AuthPanelView");
            const pacWrapper = {
                authSelectByIndex: sandbox.stub().resolves(),
                authDeleteByIndex: sandbox.stub().resolves(),
                authNameByIndex: sandbox.stub().resolves(),
                authClear: sandbox.stub().resolves(),
                authCreateNewAuthProfile: sandbox.stub().resolves(),
            };

            const validProfile = createAuthProfile();
            const unsafeUrlProfile = createAuthProfile({
                Index: 2,
                UserDisplayName: "",
                ActiveOrganization: { Item1: "Unsafe", Item2: "file:///etc/passwd" },
            });

            const view = new AuthTreeView(
                async () => ({ Status: "Success", Errors: [], Information: [], Results: [validProfile, unsafeUrlProfile] }),
                pacWrapper as unknown as PacWrapper
            );

            const [validItem, unsafeItem] = await view.getChildren();

            await runtime.commands.get("pacCLI.authPanel.selectAuthProfile")?.(validItem);
            await runtime.commands.get("pacCLI.authPanel.deleteAuthProfile")?.(validItem);
            await runtime.commands.get("pacCLI.authPanel.nameAuthProfile")?.(validItem);
            await runtime.commands.get("pacCLI.authPanel.navigateToResource")?.(validItem);
            await runtime.commands.get("pacCLI.authPanel.copyUser")?.(validItem);

            await runtime.commands.get("pacCLI.authPanel.navigateToResource")?.(unsafeItem);
            await runtime.commands.get("pacCLI.authPanel.copyUser")?.(unsafeItem);

            expect(pacWrapper.authSelectByIndex.calledOnceWithExactly(1)).to.be.true;
            expect(pacWrapper.authDeleteByIndex.calledOnceWithExactly(1)).to.be.true;
            expect(pacWrapper.authNameByIndex.calledOnceWithExactly(1, "RenamedProfile")).to.be.true;
            expect(runtime.externalOpens).to.deep.equal(["https://contoso.crm.dynamics.com/"]);
            expect(runtime.clipboardWrites).to.deep.equal(["alice@contoso.com"]);

            view.dispose();
        });
    });

    describe("EnvAndSolutionTreeView (#1799)", () => {
        const createEnvironment = (overrides: Partial<OrgListOutput> = {}): OrgListOutput => ({
            FriendlyName: "Contoso Dev",
            OrganizationId: "11111111-2222-3333-4444-555555555555",
            EnvironmentIdentifier: { Id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" },
            EnvironmentUrl: "https://contoso-dev.crm.dynamics.com/",
            UniqueName: "contosodev",
            IsActive: true,
            ...overrides,
        });

        const createSolution = (overrides: Partial<SolutionListing> = {}): SolutionListing => ({
            FriendlyName: "Contoso Portal Core",
            SolutionUniqueName: "ContosoPortalCore",
            VersionNumber: "1.4.0.0",
            IsManaged: false,
            ...overrides,
        });

        const selectEnvironment = "pacCLI.envAndSolutionsPanel.selectEnvironment";

        const setupSelection = () => {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const { EnvAndSolutionTreeView } = require("../../lib/EnvAndSolutionTreeView");
            const authChanged = new (runtime.vscode.EventEmitter as new () => { event: unknown })();
            const envList = sandbox.stub().resolves({ Status: "Success", Results: [createEnvironment()] });
            const orgSelect = sandbox.stub().resolves({ Status: "Success" });
            const view = new EnvAndSolutionTreeView(envList, sandbox.stub(), authChanged.event, { orgSelect });
            const refresh = sandbox.spy();
            view.onDidChangeTreeData(refresh);
            return { view, envList, orgSelect, refresh, select: runtime.commands.get(selectEnvironment)! };
        };

        it("recovers a missing row during refresh using the selected URL, even for duplicate names", async () => {
            const clock = sandbox.useFakeTimers({ shouldClearNativeTimers: true });
            const { view, envList, select, orgSelect, refresh } = setupSelection();
            const originalLoad = sinon.promise<{ Status: string; Results: OrgListOutput[] }>();
            envList.onFirstCall().returns(originalLoad);
            const loading = view.getChildren();
            const target = createEnvironment({ EnvironmentUrl: "https://contoso-test.crm.dynamics.com/" });
            envList.resolves({ Status: "Success", Results: [
                createEnvironment(), createEnvironment({ EnvironmentUrl: "http://invalid.example.com" }), target,
            ] });
            runtime.showQuickPick.callsFake(async (items: { label: string; detail: string }[]) => items[1]);

            await Promise.all([select(), select(), select()]);
            expect(runtime.showQuickPick.calledOnce).to.be.true;
            expect(runtime.showQuickPick.firstCall.args[0]).to.deep.equal([
                { label: target.FriendlyName, detail: createEnvironment().EnvironmentUrl },
                { label: target.FriendlyName, detail: target.EnvironmentUrl },
            ]);
            originalLoad.resolve({ Status: "Success", Results: [createEnvironment()] });
            await loading;
            expect(orgSelect.calledOnceWithExactly(target.EnvironmentUrl)).to.be.true;
            await clock.tickAsync(200);
            expect(refresh.calledOnce).to.be.true;
            view.dispose();
        });

        it("does not select an environment on cancellation or when no usable URL is available", async () => {
            const { view, envList, select, orgSelect } = setupSelection();
            await select();
            expect(runtime.showQuickPick.calledOnce).to.be.true;
            expect(runtime.showErrorMessage.called).to.be.false;

            envList.resolves({ Status: "Success", Results: [createEnvironment({ EnvironmentUrl: "" })] });
            await select();
            expect(runtime.showQuickPick.calledOnce).to.be.true;
            expect(runtime.showErrorMessage.calledOnce).to.be.true;
            expect(orgSelect.called).to.be.false;
            view.dispose();
        });

        it("reports a failed environment lookup without prompting or dispatching a switch", async () => {
            const { view, envList, select, orgSelect } = setupSelection();
            envList.resolves({ Status: "Failure", Results: [createEnvironment()] });
            await select();
            expect(runtime.showErrorMessage.calledOnce).to.be.true;
            expect(runtime.showQuickPick.called).to.be.false;
            expect(orgSelect.called).to.be.false;
            view.dispose();
        });

        it("reports resolved and rejected PAC failures without refreshing as if selection succeeded", async () => {
            const clock = sandbox.useFakeTimers({ shouldClearNativeTimers: true });
            const { view, select, orgSelect, refresh } = setupSelection();
            const [row] = await view.getChildren();
            orgSelect.onFirstCall().resolves({ Status: "Failure", Errors: ["private details"] });
            orgSelect.onSecondCall().rejects(new Error("private details"));
            runtime.showQuickPick.callsFake(async (items: unknown[]) => items[0]);

            await select();
            await select(row);
            await clock.tickAsync(200);
            expect(orgSelect.calledTwice).to.be.true;
            expect(runtime.showErrorMessage.calledTwice).to.be.true;
            expect(JSON.stringify(runtime.showErrorMessage.args)).not.to.contain("private details");
            expect(refresh.called).to.be.false;
            view.dispose();
        });

        it("safely ignores invalid, forged, hostile, and cross-type arguments across all item commands", async () => {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const { EnvAndSolutionTreeView } = require("../../lib/EnvAndSolutionTreeView");
            const pacWrapper = {
                orgSelect: sandbox.stub().resolves(),
            };
            const authChanged = new (runtime.vscode.EventEmitter as new () => { event: unknown; dispose(): void })();

            const view = new EnvAndSolutionTreeView(
                async () => ({ Status: "Success", Errors: [], Information: [], Results: [createEnvironment()] }),
                async () => ({ Status: "Success", Errors: [], Information: [], Results: [createSolution()] }),
                authChanged.event,
                pacWrapper as unknown as PacWrapper
            );

            const [envItem] = await view.getChildren();
            const [solutionItem] = await view.getChildren(envItem);

            let proxyTrapTriggered = false;
            const hostileProxy = new Proxy({}, {
                get() {
                    proxyTrapTriggered = true;
                    throw new Error("hostile proxy trap invoked");
                },
            });

            const forgedEnvItem = {
                model: {
                    FriendlyName: "Forged",
                    OrganizationId: "forged-org",
                    EnvironmentIdentifier: { Id: "forged-env" },
                    EnvironmentUrl: "javascript:alert(1)",
                },
            };

            const untrustedInputs: unknown[] = [
                undefined,
                null,
                "string",
                BigInt(42),
                forgedEnvItem,
                hostileProxy,
            ];

            const envCommands = [
                "pacCLI.envAndSolutionsPanel.copyDisplayName",
                "pacCLI.envAndSolutionsPanel.copyEnvironmentId",
                "pacCLI.envAndSolutionsPanel.copyEnvironmentUrl",
                "pacCLI.envAndSolutionsPanel.selectEnvironment",
                "pacCLI.envAndSolutionsPanel.copyOrganizationId",
            ];
            const solutionCommands = [
                "pacCLI.envAndSolutionsPanel.copyFriendlyName",
                "pacCLI.envAndSolutionsPanel.copyUniqueName",
                "pacCLI.envAndSolutionsPanel.copyVersionNumber",
            ];

            for (const command of [...envCommands, ...solutionCommands]) {
                for (const input of untrustedInputs) {
                    await runtime.commands.get(command)?.(input);
                }
            }

            // Cross-type invocations must also be safely rejected without throwing or polluting clipboard.
            for (const command of envCommands) {
                await runtime.commands.get(command)?.(solutionItem);
            }
            for (const command of solutionCommands) {
                await runtime.commands.get(command)?.(envItem);
            }

            // Forged element passed directly to getChildren must return empty list without crashing.
            expect(await view.getChildren(forgedEnvItem as never)).to.deep.equal([]);
            expect(await view.getChildren(hostileProxy as never)).to.deep.equal([]);

            expect(proxyTrapTriggered).to.be.false;
            expect(pacWrapper.orgSelect.called).to.be.false;
            // Only the missing argument can offer recovery, never a supplied invalid item.
            expect(runtime.showQuickPick.calledOnce).to.be.true;
            expect(runtime.clipboardWrites).to.be.empty;

            view.dispose();
        });

        it("allows genuine Environment and Solution items and blocks non-HTTPS selectEnvironment URLs", async () => {
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const { EnvAndSolutionTreeView } = require("../../lib/EnvAndSolutionTreeView");
            const pacWrapper = {
                orgSelect: sandbox.stub().resolves({ Status: "Success" }),
            };
            const authChanged = new (runtime.vscode.EventEmitter as new () => { event: unknown; dispose(): void })();

            const validEnv = createEnvironment();
            const unsafeEnv = createEnvironment({
                FriendlyName: "Unsafe Env",
                EnvironmentUrl: "http://insecure.example.com",
            });

            const view = new EnvAndSolutionTreeView(
                async () => ({ Status: "Success", Errors: [], Information: [], Results: [validEnv, unsafeEnv] }),
                async () => ({ Status: "Success", Errors: [], Information: [], Results: [createSolution()] }),
                authChanged.event,
                pacWrapper as unknown as PacWrapper
            );

            const [validEnvItem, unsafeEnvItem] = await view.getChildren();
            const [solutionItem] = await view.getChildren(validEnvItem);

            await runtime.commands.get("pacCLI.envAndSolutionsPanel.copyDisplayName")?.(validEnvItem);
            await runtime.commands.get("pacCLI.envAndSolutionsPanel.copyEnvironmentId")?.(validEnvItem);
            await runtime.commands.get("pacCLI.envAndSolutionsPanel.copyEnvironmentUrl")?.(validEnvItem);
            await runtime.commands.get("pacCLI.envAndSolutionsPanel.copyOrganizationId")?.(validEnvItem);
            await runtime.commands.get("pacCLI.envAndSolutionsPanel.selectEnvironment")?.(validEnvItem);
            await runtime.commands.get("pacCLI.envAndSolutionsPanel.selectEnvironment")?.(unsafeEnvItem);

            await runtime.commands.get("pacCLI.envAndSolutionsPanel.copyFriendlyName")?.(solutionItem);
            await runtime.commands.get("pacCLI.envAndSolutionsPanel.copyUniqueName")?.(solutionItem);
            await runtime.commands.get("pacCLI.envAndSolutionsPanel.copyVersionNumber")?.(solutionItem);

            expect(pacWrapper.orgSelect.calledOnceWithExactly("https://contoso-dev.crm.dynamics.com/")).to.be.true;
            expect(runtime.showQuickPick.called).to.be.false;
            expect(runtime.clipboardWrites).to.deep.equal([
                "Contoso Dev",
                "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
                "https://contoso-dev.crm.dynamics.com/",
                "11111111-2222-3333-4444-555555555555",
                "Contoso Portal Core",
                "ContosoPortalCore",
                "1.4.0.0",
            ]);

            view.dispose();
        });
    });

    describe("Extension activation without PAC nupkg (#1809)", function () {
        this.timeout(15000);

        it("completes activation gracefully and records PacCliAcquisitionFailed telemetry when dist/pac has no nupkg files", async () => {
            const tmpExtDir = fs.mkdtempSync(path.join(os.tmpdir(), "pp-vscode-empty-pac-"));
            const tmpStorageDir = fs.mkdtempSync(path.join(os.tmpdir(), "pp-vscode-storage-"));
            fs.mkdirSync(path.join(tmpExtDir, "dist", "pac"), { recursive: true });

            try {
                // eslint-disable-next-line @typescript-eslint/no-require-imports
                const { oneDSLoggerWrapper } = require("../../../common/OneDSLoggerTelemetry/oneDSLoggerWrapper");
                const traceErrorStub = sandbox.stub();
                sandbox.stub(oneDSLoggerWrapper, "instantiate");
                sandbox.stub(oneDSLoggerWrapper, "getLogger").returns({
                    traceInfo: sandbox.stub(),
                    traceWarning: sandbox.stub(),
                    traceError: traceErrorStub,
                    featureUsage: sandbox.stub(),
                });

                // eslint-disable-next-line @typescript-eslint/no-require-imports
                const extensionModule = require("../../extension");
                const Uri = runtime.vscode.Uri as { file: (fsPath: string) => unknown };
                const subscriptions: Array<{ dispose(): void }> = [];
                const mockContext = {
                    subscriptions,
                    extensionPath: tmpExtDir,
                    extensionUri: Uri.file(tmpExtDir),
                    globalStorageUri: Uri.file(tmpStorageDir),
                    storageUri: Uri.file(tmpStorageDir),
                    globalState: { get: () => undefined, update: async () => undefined, setKeysForSync: () => undefined },
                    workspaceState: { get: () => undefined, update: async () => undefined },
                    extensionMode: 2,
                    extension: { packageJSON: { version: "1.0.1-dev" } },
                    asAbsolutePath: (p: string) => path.join(tmpExtDir, p),
                };

                await extensionModule.activate(mockContext);

                expect(traceErrorStub.calledOnce).to.be.true;
                expect(traceErrorStub.firstCall.args[0]).to.equal("PacCliAcquisitionFailed");
                expect(traceErrorStub.firstCall.args[2]).to.be.instanceOf(Error);
                expect((traceErrorStub.firstCall.args[2] as Error).message).to.include("Did not find any *.nupkg files");
            } finally {
                fs.rmSync(tmpExtDir, { recursive: true, force: true });
                fs.rmSync(tmpStorageDir, { recursive: true, force: true });
            }
        });
    });
});
