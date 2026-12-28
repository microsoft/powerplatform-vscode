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
import { IMetadataGraphLoadResult, IMetadataGraphTelemetry, MetadataGraphPanel } from "../../../../../common/metadata-graph/MetadataGraphPanel";
import { MetadataGraphWebviewMessage } from "../../../../../common/metadata-graph/metadataGraphModel";

describe("MetadataGraphPanel", () => {
    const extensionUri = vscode.Uri.file("/extension");
    const result: IMetadataGraphLoadResult = {
        graph: { siteName: "Contoso", nodes: [{ id: "home", type: "webPage", name: "Home", missing: false, canOpen: true }], edges: [] },
        recordIdsByNodeId: new Map([["home", ["root", "localized"]]])
    };
    let sandbox: sinon.SinonSandbox;
    let createPanel: sinon.SinonStub;
    let postMessage: sinon.SinonStub;
    let executeCommand: sinon.SinonStub;
    let telemetry: sinon.SinonStubbedInstance<IMetadataGraphTelemetry>;
    let html: string;
    let sendMessage: (message: MetadataGraphWebviewMessage) => Promise<void>;
    let close: () => void;

    beforeEach(() => {
        sandbox = sinon.createSandbox();
        postMessage = sandbox.stub().resolves(true);
        telemetry = { loaded: sandbox.stub(), failed: sandbox.stub(), fileOpened: sandbox.stub() };
        executeCommand = sandbox.stub(vscode.commands, "executeCommand").resolves();
        createPanel = sandbox.stub(vscode.window, "createWebviewPanel").returns({
            webview: {
                cspSource: "https://webview",
                asWebviewUri: (uri: vscode.Uri) => uri,
                postMessage,
                onDidReceiveMessage: (listener: typeof sendMessage) => {
                    sendMessage = listener;
                    return { dispose: () => undefined };
                },
                set html(value: string) {
                    html = value;
                }
            },
            viewColumn: vscode.ViewColumn.Two,
            reveal: sandbox.stub(),
            onDidDispose: (listener: typeof close) => {
                close = listener;
                return { dispose: () => undefined };
            }
        } as unknown as vscode.WebviewPanel);
    });

    afterEach(() => {
        close();
        sandbox.restore();
    });

    it("should load the graph, and send it again when the webview is recreated", async () => {
        await MetadataGraphPanel.show(extensionUri, { load: async () => result, getFiles: () => [] }, telemetry);
        await sendMessage({ type: "ready" });

        expect(postMessage.args.map(([message]) => message.type)).to.deep.equal(["loading", "graph", "graph"]);
        expect(telemetry.loaded.firstCall.args[0]).to.include({ nodeCount: "1", edgeCount: "0", missingCount: "0", isPartial: "false" });
        expect(html).to.include("default-src 'none'").and.include("/dist/webview/metadataGraph.js");
    });

    it("should reuse the open panel, and ignore results that arrive after a newer request", async () => {
        let finishFirstLoad: (value: IMetadataGraphLoadResult) => void = () => undefined;
        const firstShow = MetadataGraphPanel.show(
            extensionUri, { load: () => new Promise(resolve => finishFirstLoad = resolve), getFiles: () => [] }, telemetry);
        const secondResult = { ...result, graph: { ...result.graph, siteName: "Fabrikam" } };
        await MetadataGraphPanel.show(extensionUri, { load: async () => secondResult, getFiles: () => [] }, telemetry);
        finishFirstLoad(result);
        await firstShow;

        expect(createPanel.calledOnce).to.be.true;
        expect(postMessage.args.flatMap(([message]) => message.type === "graph" ? [message.graph.siteName] : []))
            .to.deep.equal(["Fabrikam"]);
    });

    it("should show an error that can be retried when loading fails", async () => {
        const load = sandbox.stub().rejects(new Error("offline"));
        await MetadataGraphPanel.show(extensionUri, { load, getFiles: () => [] }, telemetry);
        load.resolves(result);
        await sendMessage({ type: "refresh" });

        expect(postMessage.args.map(([message]) => message.type)).to.deep.equal(["loading", "error", "loading", "graph"]);
        expect(telemetry.failed.firstCall.args[0].message).to.equal("offline");
    });

    it("should open the main file of an item in the column next to the graph, or ask which file to open", async () => {
        const files = ["/site/Home.yml", "/site/Home.html"].map(file => vscode.Uri.file(file));
        const getFiles = sandbox.stub().returns(files);
        const showQuickPick = sandbox.stub(vscode.window, "showQuickPick").callsFake(async items => (await items)[1]);
        await MetadataGraphPanel.show(extensionUri, { load: async () => result, getFiles }, telemetry);

        await sendMessage({ type: "openFile", nodeId: "home", shouldChoose: false });
        expect(showQuickPick.called).to.be.false;
        await sendMessage({ type: "openFile", nodeId: "home", shouldChoose: true });
        await sendMessage({ type: "openFile", nodeId: "unknown", shouldChoose: false });

        expect(getFiles.args).to.deep.equal([[["root", "localized"]], [["root", "localized"]]]);
        expect(executeCommand.args).to.deep.equal([
            ["vscode.open", files[1], { viewColumn: vscode.ViewColumn.Three, selection: undefined }],
            ["vscode.open", files[0], { viewColumn: vscode.ViewColumn.Three, selection: undefined }]
        ]);
        expect(telemetry.fileOpened.args).to.deep.equal([[{ type: "webPage" }], [{ type: "webPage" }]]);
    });

    it("should go to the record in a file that lists several", async () => {
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), "metadata-graph-"));
        try {
            const file = path.join(folder, "sitesetting.yml");
            fs.writeFileSync(file, "- adx_name: One\n  adx_sitesettingid: FIRST\n- adx_name: Two\n  adx_sitesettingid: LOCALIZED\n");
            await MetadataGraphPanel.show(extensionUri, { load: async () => result, getFiles: () => [vscode.Uri.file(file)] }, telemetry);

            await sendMessage({ type: "openFile", nodeId: "home", shouldChoose: false });

            expect(executeCommand.firstCall.args[2].selection.start.line).to.equal(2);
        } finally {
            fs.rmSync(folder, { recursive: true, force: true });
        }
    });

    it("should explain when an item has no file", async () => {
        const showInformationMessage = sandbox.stub(vscode.window, "showInformationMessage").resolves();
        await MetadataGraphPanel.show(extensionUri, { load: async () => result, getFiles: () => [] }, telemetry);

        await sendMessage({ type: "openFile", nodeId: "home", shouldChoose: false });

        expect(showInformationMessage.firstCall.args[0]).to.include("Home");
        expect(executeCommand.called).to.be.false;
    });
});
