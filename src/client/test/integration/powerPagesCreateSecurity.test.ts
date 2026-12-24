/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { expect } from "chai";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as sinon from "sinon";
import * as vscode from "vscode";
import * as telemetry from "../../../common/OneDSLoggerTelemetry/telemetry/telemetry";
import { MultiStepInput } from "../../../common/utilities/MultiStepInput";
import { GeneratorAcquisition } from "../../lib/GeneratorAcquisition";
import { createContentSnippet } from "../../power-pages/create/Contentsnippet";
import { initializeGenerator } from "../../power-pages/create/CreateCommandWrapper";
import { YoSubGenerator } from "../../power-pages/create/CreateOperationConstants";
import { createPageTemplate } from "../../power-pages/create/PageTemplate";
import { createWebTemplate } from "../../power-pages/create/WebTemplate";
import { createWebfile } from "../../power-pages/create/Webfile";
import { createWebpage } from "../../power-pages/create/Webpage";
import * as CommonUtils from "../../power-pages/create/utils/CommonUtils";
import * as YoCommandExecutor from "../../power-pages/create/utils/YoCommandExecutor";

interface IMockSiteIds {
    webpageId?: string;
    pageTemplateId?: string;
    webTemplateId?: string;
}

function createMockPortalSite(ids: IMockSiteIds): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "pp-create-sec-site-"));
    fs.mkdirSync(path.join(root, "page-templates"), { recursive: true });
    fs.mkdirSync(path.join(root, "web-pages", "home"), { recursive: true });
    fs.mkdirSync(path.join(root, "web-templates", "default"), { recursive: true });

    fs.writeFileSync(
        path.join(root, "website.yml"),
        [
            "adx_name: Sample site",
            "adx_websiteid: 5b1f4c9e-1111-4222-8333-444444444444",
        ].join("\n"),
        "utf8"
    );

    const pageTemplateId = ids.pageTemplateId ?? "6c2e5d0f-1111-4222-8333-555555555555";
    fs.writeFileSync(
        path.join(root, "page-templates", "Default.pagetemplate.yml"),
        [
            "adx_name: Default",
            `adx_pagetemplateid: '${pageTemplateId.replace(/'/g, "''")}'`,
            "adx_type: 756150001",
        ].join("\n"),
        "utf8"
    );

    const webpageId = ids.webpageId ?? "8e4a7f2b-1111-4222-8333-777777777777";
    fs.writeFileSync(
        path.join(root, "web-pages", "home", "Home.webpage.yml"),
        [
            "adx_name: Home",
            "adx_partialurl: /",
            `adx_pagetemplateid: '${pageTemplateId.replace(/'/g, "''")}'`,
            "adx_publishingstateid: 7d3f6e1a-1111-4222-8333-666666666666",
            `adx_webpageid: '${webpageId.replace(/'/g, "''")}'`,
        ].join("\n"),
        "utf8"
    );

    const webTemplateId = ids.webTemplateId ?? "9f5b8c3d-1111-4222-8333-888888888888";
    fs.writeFileSync(
        path.join(root, "web-templates", "default", "Default.webtemplate.yml"),
        [
            "adx_name: DefaultWebTemplate",
            `adx_webtemplateid: '${webTemplateId.replace(/'/g, "''")}'`,
        ].join("\n"),
        "utf8"
    );

    return root;
}

