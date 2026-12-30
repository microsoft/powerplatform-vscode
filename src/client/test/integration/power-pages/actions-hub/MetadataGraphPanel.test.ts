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
import { MetadataGraphWebviewMessage } from "../../../../../common/metadata-graph/metadataGraphModel";
import { IMetadataGraphTelemetry, MetadataGraphPanel } from "../../../../../common/metadata-graph/MetadataGraphPanel";
import { IMetadataGraphLoadResult, MetadataGraphSource } from "../../../../../common/metadata-graph/MetadataGraphSource";

class TestSource extends MetadataGraphSource {
    constructor(
        protected readonly read: () => Promise<IMetadataGraphLoadResult>,
        public readonly getFiles: (recordIds: readonly string[]) => vscode.Uri[] = () => []
    ) {
        super();
    }

    /** Files belong to the record that has their name. */
    protected getRecordIds(file: vscode.Uri): readonly string[] {
        return [path.basename(file.path, path.extname(file.path))];
    }

    public change(): void {
        this.markOutdated();
    }
}

describe("MetadataGraphPanel", () => {
    const extensionUri = vscode.Uri.file("/extension");
    const result: IMetadataGraphLoadResult = {
        graph: {
            siteName: "Contoso",
            nodes: [{ id: "home", type: "webPage", name: "Home", missing: false, canOpen: true }],
            edges: [],
            mentions: [],
            checkedTypes: []
        },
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
    let openEditor: (editor: Pick<vscode.TextEditor, "document"> | undefined) => void;
    const getMessages = (type: string) => postMessage.args.map(([message]) => message).filter(message => message.type === type);
    const createEditor = (file: string) => ({ document: { uri: vscode.Uri.file(file) } as vscode.TextDocument });

    beforeEach(() => {
        sandbox = sinon.createSandbox();
        postMessage = sandbox.stub().resolves(true);
        telemetry = { loaded: sandbox.stub(), failed: sandbox.stub(), fileOpened: sandbox.stub() };
        executeCommand = sandbox.stub(vscode.commands, "executeCommand").resolves();
        sandbox.stub(vscode.window, "activeTextEditor").value(undefined);
        sandbox.stub(vscode.window, "onDidChangeActiveTextEditor").callsFake(listener => {
            openEditor = listener as typeof openEditor;
            return new vscode.Disposable(() => undefined);
        });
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
            viewColumn: vscode.ViewColumn.One,
            visible: true,
            reveal: sandbox.stub(),
            onDidChangeViewState: () => ({ dispose: () => undefined }),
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
        await MetadataGraphPanel.show(extensionUri, new TestSource(async () => result), telemetry);
        await sendMessage({ type: "ready" });

        expect(postMessage.args.map(([message]) => message.type)).to.deep.equal(["loading", "graph", "graph"]);
        expect(telemetry.loaded.firstCall.args[0]).to.include({ nodeCount: "1", edgeCount: "0", missingCount: "0", isPartial: "false" });
        expect(html).to.include("default-src 'none'").and.include("/dist/webview/metadataGraph.js");
    });

    it("should reuse the open panel, and ignore results that arrive after a newer request", async () => {
        let finishFirstLoad: (value: IMetadataGraphLoadResult) => void = () => undefined;
        const firstShow = MetadataGraphPanel.show(
            extensionUri, new TestSource(() => new Promise(resolve => finishFirstLoad = resolve)), telemetry);
        const secondResult = { ...result, graph: { ...result.graph, siteName: "Fabrikam" } };
        await MetadataGraphPanel.show(extensionUri, new TestSource(async () => secondResult), telemetry);
        finishFirstLoad(result);
        await firstShow;

        expect(createPanel.calledOnce).to.be.true;
        expect(postMessage.args.flatMap(([message]) => message.type === "graph" ? [message.graph.siteName] : []))
            .to.deep.equal(["Fabrikam"]);
    });

    it("should show an error that can be retried when loading fails", async () => {
        const load = sandbox.stub().rejects(new Error("offline"));
        await MetadataGraphPanel.show(extensionUri, new TestSource(load), telemetry);
        load.resolves(result);
        await sendMessage({ type: "refresh" });

        expect(postMessage.args.map(([message]) => message.type)).to.deep.equal(["loading", "error", "loading", "graph"]);
        expect(telemetry.failed.firstCall.args[0].message).to.equal("offline");
    });

    it("should open the main file of an item in the column next to the graph, or ask which file to open", async () => {
        const files = ["/site/Home.yml", "/site/Home.html"].map(file => vscode.Uri.file(file));
        const getFiles = sandbox.stub().returns(files);
        const showQuickPick = sandbox.stub(vscode.window, "showQuickPick").callsFake(async items => (await items)[1]);
        await MetadataGraphPanel.show(extensionUri, new TestSource(async () => result, getFiles), telemetry);

        await sendMessage({ type: "openFile", nodeId: "home", shouldChoose: false });
        expect(showQuickPick.called).to.be.false;
        await sendMessage({ type: "openFile", nodeId: "home", shouldChoose: true });
        await sendMessage({ type: "openFile", nodeId: "unknown", shouldChoose: false });

        expect(getFiles.args).to.deep.equal([[["root", "localized"]], [["root", "localized"]]]);
        expect(executeCommand.args).to.deep.equal([
            ["vscode.open", files[1], { viewColumn: vscode.ViewColumn.Two, selection: undefined }],
            ["vscode.open", files[0], { viewColumn: vscode.ViewColumn.Two, selection: undefined }]
        ]);
        expect(telemetry.fileOpened.args).to.deep.equal([[{ type: "webPage" }], [{ type: "webPage" }]]);
    });

    it("should go to the record in a file that lists several", async () => {
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), "metadata-graph-"));
        try {
            const file = path.join(folder, "sitesetting.yml");
            fs.writeFileSync(file, "- adx_name: One\n  adx_sitesettingid: FIRST\n- adx_name: Two\n  adx_sitesettingid: LOCALIZED\n");
            await MetadataGraphPanel.show(extensionUri, new TestSource(async () => result, () => [vscode.Uri.file(file)]), telemetry);

            await sendMessage({ type: "openFile", nodeId: "home", shouldChoose: false });

            expect(executeCommand.firstCall.args[2].selection.start.line).to.equal(2);
        } finally {
            fs.rmSync(folder, { recursive: true, force: true });
        }
    });

    it("should explain when an item has no file", async () => {
        const showInformationMessage = sandbox.stub(vscode.window, "showInformationMessage").resolves();
        await MetadataGraphPanel.show(extensionUri, new TestSource(async () => result), telemetry);

        await sendMessage({ type: "openFile", nodeId: "home", shouldChoose: false });

        expect(showInformationMessage.firstCall.args[0]).to.include("Home");
        expect(executeCommand.called).to.be.false;
    });

    it("should follow the file in the editor once the graph is ready", async () => {
        const source = new TestSource(async () => result);
        sandbox.stub(vscode.window, "activeTextEditor").value(createEditor("/site/root.html"));
        await MetadataGraphPanel.show(extensionUri, source, telemetry);
        expect(getMessages("reveal")).to.deep.equal([]);

        await sendMessage({ type: "ready" });
        openEditor(undefined);
        openEditor(createEditor("/site/unknown.html"));
        openEditor(createEditor("/site/localized.html"));

        const followed = { type: "reveal", nodeId: "home", isRequested: false };
        expect(getMessages("reveal")).to.deep.equal([followed, followed]);
    });

    it("should select an item that people ask for instead of the file in the editor, without loading the site again", async () => {
        const read = sandbox.stub().resolves(result);
        const source = new TestSource(read);
        await source.load();
        await MetadataGraphPanel.show(extensionUri, source, telemetry, vscode.Uri.file("/site/root.html"));
        openEditor(createEditor("/site/unknown.html"));
        await sendMessage({ type: "ready" });
        await MetadataGraphPanel.show(extensionUri, source, telemetry, vscode.Uri.file("/site/root.html"));

        expect(createPanel.firstCall.args[2]).to.equal(vscode.ViewColumn.Beside);
        expect(getMessages("reveal").map(({ isRequested }) => isRequested)).to.deep.equal([true, true]);
        expect(read.callCount).to.equal(2);
    });

    it("should select an item of another site after its graph replaces the current one", async () => {
        await MetadataGraphPanel.show(extensionUri, new TestSource(async () => result), telemetry);
        await sendMessage({ type: "ready" });
        const node = { ...result.graph.nodes[0], id: "other" };
        const source = new TestSource(async () => ({
            graph: { ...result.graph, siteName: "Fabrikam", nodes: [node] }, recordIdsByNodeId: new Map([["other", ["other"]]])
        }));
        await source.load();
        postMessage.resetHistory();

        await MetadataGraphPanel.show(extensionUri, source, telemetry, vscode.Uri.file("/site/other.html"));

        expect(postMessage.args.map(([message]) => message.type)).to.deep.equal(["loading", "graph", "reveal"]);
    });

    it("should read metadata again when it changes while it's loading", async () => {
        const read = sandbox.stub().resolves(result);
        const source = new TestSource(read);
        const show = MetadataGraphPanel.show(extensionUri, source, telemetry);
        source.change();
        await show;
        await source.getCurrent();

        expect(read.callCount).to.equal(2);
        expect(getMessages("graph").map(({ isUpdate }) => isUpdate)).to.deep.equal([undefined, true]);
    });

    it("should read metadata that changed, and keep the graph when that fails", async () => {
        const read = sandbox.stub().resolves(result);
        const source = new TestSource(read);
        await MetadataGraphPanel.show(extensionUri, source, telemetry);
        source.change();
        await source.getCurrent();
        read.rejects(new Error("locked"));
        source.change();
        await source.getCurrent().catch(() => undefined);

        expect(getMessages("graph").map(({ isUpdate }) => isUpdate)).to.deep.equal([undefined, true]);
        expect(getMessages("error")).to.deep.equal([]);
        expect(telemetry.loaded.calledOnce).to.be.true;
    });

    it("should open a reference at its line, and not follow the file that it opens", async () => {
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), "metadata-graph-"));
        try {
            const files = ["home.yml", "home.html"].map(name => vscode.Uri.file(path.join(folder, name)));
            fs.writeFileSync(files[0].fsPath, "adx_name: Home\n");
            fs.writeFileSync(files[1].fsPath, "<p>Added later</p>\n<main>\n  {% include 'Card' %}\n</main>\n");
            const location = { text: "{% include 'Card' %}", line: 1 };
            const card = { ...result.graph.nodes[0], id: "card", name: "Card" };
            const graph = {
                ...result.graph,
                nodes: [...result.graph.nodes, card],
                edges: [
                    { source: "home", target: "card", kind: "content" as const, via: ["include"], location },
                    { source: "card", target: "home", kind: "content" as const, via: ["url"], location: { text: "not there anymore", line: 0 } }
                ]
            };
            const recordIdsByNodeId = new Map([["home", ["home"]], ["card", ["card"]]]);
            await MetadataGraphPanel.show(extensionUri, new TestSource(async () => ({ graph, recordIdsByNodeId }), () => files), telemetry);
            await sendMessage({ type: "ready" });

            await sendMessage({ type: "openReference", source: "home", target: "card" });
            openEditor({ document: { uri: files[1] } as vscode.TextDocument });
            await sendMessage({ type: "openReference", source: "card", target: "home" });
            openEditor({ document: { uri: files[1] } as vscode.TextDocument });
            openEditor(createEditor("/site/card.html"));

            expect(executeCommand.secondCall.args.slice(1)).to.deep.equal([files[1], { viewColumn: vscode.ViewColumn.Two, selection: undefined }]);
            const [command, file, options] = executeCommand.firstCall.args;
            expect([command, file.toString()]).to.deep.equal(["vscode.open", files[1].toString()]);
            expect(options.selection.start).to.deep.include({ line: 2, character: 2 });
            expect(getMessages("reveal").map(({ nodeId }) => nodeId)).to.deep.equal(["card"]);
        } finally {
            fs.rmSync(folder, { recursive: true, force: true });
        }
    });
});
