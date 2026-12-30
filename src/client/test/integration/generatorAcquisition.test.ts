/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { expect } from "chai";
import { execFile } from "child_process";
import * as fs from "fs-extra";
import * as os from "os";
import * as path from "path";
import * as sinon from "sinon";
import { promisify } from "util";
import * as vscode from "vscode";
import { PORTAL_YEOMAN_GENERATOR_PACKAGE_NAME } from "../../../common/constants";
import { oneDSLoggerWrapper } from "../../../common/OneDSLoggerTelemetry/oneDSLoggerWrapper";
import { CliAcquisitionContext } from "../../lib/CliAcquisitionContext";
import { GeneratorAcquisition } from "../../lib/GeneratorAcquisition";
import { initializeGenerator } from "../../power-pages/create/CreateCommandWrapper";

describe("Power Pages generator installation", () => {
    const sandbox = sinon.createSandbox();
    const originalPath = process.env.PATH;
    let root: string;
    let storage: string;
    let yo: string;
    let cli: CliAcquisitionContext;
    let showInfo: sinon.SinonStub;
    let showError: sinon.SinonStub;
    let withProgress: sinon.SinonStub;
    let report: sinon.SinonSpy;
    let traceInfo: sinon.SinonStub;
    let traceError: sinon.SinonStub;
    let context: vscode.ExtensionContext;

    beforeEach(async () => {
        root = await fs.mkdtemp(path.join(os.tmpdir(), "pp-generator-"));
        // VS Code normalizes Windows drive letters in fsPath, unlike mkdtemp.
        const globalStorageUri = vscode.Uri.file(root);
        storage = path.join(globalStorageUri.fsPath, "powerpages");
        yo = path.join(storage, "node_modules", ".bin", process.platform === "win32" ? "yo.cmd" : "yo");
        context = {
            subscriptions: [] as vscode.Disposable[],
            globalStorageUri,
            extensionPath: root,
        } as vscode.ExtensionContext;
        cli = new CliAcquisitionContext(context);
        showInfo = sandbox.stub(cli, "showInformationMessage");
        showError = sandbox.stub(cli, "showErrorMessage");
        const cancellation = new vscode.CancellationTokenSource();
        context.subscriptions.push(cancellation);
        report = sandbox.spy();
        withProgress = sandbox.stub(vscode.window, "withProgress").callsFake(
            async (_, task) => task({ report }, cancellation.token)
        );
        traceInfo = sandbox.stub();
        traceError = sandbox.stub();
        sandbox.stub(oneDSLoggerWrapper, "getLogger").returns({
            traceInfo, traceError, traceWarning: sandbox.stub(), featureUsage: sandbox.stub(),
        });
    });

    afterEach(async () => {
        process.env.PATH = originalPath;
        context.subscriptions.forEach(subscription => subscription.dispose());
        sandbox.restore();
        await fs.remove(root);
    });

    const mockNpm = async (script: string, bin = root) => {
        await fs.outputFile(path.join(bin, "install.cjs"), script);
        const windows = process.platform === "win32";
        await fs.writeFile(
            path.join(bin, windows ? "npm.cmd" : "npm"),
            windows ? "@node \"%~dp0install.cjs\" %*\r\n" : "#!/bin/sh\nexec node ../install.cjs \"$@\"\n",
            { mode: 0o755 }
        );
        process.env.PATH = `${bin}${path.delimiter}${originalPath}`;
    };

    const itWindows = process.platform === "win32" ? it : it.skip;
    const installYo = `
        const fs = require("fs");
        fs.mkdirSync("node_modules/.bin", { recursive: true });
        fs.writeFileSync("node_modules/.bin/yo.cmd", "");
    `;

    itWindows("installs with an npm.exe launcher when npm.cmd is not on PATH", async () => {
        // The extension host is Electron. Use a copy of Node as npm.exe so that
        // `npm.exe install` runs the fixture script without a real package install.
        const { stdout } = await promisify(execFile)("node", ["-p", "process.execPath"]);
        await fs.copyFile(stdout.trim(), path.join(root, "npm.exe"));
        await fs.outputFile(path.join(storage, "install"), installYo);
        process.env.PATH = `${root};${process.env.SystemRoot}\\System32`;

        expect(await new GeneratorAcquisition(cli).ensureInstalled()).to.equal(yo);
        expect(showError.called).to.be.false;
    });

    itWindows("uses the npm.cmd on PATH rather than a shim in the install directory", async () => {
        await fs.outputFile(path.join(storage, "npm.cmd"), "@exit /b 99\r\n");
        await mockNpm(installYo, path.join(root, "Node & tools"));

        expect(await new GeneratorAcquisition(cli).ensureInstalled()).to.equal(yo);
        expect(showError.called).to.be.false;
    });

    itWindows("does not install using a workspace npm launcher on PATH", async () => {
        sandbox.stub(vscode.workspace, "getWorkspaceFolder").returns({ uri: vscode.Uri.file(root), name: "site", index: 0 });
        await fs.writeFile(path.join(root, "npm.cmd"), "@exit /b 99\r\n");
        process.env.PATH = `${root};${process.env.SystemRoot}\\System32`;

        expect(await new GeneratorAcquisition(cli).ensureInstalled()).to.be.null;
        expect(showError.firstCall.args[0]).to.include("install npm");
        expect(withProgress.called).to.be.false;
    });

    it("lets the extension host respond to npm before installation finishes and reuses the installed generator", async () => {
        // A synchronous install cannot acknowledge the child until it exits. Bound the wait
        // in the child so a regression fails rather than hanging the extension host.
        await mockNpm(`
            const fs = require('fs');
            if (process.argv[2] !== 'install') process.exit(2);
            fs.writeFileSync('started', '');
            setTimeout(() => process.exit(1), 3000);
            setInterval(() => {
                if (!fs.existsSync('ack')) return;
                fs.mkdirSync('node_modules/.bin', { recursive: true });
                fs.writeFileSync('node_modules/.bin/${path.basename(yo)}', '');
                process.exit(0);
            }, 10);
        `);
        const generator = new GeneratorAcquisition(cli);
        const timer = setInterval(() => {
            if (fs.existsSync(path.join(storage, "started"))) {
                fs.writeFileSync(path.join(storage, "ack"), "");
            }
        }, 10);
        try {
            expect(await generator.ensureInstalled()).to.equal(yo);
            expect(await generator.ensureInstalled()).to.equal(yo);
            expect(withProgress.calledOnce).to.be.true;
            expect(report.secondCall.args[0]).to.deep.equal({ message: "Verifying the Power Pages generator installation..." });
            expect(showInfo.calledOnce).to.be.true;
            sinon.assert.callOrder(report, showInfo);
            expect(traceInfo.calledOnceWith("PowerPagesGeneratorInstallComplete")).to.be.true;
            expect(showError.called).to.be.false;
        } finally {
            clearInterval(timer);
        }
    });

    it("reports a failed upgrade without accepting stale yo or caching the failed version", async () => {
        const previous = { dependencies: { [PORTAL_YEOMAN_GENERATOR_PACKAGE_NAME]: "0.9.0" } };
        const manifest = path.join(storage, "package.json");
        await fs.outputFile(yo, "");
        await fs.writeJson(manifest, previous);
        await mockNpm("console.error('npm ERR! unavailable'); process.exitCode = 9;");

        expect(await new GeneratorAcquisition(cli).ensureInstalled()).to.be.null;
        expect(showError.calledOnce).to.be.true;
        expect(showError.firstCall.args[0]).to.include("9").and.include("npm ERR! unavailable");
        expect(report.calledOnce).to.be.true;
        expect(showInfo.called).to.be.false;
        expect(traceInfo.called).to.be.false;
        expect(traceError.calledOnceWith("PowerPagesGeneratorInstallComplete", "NpmExitCode9")).to.be.true;
        expect(JSON.stringify(traceError.firstCall.args)).not.to.include("npm ERR! unavailable");
        expect(await fs.readJson(manifest)).to.deep.equal(previous);
    });

    it("does not signal readiness when npm exits successfully without installing yo", async () => {
        await mockNpm("process.exit(0);");
        expect(await new GeneratorAcquisition(cli).ensureInstalled()).to.be.null;
        expect(showError.calledOnce).to.be.true;
        expect(traceInfo.called).to.be.false;
        expect(await fs.pathExists(path.join(storage, "package.json"))).to.be.false;
    });

    it("keeps the npm installation guidance when npm is missing", async () => {
        process.env.PATH = root;
        expect(await new GeneratorAcquisition(cli).ensureInstalled()).to.be.null;
        expect(showError.firstCall.args[0]).to.include("install npm");
        expect(withProgress.called).to.be.false;
        expect(showInfo.called).to.be.false;
        expect(await fs.pathExists(path.join(storage, "package.json"))).to.be.false;
    });

    describe("Create command registration", () => {
        let register: sinon.SinonStub;
        let setContext: sinon.SinonStub;
        let update: sinon.SinonStub;
        let install: sinon.SinonStub;

        beforeEach(() => {
            sandbox.stub(vscode.workspace, "isTrusted").value(true);
            register = sandbox.stub(vscode.commands, "registerCommand").callsFake(() => new vscode.Disposable(() => undefined));
            setContext = sandbox.stub(vscode.commands, "executeCommand").resolves();
            update = sandbox.stub().resolves();
            const configuration = vscode.workspace.getConfiguration("powerPlatform");
            sandbox.stub(vscode.workspace, "getConfiguration").returns({ ...configuration, update });
            install = sandbox.stub(GeneratorAcquisition.prototype, "ensureInstalled");
        });

        it("shares pending setup and enables the five commands only once after success", async () => {
            let finish!: (value: string) => void;
            install.returns(new Promise<string>(resolve => { finish = resolve; }));
            const pending = initializeGenerator(context, cli);
            expect(initializeGenerator(context, cli)).to.equal(pending);
            expect(register.called).to.be.false;
            expect(setContext.called).to.be.false;
            expect(update.called).to.be.false;

            finish(yo);
            await pending;
            await initializeGenerator(context, cli);
            expect(install.calledOnce).to.be.true;
            expect(register.callCount).to.equal(5);
            expect(setContext.calledOnceWithExactly("setContext", "powerpages.generatorReady", true)).to.be.true;
            expect(update.calledOnceWithExactly("generatorInstalled", true, true)).to.be.true;
        });

        it("allows a retry after failure without registering commands for a disposed activation", async () => {
            install.onFirstCall().resolves(null);
            install.onSecondCall().resolves(yo);
            await initializeGenerator(context, cli);
            const pending = initializeGenerator(context, cli);
            context.subscriptions.splice(0).forEach(subscription => subscription.dispose());
            await pending;
            expect(install.calledTwice).to.be.true;
            expect(register.called).to.be.false;
            expect(setContext.called).to.be.false;
            expect(update.called).to.be.false;
        });
    });
});
