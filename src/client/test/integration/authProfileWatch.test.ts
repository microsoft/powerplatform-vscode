/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { expect } from "chai";
import os from "os";
import path from "path";
import * as sinon from "sinon";
import * as vscode from "vscode";
import { AuthTreeView, GetAuthProfileWatchPattern } from "../../lib/AuthPanelView";
import { OrgChangeNotifier, orgChangeEventEmitter } from "../../OrgChangeNotifier";
import { PacWrapper } from "../../pac/PacWrapper";
import { ActiveOrgOutput } from "../../pac/PacTypes";
import { SUCCESS } from "../../../common/constants";

describe("Auth profile watcher", () => {
    const home = path.resolve("test-home");
    const localAppData = path.resolve("test-local-app-data");

    beforeEach(() => {
        sinon.stub(process, "env").value({ ...process.env, HOME: home, LOCALAPPDATA: localAppData });
    });

    afterEach(() => {
        sinon.restore();
    });

    for (const { platform, directory } of [
        { platform: "darwin", directory: path.join(home, "Library", "Application Support", "Microsoft", "PowerAppsCli") },
        { platform: "linux", directory: path.join(home, ".local", "share", "Microsoft", "PowerAppsCli") },
        { platform: "win32", directory: path.join(localAppData, "Microsoft", "PowerAppsCli") }
    ] as const) {
        it(`watches the PAC local application data directory on ${platform}`, () => {
            sinon.stub(os, "platform").returns(platform);

            const pattern = GetAuthProfileWatchPattern();

            expect(pattern?.baseUri.fsPath).to.equal(vscode.Uri.file(directory).fsPath);
            expect(pattern?.pattern).to.equal("authprofiles*.json");
        });

        it(`does not register a relative watcher when the base directory is missing on ${platform}`, () => {
            sinon.stub(os, "platform").returns(platform);
            delete process.env.HOME;
            delete process.env.LOCALAPPDATA;

            expect(GetAuthProfileWatchPattern()).to.be.undefined;
        });
    }

    it("does not watch unsupported platforms", () => {
        sinon.stub(os, "platform").returns("freebsd");

        expect(GetAuthProfileWatchPattern()).to.be.undefined;
    });

    for (const event of ["change", "create", "delete"] as const) {
        it(`refreshes the auth panel and publishes the selected org after a macOS profile ${event}`, async () => {
            sinon.stub(os, "platform").returns("darwin");
            const clock = sinon.useFakeTimers();
            const changes = new vscode.EventEmitter<vscode.Uri>();
            const creations = new vscode.EventEmitter<vscode.Uri>();
            const deletions = new vscode.EventEmitter<vscode.Uri>();
            const watcher: vscode.FileSystemWatcher = {
                ignoreCreateEvents: false,
                ignoreChangeEvents: false,
                ignoreDeleteEvents: false,
                onDidChange: changes.event,
                onDidCreate: creations.event,
                onDidDelete: deletions.event,
                dispose: () => {
                    changes.dispose();
                    creations.dispose();
                    deletions.dispose();
                }
            };
            const createWatcher = sinon.stub(vscode.workspace, "createFileSystemWatcher").returns(watcher);
            sinon.stub(vscode.window, "registerTreeDataProvider").returns(new vscode.Disposable(() => undefined));
            sinon.stub(vscode.commands, "registerCommand").returns(new vscode.Disposable(() => undefined));
            sinon.stub(vscode.commands, "executeCommand").resolves();
            const pacWrapper = sinon.createStubInstance(PacWrapper);
            const initialOrg: ActiveOrgOutput = {
                OrgId: "initial-org",
                UniqueName: "initial",
                FriendlyName: "Initial environment",
                OrgUrl: "https://initial.example.com",
                UserEmail: "user@example.com",
                UserId: "test-user",
                EnvironmentId: "initial-environment"
            };
            const selectedOrg: ActiveOrgOutput = {
                ...initialOrg,
                OrgId: "selected-org",
                UniqueName: "selected",
                FriendlyName: "Selected environment",
                OrgUrl: "https://selected.example.com",
                EnvironmentId: "selected-environment"
            };
            pacWrapper.activeOrg.resolves({ Status: SUCCESS, Results: initialOrg, Errors: [], Information: [] });
            const authView = new AuthTreeView(
                async () => ({ Status: SUCCESS, Results: [], Errors: [], Information: [] }),
                pacWrapper
            );
            const refreshed = sinon.spy();
            const orgChanged = sinon.stub(orgChangeEventEmitter, "fire");
            const subscription = authView.onDidChangeTreeData(refreshed);
            const previousNotifier = OrgChangeNotifier["_orgChangeNotifierObj"];
            OrgChangeNotifier["_orgChangeNotifierObj"] = undefined;

            try {
                OrgChangeNotifier.createOrgChangeNotifierInstance(pacWrapper);
                await clock.tickAsync(0);
                orgChanged.resetHistory();
                pacWrapper.activeOrg.resolves({ Status: SUCCESS, Results: selectedOrg, Errors: [], Information: [] });
                const profileDirectory = path.join(home, "Library", "Application Support", "Microsoft", "PowerAppsCli");

                expect(createWatcher.callCount).to.equal(2);
                for (const call of createWatcher.getCalls()) {
                    expect(call.args[0]).to.deep.equal(new vscode.RelativePattern(profileDirectory, "authprofiles*.json"));
                }

                const profileUri = vscode.Uri.file(path.join(profileDirectory, "authprofiles_v2.json"));
                ({ change: changes, create: creations, delete: deletions })[event].fire(profileUri);
                await clock.tickAsync(200);

                expect(pacWrapper.activeOrg.calledTwice).to.be.true;
                expect(orgChanged.calledOnceWithExactly(selectedOrg)).to.be.true;
                expect(refreshed.calledOnce).to.be.true;
            } finally {
                OrgChangeNotifier["_orgChangeNotifierObj"] = previousNotifier;
                subscription.dispose();
                authView.dispose();
                watcher.dispose();
                clock.restore();
            }
        });
    }
});
