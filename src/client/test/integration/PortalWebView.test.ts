/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { expect } from "chai";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import * as sinon from "sinon";
import * as vscode from "vscode";

describe("Portal Preview", () => {
    const command = 'microsoft-powerapps-portals.preview-show';
    const sandbox = sinon.createSandbox();
    let directory: string;
    let createPanel: sinon.SinonSpy<Parameters<typeof vscode.window.createWebviewPanel>, vscode.WebviewPanel>;

    beforeEach(async () => {
        directory = await fs.mkdtemp(path.join(os.tmpdir(), 'portal-preview-'));
        await fs.mkdir(path.join(directory, 'site', 'web-pages'), { recursive: true });
        await fs.writeFile(path.join(directory, 'site', 'website.yml'), 'adx_name: Test');
        createPanel = sandbox.spy(vscode.window, 'createWebviewPanel');
        sandbox.stub(vscode.window, 'showErrorMessage');
    });

    afterEach(async () => {
        for (const panel of createPanel.returnValues) {
            panel.dispose();
        }
        sandbox.restore();
        // Normalize the temp path too, or a lowercase drive letter in a tab URI leaves it open on Windows.
        // https://code.visualstudio.com/api/references/vscode-api#Uri.fsPath
        const directoryPrefix = vscode.Uri.file(directory).fsPath + path.sep;
        const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab =>
            tab.input instanceof vscode.TabInputText && tab.input.uri.fsPath.startsWith(directoryPrefix)
        );
        await vscode.window.tabGroups.close(tabs);
        // Windows may still be releasing directory handles after the tabs close.
        await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    });

    const openFile = async (file: string, column = vscode.ViewColumn.One) => {
        const filePath = path.join(directory, file);
        await fs.writeFile(filePath, `<h1>${file}</h1>`);
        const document = await vscode.workspace.openTextDocument(filePath);
        await vscode.window.showTextDocument(document, column);
        return document;
    };

    it("offers the title action only for the site page in split editors", async () => {
        const page = await openFile('site/web-pages/Home.copy.html');
        const setContext = sandbox.spy(vscode.commands, 'executeCommand').withArgs('setContext', 'powerpages.previewableFiles');
        await openFile('index.html', vscode.ViewColumn.Two);
        expect(setContext.lastCall.args[2]).to.deep.equal([page.uri]);
    });

    it("does not open a preview for HTML outside the site", async () => {
        await openFile('index.html');
        await vscode.commands.executeCommand(command);
        expect(createPanel.called).to.be.false;
    });

    it("does not preview a non-HTML file in HTML language mode", async () => {
        const document = await openFile('site/template.txt');
        await vscode.languages.setTextDocumentLanguage(document, 'html');
        await vscode.commands.executeCommand(command);
        expect(createPanel.called).to.be.false;
    });

    it("keeps the site page in an open preview when invoked on unrelated HTML", async () => {
        await openFile('site/web-pages/Home.copy.html');
        await vscode.commands.executeCommand(command);
        expect(createPanel.calledOnce).to.be.true;
        const panel = createPanel.firstCall.returnValue;
        expect(panel.webview.html).to.contain('Home.copy.html');

        await openFile('unrelated.html');
        await vscode.commands.executeCommand(command);
        expect(panel.webview.html).to.contain('Home.copy.html');
    });
});