describe("Power Pages create commands security", () => {
    let sandbox: sinon.SinonSandbox;
    const tempDirs: string[] = [];

    const mockExtensionContext = {
        subscriptions: [],
    } as unknown as vscode.ExtensionContext;

    beforeEach(() => {
        sandbox = sinon.createSandbox();
    });

    afterEach(() => {
        sandbox.restore();
        while (tempDirs.length > 0) {
            const dir = tempDirs.pop();
            if (dir) {
                fs.rmSync(dir, { recursive: true, force: true });
            }
        }
    });

    it("rejects untrusted adx_webpageid payload in createWebpage before spawning generator", async () => {
        const siteDir = createMockPortalSite({
            webpageId: "8e4a7f2b-1111-4222-8333-777777777777$(id -u > /tmp/EXECUTED-BY-SHELL.txt)",
        });
        tempDirs.push(siteDir);

        sandbox.stub(CommonUtils, "ensureWorkspaceTrusted").returns(true);
        const showErrorStub = sandbox.stub(vscode.window, "showErrorMessage").resolves(undefined);
        const createRecordStub = sandbox.stub(CommonUtils, "createRecord").resolves();
        const execYoStub = sandbox.stub(YoCommandExecutor, "executeYoCommand").resolves({ stdout: "", stderr: "" });
        sandbox.stub(MultiStepInput.prototype, "showInputBox").resolves("probe");
        const quickPickStub = sandbox.stub(MultiStepInput.prototype, "showQuickPick");
        quickPickStub.onFirstCall().resolves({ label: "Default" });
        quickPickStub.onSecondCall().resolves({ label: "Home" });

        await createWebpage(mockExtensionContext, siteDir, "/fake/yo");

        expect(createRecordStub.called).to.be.false;
        expect(execYoStub.called).to.be.false;
        expect(showErrorStub.calledOnce).to.be.true;
        expect(showErrorStub.firstCall.args[0]).to.include("invalid ID");
    });

    it("rejects untrusted adx_pagetemplateid payload in createWebpage before spawning generator", async () => {
        const siteDir = createMockPortalSite({
            pageTemplateId: '6c2e5d0f-1111-4222-8333-555555555555" & echo EXECUTED-BY-CMD> marker.txt & echo "',
        });
        tempDirs.push(siteDir);

        sandbox.stub(CommonUtils, "ensureWorkspaceTrusted").returns(true);
        const showErrorStub = sandbox.stub(vscode.window, "showErrorMessage").resolves(undefined);
        const createRecordStub = sandbox.stub(CommonUtils, "createRecord").resolves();
        const execYoStub = sandbox.stub(YoCommandExecutor, "executeYoCommand").resolves({ stdout: "", stderr: "" });
        sandbox.stub(MultiStepInput.prototype, "showInputBox").resolves("probe");
        const quickPickStub = sandbox.stub(MultiStepInput.prototype, "showQuickPick");
        quickPickStub.onFirstCall().resolves({ label: "Default" });
        quickPickStub.onSecondCall().resolves({ label: "Home" });

        await createWebpage(mockExtensionContext, siteDir, "/fake/yo");

        expect(createRecordStub.called).to.be.false;
        expect(execYoStub.called).to.be.false;
        expect(showErrorStub.calledOnce).to.be.true;
        expect(showErrorStub.firstCall.args[0]).to.include("invalid ID");
    });

    it("rejects untrusted adx_webpageid payload in createWebfile before opening file dialog or spawning generator", async () => {
        const siteDir = createMockPortalSite({
            webpageId: "8e4a7f2b-1111-4222-8333-777777777777$(id -u > /tmp/EXECUTED-BY-SHELL.txt)",
        });
        tempDirs.push(siteDir);

        sandbox.stub(CommonUtils, "ensureWorkspaceTrusted").returns(true);
        const showErrorStub = sandbox.stub(vscode.window, "showErrorMessage").resolves(undefined);
        const openDialogStub = sandbox.stub(vscode.window, "showOpenDialog").resolves([]);
        const execYoStub = sandbox.stub(YoCommandExecutor, "executeYoCommand").resolves({ stdout: "", stderr: "" });
        sandbox.stub(MultiStepInput.prototype, "showQuickPick").resolves({ label: "Home" });

        await createWebfile(siteDir, "/fake/yo");

        expect(openDialogStub.called).to.be.false;
        expect(execYoStub.called).to.be.false;
        expect(showErrorStub.calledOnce).to.be.true;
        expect(showErrorStub.firstCall.args[0]).to.include("invalid ID");
    });

    it("passes each selected web file path to the shell-free generator as one literal argument", async () => {
        const webpageId = "8e4a7f2b-1111-4222-8333-777777777777";
        const siteDir = createMockPortalSite({ webpageId });
        tempDirs.push(siteDir);
        const files = ["R&D's $draft (final).svg", "banner; v2.png"].map(name => vscode.Uri.file(path.join(siteDir, name)));

        sandbox.stub(CommonUtils, "ensureWorkspaceTrusted").returns(true);
        sandbox.stub(MultiStepInput.prototype, "showQuickPick").resolves({ label: "Home" });
        sandbox.stub(vscode.window, "showOpenDialog").resolves([...files]);
        sandbox.stub(vscode.window, "showInformationMessage").resolves(undefined);
        sandbox.stub(telemetry, "sendTelemetryEvent");
        const execYoStub = sandbox.stub(YoCommandExecutor, "executeYoCommand").resolves({ stdout: "", stderr: "" });

        await createWebfile(siteDir, "/fake/yo");

        expect(execYoStub.args).to.have.deep.members(files.map(file => [
            "/fake/yo", [YoSubGenerator.WEBFILE, file.fsPath, webpageId], siteDir,
        ]));
    });

    it("rejects untrusted adx_webtemplateid payload in createPageTemplate before spawning generator", async () => {
        const siteDir = createMockPortalSite({
            webTemplateId: "9f5b8c3d-1111-4222-8333-888888888888$(whoami)",
        });
        tempDirs.push(siteDir);

        sandbox.stub(CommonUtils, "ensureWorkspaceTrusted").returns(true);
        const showErrorStub = sandbox.stub(vscode.window, "showErrorMessage").resolves(undefined);
        const createRecordStub = sandbox.stub(CommonUtils, "createRecord").resolves();
        const execYoStub = sandbox.stub(YoCommandExecutor, "executeYoCommand").resolves({ stdout: "", stderr: "" });
        sandbox.stub(MultiStepInput.prototype, "showInputBox").resolves("NewTemplate");
        sandbox.stub(MultiStepInput.prototype, "showQuickPick").resolves({ label: "DefaultWebTemplate" });

        await createPageTemplate(mockExtensionContext, siteDir, "/fake/yo");

        expect(createRecordStub.called).to.be.false;
        expect(execYoStub.called).to.be.false;
        expect(showErrorStub.calledOnce).to.be.true;
        expect(showErrorStub.firstCall.args[0]).to.include("invalid ID");
    });

    it("blocks all create commands when workspace is untrusted", async () => {
        const siteDir = createMockPortalSite({});
        tempDirs.push(siteDir);

        sandbox.stub(CommonUtils, "ensureWorkspaceTrusted").returns(false);
        const portalContextStub = sandbox.stub(CommonUtils, "getPortalContext");
        const inputBoxStub = sandbox.stub(vscode.window, "showInputBox");
        const execYoStub = sandbox.stub(YoCommandExecutor, "executeYoCommand");

        await createWebpage(mockExtensionContext, siteDir, "/fake/yo");
        await createWebfile(siteDir, "/fake/yo");
        await createPageTemplate(mockExtensionContext, siteDir, "/fake/yo");
        await createWebTemplate(mockExtensionContext, siteDir, "/fake/yo");
        await createContentSnippet(mockExtensionContext, siteDir, "/fake/yo");

        expect(portalContextStub.called).to.be.false;
        expect(inputBoxStub.called).to.be.false;
        expect(execYoStub.called).to.be.false;
    });

    it("does not initialize generator when workspace is untrusted", async () => {
        const isTrustedStub = sandbox.stub(vscode.workspace, "isTrusted").value(false);
        const ensureInstalledStub = sandbox.stub(GeneratorAcquisition.prototype, "ensureInstalled").resolves(null);

        await initializeGenerator(mockExtensionContext, {
            globalStorageLocalPath: os.tmpdir(),
            extensionPath: os.tmpdir(),
            withGeneratorInstallProgress: async () => undefined,
            showInformationMessage: () => undefined,
            showErrorMessage: () => undefined,
        });

        expect(ensureInstalledStub.called).to.be.false;
        isTrustedStub.restore();
    });
});
