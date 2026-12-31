/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { expect } from 'chai';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import { initializeMetadataInlayHints, MetadataInlayHintsProvider } from '../../../power-pages/MetadataInlayHintsProvider';

const createWatcher = () => {
    const created = new vscode.EventEmitter<vscode.Uri>();
    const changed = new vscode.EventEmitter<vscode.Uri>();
    const deleted = new vscode.EventEmitter<vscode.Uri>();
    const watcher: vscode.FileSystemWatcher = {
        ignoreCreateEvents: false, ignoreChangeEvents: false, ignoreDeleteEvents: false,
        onDidCreate: created.event, onDidChange: changed.event, onDidDelete: deleted.event,
        dispose: () => { created.dispose(); changed.dispose(); deleted.dispose(); }
    };
    return { watcher, created, changed, deleted };
};

describe('MetadataInlayHintsProvider', () => {
    const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const all = new vscode.Range(0, 0, 100, 0);
    let root: string;
    let provider: MetadataInlayHintsProvider;
    let sandbox: sinon.SinonSandbox;
    let cancellation: vscode.CancellationTokenSource;
    let sources: ReturnType<typeof createWatcher>;

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-hints-'));
        sandbox = sinon.createSandbox();
        sources = createWatcher();
        sandbox.stub(vscode.workspace, 'createFileSystemWatcher').returns(sources.watcher);
        sandbox.stub(vscode.workspace, 'getWorkspaceFolder').returns({
            uri: vscode.Uri.file(root), name: 'metadata hints', index: 0
        });
        for (const [site, name] of [['one', 'Site one role'], ['two', 'Site two role']]) {
            const directory = path.join(root, site);
            fs.mkdirSync(path.join(directory, 'table-permissions'), { recursive: true });
            fs.writeFileSync(path.join(directory, 'website.yml'), 'adx_name: Site');
            fs.writeFileSync(path.join(directory, 'webrole.yml'), `- adx_name: ${name}\n  adx_webroleid: ${id}`);
            fs.writeFileSync(path.join(directory, 'table-permissions', 'Test.tablepermission.yml'),
                `adx_entitypermission_webrole:\n- ${id}\nadx_scope: 756150003`);
        }
        provider = new MetadataInlayHintsProvider();
        cancellation = new vscode.CancellationTokenSource();
    });

    afterEach(async () => {
        await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
        provider.dispose();
        cancellation.dispose();
        sandbox.restore();
        // Windows may retain editor file handles briefly after closing; async retries let them release.
        await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });

    const open = async (file: string) => vscode.workspace.openTextDocument(vscode.Uri.file(path.join(root, file)));
    const metadataLabel = (hint: vscode.InlayHint): vscode.InlayHintLabelPart => {
        if (typeof hint.label === 'string') {
            throw new Error('Expected separate parts for the separator and metadata label');
        }
        expect(hint.label).to.have.length(2);
        const [separator, label] = hint.label;
        expect(separator.value).to.equal(' \u00b7 ');
        expect(separator.command).to.equal(undefined);
        expect(separator.location).to.equal(undefined);
        expect(hint.paddingLeft).to.equal(true);
        expect(hint.textEdits).to.equal(undefined);
        return label;
    };
    const labels = async (document: vscode.TextDocument) =>
        (await provider.provideInlayHints(document, all, cancellation.token))
            .map(hint => metadataLabel(hint).value);

    it('uses the nearest site, not another site or workspace-wide role definitions', async () => {
        expect(await labels(await open('one/table-permissions/Test.tablepermission.yml'))).to.deep.equal(['Site one role', 'Parent']);
        expect(await labels(await open('two/table-permissions/Test.tablepermission.yml'))).to.deep.equal(['Site two role', 'Parent']);
        fs.writeFileSync(path.join(root, 'outside.yml'), `adx_webroleid: ${id}`);
        expect(await labels(await open('outside.yml'))).to.deep.equal([]);
    });

    it('refreshes for unsaved role edits, disk rename, and deletion without editing metadata', async () => {
        const document = await open('one/table-permissions/Test.tablepermission.yml');
        const original = document.getText();
        const roles = await open('one/webrole.yml');
        await vscode.window.showTextDocument(roles);
        expect(await labels(document)).to.deep.equal(['Site one role', 'Parent']);
        let changes = 0;
        const listener = provider.onDidChangeInlayHints(() => changes++);
        const edit = new vscode.WorkspaceEdit();
        edit.replace(roles.uri, new vscode.Range(roles.positionAt(0), roles.positionAt(roles.getText().length)),
            `- adx_name: Unsaved role\n  adx_webroleid: ${id}`);
        expect(await vscode.workspace.applyEdit(edit)).to.equal(true);
        expect(await labels(document)).to.deep.equal(['Unsaved role', 'Parent']);
        expect(changes).to.be.greaterThan(0);
        await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
        fs.mkdirSync(path.join(root, 'one', 'web-roles'));
        fs.renameSync(path.join(root, 'one', 'webrole.yml'), path.join(root, 'one', 'web-roles', 'Renamed.webrole.yml'));
        sources.created.fire(vscode.Uri.file(path.join(root, 'one', 'web-roles', 'Renamed.webrole.yml')));
        expect(await labels(document)).to.deep.equal(['Site one role', 'Parent']);
        fs.unlinkSync(path.join(root, 'one', 'web-roles', 'Renamed.webrole.yml'));
        sources.deleted.fire(vscode.Uri.file(path.join(root, 'one', 'web-roles', 'Renamed.webrole.yml')));
        expect(await labels(document)).to.deep.equal(['Parent']);
        expect(document.getText()).to.equal(original);
        expect(fs.readFileSync(document.uri.fsPath, 'utf8')).to.equal(original);
        listener.dispose();
    });

    it('returns a non-clickable scope in the requested range and honors cancellation', async () => {
        const document = await open('one/table-permissions/Test.tablepermission.yml');
        const hints = await provider.provideInlayHints(document, new vscode.Range(2, 0, 2, 30), cancellation.token);
        expect(hints).to.have.length(1);
        const scope = metadataLabel(hints[0]);
        expect(scope.value).to.equal('Parent');
        expect(scope.command).to.equal(undefined);
        expect(scope.location).to.equal(undefined);
        cancellation.cancel();
        expect(await labels(document)).to.deep.equal([]);
    });

    it('supports bare and mixed-prefix SPA metadata inside .powerpages-site without labeling unrelated IDs', async () => {
        const site = path.join(root, 'spa', '.powerpages-site');
        fs.mkdirSync(path.join(site, 'web-roles'), { recursive: true });
        fs.mkdirSync(path.join(site, 'table-permissions'));
        fs.writeFileSync(path.join(site, 'website.yml'), 'name: SPA site');
        fs.writeFileSync(path.join(site, 'web-roles', 'Authenticated-Users.webrole.yml'),
            `name: Authenticated Users\nid: ${id}`);
        fs.writeFileSync(path.join(site, 'table-permissions', 'Test.tablepermission.yml'),
            `entitypermission_webrole:\n- ${id}\nscope: 756150004\nid: eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee`);
        const document = await open('spa/.powerpages-site/table-permissions/Test.tablepermission.yml');
        expect(await labels(document)).to.deep.equal(['Authenticated Users', 'Self']);
        fs.writeFileSync(path.join(site, 'webpagerule.yml'), `webpageaccesscontrolrule_webrole:\n- ${id}`);
        expect(await labels(await open('spa/.powerpages-site/webpagerule.yml'))).to.deep.equal(['Authenticated Users']);
        fs.writeFileSync(path.join(site, 'websiteaccess.yml'), `websiteaccess_webrole:\n- ${id}`);
        expect(await labels(await open('spa/.powerpages-site/websiteaccess.yml'))).to.deep.equal(['Authenticated Users']);
        fs.writeFileSync(path.join(site, 'table-permissions', 'Mixed.tablepermission.yml'),
            `adx_entitypermission_webrole:\n- ${id}\nscope: 756150003`);
        expect(await labels(await open('spa/.powerpages-site/table-permissions/Mixed.tablepermission.yml'))).to.deep.equal(['Authenticated Users', 'Parent']);
    });

    it('reuses role lookups and ignores unrelated YAML edits and document closes', async () => {
        const findFiles = sandbox.spy(vscode.workspace, 'findFiles');
        const roleLookups = findFiles.withArgs(sinon.match.has('pattern', '**/*.{yml,yaml}'));
        const document = await open('one/table-permissions/Test.tablepermission.yml');
        expect(await labels(document)).to.deep.equal(['Site one role', 'Parent']);
        expect(await labels(document)).to.deep.equal(['Site one role', 'Parent']);
        expect(roleLookups.callCount).to.equal(1);
        let changes = 0;
        const listener = provider.onDidChangeInlayHints(() => changes++);
        fs.writeFileSync(path.join(root, 'one', 'sitesetting.yml'), 'value: old');
        const unrelated = await open('one/sitesetting.yml');
        await vscode.window.showTextDocument(unrelated);
        const edit = new vscode.WorkspaceEdit();
        edit.replace(unrelated.uri, new vscode.Range(0, 0, 0, 10), 'value: new');
        expect(await vscode.workspace.applyEdit(edit)).to.equal(true);
        await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
        expect(changes).to.equal(0);
        expect(await labels(document)).to.deep.equal(['Site one role', 'Parent']);
        expect(roleLookups.callCount).to.equal(1);
        expect(await labels(unrelated)).to.deep.equal([]);
        fs.writeFileSync(path.join(root, 'one', 'table-permissions', 'Scope.tablepermission.yml'), 'scope: 756150005');
        expect(await labels(await open('one/table-permissions/Scope.tablepermission.yml'))).to.deep.equal(['Custom']);
        expect(roleLookups.callCount).to.equal(1);
        listener.dispose();
    });

    it('links page, parent page, and publishing state GUIDs to their actual local definitions', async () => {
        const homeId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
        const pageId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
        const stateId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
        fs.mkdirSync(path.join(root, 'one', 'web-pages'));
        fs.writeFileSync(path.join(root, 'one', 'web-pages', 'Home.webpage.yml'), `adx_name: Home\r\nadx_webpageid: ${homeId}`);
        fs.writeFileSync(path.join(root, 'one', 'publishingstate.yml'), `- adx_name: Published\n  adx_publishingstateid: ${stateId}`);
        const source = `adx_name: Profile\nadx_webpageid: ${pageId}\nadx_parentpageid: ${homeId}\nadx_publishingstateid: ${stateId}`;
        fs.writeFileSync(path.join(root, 'one', 'web-pages', 'Profile.webpage.yml'), source);
        const document = await open('one/web-pages/Profile.webpage.yml');
        expect(await labels(document)).to.deep.equal(['Profile', 'Home', 'Published']);
        const hints = await provider.provideInlayHints(document, all, cancellation.token);
        const parent = metadataLabel(hints[1]);
        if (!parent.command) {
            throw new Error('The parent page hint has no definition link');
        }
        const command = parent.command;
        const home = vscode.Uri.file(path.join(root, 'one', 'web-pages', 'Home.webpage.yml'));
        const selection = new vscode.Range(0, 10, 0, 10);
        expect(command.command).to.equal('vscode.open');
        const [uri, options] = command.arguments ?? [];
        expect(uri.toString()).to.equal(home.toString());
        expect(options).to.deep.equal({ selection });
        expect(parent.location).to.equal(undefined);
        await vscode.commands.executeCommand(command.command, ...(command.arguments ?? []));
        expect(vscode.window.activeTextEditor?.document.uri.toString()).to.equal(home.toString());
        expect(vscode.window.activeTextEditor?.selection.start).to.deep.equal(selection.start);
        expect(vscode.window.activeTextEditor?.document.getText()).to.contain('adx_name: Home');
        expect(fs.readFileSync(document.uri.fsPath, 'utf8')).to.equal(source);
    });

    it('omits ambiguous definitions and does not index another nested site', async () => {
        const document = await open('one/table-permissions/Test.tablepermission.yml');
        fs.mkdirSync(path.join(root, 'one', 'nested-site'));
        fs.writeFileSync(path.join(root, 'one', 'nested-site', 'website.yml'), 'name: Nested site');
        fs.writeFileSync(path.join(root, 'one', 'nested-site', 'webrole.yml'), `name: Nested role\nid: ${id}`);
        expect(await labels(document)).to.deep.equal(['Site one role', 'Parent']);
        fs.mkdirSync(path.join(root, 'one', 'web-roles'));
        const duplicate = vscode.Uri.file(path.join(root, 'one', 'web-roles', 'Duplicate.webrole.yml'));
        fs.writeFileSync(duplicate.fsPath, `name: Conflicting role\nid: ${id}`);
        sources.created.fire(duplicate);
        expect(await labels(document)).to.deep.equal(['Parent']);
    });
});

