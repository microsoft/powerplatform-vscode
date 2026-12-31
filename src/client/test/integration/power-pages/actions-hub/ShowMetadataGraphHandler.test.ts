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
import { MetadataGraphPanel } from "../../../../../common/metadata-graph/MetadataGraphPanel";
import { ReferenceCodeLensProvider } from "../../../../../common/metadata-graph/ReferenceCodeLensProvider";
import { LocalMetadataGraphSources } from "../../../../power-pages/actions-hub/handlers/metadata-graph/LocalMetadataGraphSource";
import { showMetadataGraph } from "../../../../power-pages/actions-hub/handlers/metadata-graph/ShowMetadataGraphHandler";
import * as TelemetryHelper from "../../../../power-pages/actions-hub/TelemetryHelper";

describe("ShowMetadataGraphHandler", () => {
    let sandbox: sinon.SinonSandbox;
    let folder: string;
    let show: sinon.SinonStub;
    let sources: LocalMetadataGraphSources;

    beforeEach(() => {
        sandbox = sinon.createSandbox();
        folder = fs.mkdtempSync(path.join(os.tmpdir(), "metadata-graph-"));
        sandbox.stub(TelemetryHelper, "traceInfo");
        sandbox.stub(TelemetryHelper, "traceError");
        sandbox.stub(vscode.workspace, "workspaceFolders").value([{ uri: vscode.Uri.file(folder), name: "site", index: 0 }]);
        sources = new LocalMetadataGraphSources();
        show = sandbox.stub(MetadataGraphPanel, "show").resolves();
    });

    afterEach(() => {
        sandbox.restore();
        sources.dispose();
        fs.rmSync(folder, { recursive: true, force: true });
    });

    it("should not read the site until the workspace is trusted", async () => {
        fs.writeFileSync(path.join(folder, "website.yml"), "adx_name: Contoso");
        sandbox.stub(vscode.workspace, "isTrusted").value(false);
        const showWarningMessage = sandbox.stub(vscode.window, "showWarningMessage")
            .callsFake(async (_message, ...actions: unknown[]) => actions[0] as vscode.MessageItem);
        const executeCommand = sandbox.stub(vscode.commands, "executeCommand").resolves();

        await showMetadataGraph(vscode.Uri.file("/extension"), sources)();

        expect(showWarningMessage.calledOnce).to.be.true;
        expect(executeCommand.args).to.deep.equal([["workbench.trust.manage"]]);
        expect(show.called).to.be.false;
    });

    [
        { description: "a standard site", siteFolder: "." },
        { description: "a single-page application site", siteFolder: ".powerpages-site" }
    ].forEach(({ description, siteFolder }) => {
        it(`should show the metadata of ${description}`, async () => {
            fs.mkdirSync(path.join(folder, siteFolder), { recursive: true });
            fs.writeFileSync(path.join(folder, siteFolder, "website.yml"), "adx_websiteid: site\nadx_name: Contoso");
            sandbox.stub(vscode.workspace, "isTrusted").value(true);

            await showMetadataGraph(vscode.Uri.file("/extension"), sources)();
            const { graph } = await show.firstCall.args[1].load();

            expect(graph.siteName).to.equal("Contoso");
        });
    });

    it("should show the number of references above the main content of an item", async () => {
        const write = (file: string, content: string) => {
            fs.mkdirSync(path.join(folder, path.dirname(file)), { recursive: true });
            fs.writeFileSync(path.join(folder, file), content);
        };
        const writeTemplate = (name: string, source: string) => {
            write(`web-templates/${name}/${name}.webtemplate.yml`, `adx_name: ${name}\nadx_webtemplateid: ${name}-id`);
            write(`web-templates/${name}/${name}.webtemplate.source.html`, source);
        };
        write("website.yml", "adx_websiteid: site\nadx_name: Contoso");
        writeTemplate("card", "<p></p>");
        writeTemplate("first", "{% include 'card' %}{% include 'card' %}");
        writeTemplate("second", "{% include 'card' %}{% include 'first' %}");
        write("web-files/app.js", "load('data.json')");
        write("web-files/app.js.webfile.yml", "adx_name: app.js\nadx_partialurl: app.js\nadx_webfileid: app");
        write("web-files/data.json", "{}");
        write("web-files/data.json.webfile.yml", "adx_name: data.json\nadx_partialurl: data.json\nadx_webfileid: data");
        write("sitesetting.yml", "- adx_name: A\n  adx_sitesettingid: a\n- adx_name: B\n  adx_sitesettingid: b");
        sandbox.stub(vscode.workspace, "isTrusted").value(true);
        const provider = new ReferenceCodeLensProvider({
            getSource: () => sources.get(folder), onDidChange: sources.onDidChange, command: "show"
        });

        try {
            const getTitles = async (file: string) =>
                (await provider.provideCodeLenses(await vscode.workspace.openTextDocument(path.join(folder, file)))).map(({ command }) => command?.title);

            expect(await getTitles("web-templates/card/card.webtemplate.source.html")).to.deep.equal(["$(type-hierarchy) Referenced by 2 items"]);
            expect(await getTitles("web-templates/first/first.webtemplate.source.html")).to.deep.equal(["$(type-hierarchy) Referenced by 1 item"]);
            expect(await getTitles("web-templates/second/second.webtemplate.source.html")).to.deep.equal(["$(type-hierarchy) No references found"]);
            expect(await getTitles("web-files/data.json")).to.deep.equal(["$(type-hierarchy) Referenced by 1 item"]);
            expect(await getTitles("web-templates/card/card.webtemplate.yml")).to.deep.equal([]);
            expect(await getTitles("sitesetting.yml")).to.deep.equal([]);
        } finally {
            provider.dispose();
        }
    });
});
