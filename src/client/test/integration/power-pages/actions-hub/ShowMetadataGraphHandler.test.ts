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
import { showMetadataGraph } from "../../../../power-pages/actions-hub/handlers/metadata-graph/ShowMetadataGraphHandler";
import * as TelemetryHelper from "../../../../power-pages/actions-hub/TelemetryHelper";

describe("ShowMetadataGraphHandler", () => {
    let sandbox: sinon.SinonSandbox;
    let folder: string;
    let show: sinon.SinonStub;

    beforeEach(() => {
        sandbox = sinon.createSandbox();
        folder = fs.mkdtempSync(path.join(os.tmpdir(), "metadata-graph-"));
        sandbox.stub(TelemetryHelper, "traceInfo");
        sandbox.stub(TelemetryHelper, "traceError");
        sandbox.stub(vscode.workspace, "workspaceFolders").value([{ uri: vscode.Uri.file(folder), name: "site", index: 0 }]);
        show = sandbox.stub(MetadataGraphPanel, "show").resolves();
    });

    afterEach(() => {
        sandbox.restore();
        fs.rmSync(folder, { recursive: true, force: true });
    });

    it("should not read the site until the workspace is trusted", async () => {
        fs.writeFileSync(path.join(folder, "website.yml"), "adx_name: Contoso");
        sandbox.stub(vscode.workspace, "isTrusted").value(false);
        const showWarningMessage = sandbox.stub(vscode.window, "showWarningMessage")
            .callsFake(async (_message, ...actions: unknown[]) => actions[0] as vscode.MessageItem);
        const executeCommand = sandbox.stub(vscode.commands, "executeCommand").resolves();

        await showMetadataGraph(vscode.Uri.file("/extension"))();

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

            await showMetadataGraph(vscode.Uri.file("/extension"))();
            const { graph } = await show.firstCall.args[1].load();

            expect(graph.siteName).to.equal("Contoso");
        });
    });
});