describe('Power Pages metadata hint registration', () => {
    const folder: vscode.WorkspaceFolder = { uri: vscode.Uri.file('/metadata-workspace'), name: 'metadata', index: 0 };
    const marker = vscode.Uri.joinPath(folder.uri, 'site', 'website.yml');
    let sandbox: sinon.SinonSandbox;
    let websites: ReturnType<typeof createWatcher>;
    let foldersChanged: vscode.EventEmitter<vscode.WorkspaceFoldersChangeEvent>;
    let subscriptions: vscode.Disposable[];
    let findFiles: sinon.SinonStub;
    let register: sinon.SinonStub;
    let disposed: sinon.SinonSpy;
    let enabled: sinon.SinonStub;
    let settingsChanged: vscode.EventEmitter<vscode.ConfigurationChangeEvent>;
    let folders: readonly vscode.WorkspaceFolder[];
    let spaRoot: string | undefined;
    const settled = async () => new Promise<void>(resolve => setImmediate(resolve));

    beforeEach(() => {
        sandbox = sinon.createSandbox();
        websites = createWatcher();
        foldersChanged = new vscode.EventEmitter<vscode.WorkspaceFoldersChangeEvent>();
        settingsChanged = new vscode.EventEmitter<vscode.ConfigurationChangeEvent>();
        subscriptions = [];
        folders = [folder];
        spaRoot = undefined;
        findFiles = sandbox.stub(vscode.workspace, 'findFiles').resolves([]);
        sandbox.stub(vscode.workspace, 'workspaceFolders').get(() => folders);
        sandbox.stub(vscode.workspace, 'onDidChangeWorkspaceFolders').callsFake(listener => foldersChanged.event(listener));
        sandbox.stub(vscode.workspace, 'onDidChangeConfiguration').callsFake(listener => settingsChanged.event(listener));
        const configuration = { ...vscode.workspace.getConfiguration('powerPlatform.pages') };
        enabled = sandbox.stub(configuration, 'get').callThrough().withArgs('enableMetadataHints', true).returns(true);
        sandbox.stub(vscode.workspace, 'getConfiguration').callThrough().withArgs('powerPlatform.pages').returns(configuration);
        sandbox.stub(vscode.workspace, 'createFileSystemWatcher').callsFake(() => createWatcher().watcher);
        disposed = sandbox.spy();
        register = sandbox.stub(vscode.languages, 'registerInlayHintsProvider')
            .callsFake(() => new vscode.Disposable(disposed));
    });

    afterEach(() => {
        subscriptions.forEach(disposable => disposable.dispose());
        websites.watcher.dispose();
        foldersChanged.dispose();
        settingsChanged.dispose();
        sandbox.restore();
        if (spaRoot) {
            fs.rmSync(spaRoot, { recursive: true, force: true });
        }
    });

    it('registers only after finding a site and disposes when the last site is removed', async () => {
        initializeMetadataInlayHints({ subscriptions }, websites.watcher);
        await settled();
        expect(register.called).to.equal(false);
        findFiles.resolves([marker]);
        websites.created.fire(marker);
        await settled();
        expect(register.callCount).to.equal(1);
        websites.created.fire(marker);
        await settled();
        expect(register.callCount).to.equal(1);
        findFiles.resolves([]);
        foldersChanged.fire({ added: [], removed: [folder] });
        await settled();
        expect(disposed.callCount).to.equal(1);
        findFiles.resolves([marker]);
        websites.created.fire(marker);
        await settled();
        expect(register.callCount).to.equal(2);
        findFiles.resolves([]);
        websites.deleted.fire(marker);
        await settled();
        expect(disposed.callCount).to.equal(2);
    });

    it('does not register from a stale or disposed workspace scan', async () => {
        let completeScan: (files: vscode.Uri[]) => void = () => { throw new Error('Site scan did not start'); };
        const pending = new Promise<vscode.Uri[]>(resolve => { completeScan = resolve; });
        findFiles.onFirstCall().returns(pending);
        initializeMetadataInlayHints({ subscriptions }, websites.watcher);
        websites.deleted.fire(marker);
        await settled();
        completeScan([marker]);
        await settled();
        expect(register.called).to.equal(false);
        let finishDisposedScan: (files: vscode.Uri[]) => void = () => { throw new Error('Site scan did not start'); };
        findFiles.returns(new Promise<vscode.Uri[]>(resolve => { finishDisposedScan = resolve; }));
        websites.created.fire(marker);
        subscriptions.forEach(disposable => disposable.dispose());
        finishDisposedScan([marker]);
        await settled();
        expect(register.called).to.equal(false);
    });

    it('does no site scanning when disabled and applies setting changes without reloading', async () => {
        enabled.returns(false);
        findFiles.resolves([marker]);
        initializeMetadataInlayHints({ subscriptions }, websites.watcher);
        await settled();
        expect(findFiles.called).to.equal(false);
        expect(register.called).to.equal(false);
        const change = () => settingsChanged.fire({
            affectsConfiguration: section => section === 'powerPlatform.pages.enableMetadataHints'
        });
        enabled.returns(true);
        change();
        await settled();
        expect(register.callCount).to.equal(1);
        enabled.returns(false);
        change();
        await settled();
        expect(disposed.callCount).to.equal(1);
        findFiles.resetHistory();
        websites.created.fire(marker);
        await settled();
        expect(findFiles.called).to.equal(false);
        enabled.returns(true);
        change();
        await settled();
        expect(register.callCount).to.equal(2);
    });

    it('discovers a real SPA site under .powerpages-site when its parent application is opened', async () => {
        spaRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-hints-spa-'));
        const metadata = path.join(spaRoot, '.powerpages-site');
        fs.mkdirSync(metadata);
        fs.writeFileSync(path.join(metadata, 'website.yml'), 'name: SPA site');
        folders = [{ uri: vscode.Uri.file(spaRoot), name: 'SPA application', index: 0 }];
        findFiles.restore();
        const registered = new Promise<void>(resolve => {
            register.callsFake(() => {
                resolve();
                return new vscode.Disposable(disposed);
            });
        });
        initializeMetadataInlayHints({ subscriptions }, websites.watcher);
        await registered;
        expect(register.callCount).to.equal(1);
    });
});
