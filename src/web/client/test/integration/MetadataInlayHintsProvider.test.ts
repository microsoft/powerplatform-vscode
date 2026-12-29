/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { expect } from 'chai';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import { PORTALS_URI_SCHEME } from '../../../../common/constants';
import {
    initializeMetadataInlayHints,
    MetadataInlayHintsProvider
} from '../../../../common/power-pages/MetadataInlayHintsProvider';

class InMemoryFileSystem implements vscode.FileSystemProvider {
    private readonly changed = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
    public readonly onDidChangeFile = this.changed.event;
    private readonly files = new Map<string, Uint8Array>();
    private readonly encoder = new TextEncoder();

    public writeText(uri: vscode.Uri, content: string): void {
        this.files.set(this.key(uri), this.encoder.encode(content));
    }

    public deletePath(uri: vscode.Uri): void {
        this.files.delete(this.key(uri));
    }

    public watch(): vscode.Disposable {
        return new vscode.Disposable(() => undefined);
    }

    public stat(uri: vscode.Uri): vscode.FileStat {
        const key = this.key(uri);
        const content = this.files.get(key);
        if (content) {
            return { type: vscode.FileType.File, ctime: 0, mtime: 0, size: content.byteLength };
        }
        const prefix = key === '/' ? '/' : `${key}/`;
        for (const candidate of this.files.keys()) {
            if (candidate.startsWith(prefix)) {
                return { type: vscode.FileType.Directory, ctime: 0, mtime: 0, size: 0 };
            }
        }
        throw vscode.FileSystemError.FileNotFound(uri);
    }

    public readDirectory(uri: vscode.Uri): [string, vscode.FileType][] {
        const key = this.key(uri);
        const prefix = key === '/' ? '/' : `${key}/`;
        const entries = new Map<string, vscode.FileType>();
        for (const candidate of this.files.keys()) {
            if (!candidate.startsWith(prefix)) {
                continue;
            }
            const rest = candidate.slice(prefix.length);
            if (!rest) {
                continue;
            }
            const slash = rest.indexOf('/');
            if (slash === -1) {
                entries.set(rest, vscode.FileType.File);
            } else {
                entries.set(rest.slice(0, slash), vscode.FileType.Directory);
            }
        }
        if (!entries.size && key !== '/') {
            throw vscode.FileSystemError.FileNotFound(uri);
        }
        return [...entries.entries()];
    }

    public readFile(uri: vscode.Uri): Uint8Array {
        const content = this.files.get(this.key(uri));
        if (!content) {
            throw vscode.FileSystemError.FileNotFound(uri);
        }
        return content;
    }

    public createDirectory(): void {
        // Not needed for read-only metadata hint tests.
    }

    public writeFile(uri: vscode.Uri, content: Uint8Array): void {
        this.files.set(this.key(uri), content);
    }

    public delete(uri: vscode.Uri): void {
        this.files.delete(this.key(uri));
    }

    public rename(oldUri: vscode.Uri, newUri: vscode.Uri): void {
        const content = this.files.get(this.key(oldUri));
        if (!content) {
            throw vscode.FileSystemError.FileNotFound(oldUri);
        }
        this.files.delete(this.key(oldUri));
        this.files.set(this.key(newUri), content);
    }

    private key(uri: vscode.Uri): string {
        const normalized = uri.path || '/';
        return normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
    }
}

const createWatcher = () => {
    const created = new vscode.EventEmitter<vscode.Uri>();
    const changed = new vscode.EventEmitter<vscode.Uri>();
    const deleted = new vscode.EventEmitter<vscode.Uri>();
    const watcher: vscode.FileSystemWatcher = {
        ignoreCreateEvents: false,
        ignoreChangeEvents: false,
        ignoreDeleteEvents: false,
        onDidCreate: created.event,
        onDidChange: changed.event,
        onDidDelete: deleted.event,
        dispose: () => {
            created.dispose();
            changed.dispose();
            deleted.dispose();
        }
    };
    return { watcher, created, changed, deleted };
};

describe('MetadataInlayHintsProvider on virtual and web workspaces', () => {
    const scheme = 'pp-web-metadata-test';
    const rootUri = vscode.Uri.parse(`${scheme}://github/contoso/portal-repo`);
    const roleId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const all = new vscode.Range(0, 0, 100, 0);
    let memFs: InMemoryFileSystem;
    let fsRegistration: vscode.Disposable;
    let provider: MetadataInlayHintsProvider;
    let sandbox: sinon.SinonSandbox;
    let cancellation: vscode.CancellationTokenSource;

    const uri = (relativePath: string) => vscode.Uri.joinPath(rootUri, relativePath);

    beforeEach(() => {
        sandbox = sinon.createSandbox();
        memFs = new InMemoryFileSystem();
        fsRegistration = vscode.workspace.registerFileSystemProvider(scheme, memFs, { isCaseSensitive: true });
        sandbox.stub(vscode.workspace, 'createFileSystemWatcher').callsFake(() => createWatcher().watcher);
        sandbox.stub(vscode.workspace, 'getWorkspaceFolder').callsFake(target =>
            target.scheme === scheme
                ? { uri: rootUri, name: 'portal-repo', index: 0 }
                : target.scheme === PORTALS_URI_SCHEME
                    ? { uri: vscode.Uri.parse(`${PORTALS_URI_SCHEME}://site/`), name: 'portals', index: 1 }
                    : undefined);
        // Simulate a web/virtual workspace without a FileSearchProvider.
        sandbox.stub(vscode.workspace, 'findFiles').resolves([]);

        memFs.writeText(uri('site/website.yml'), 'adx_name: Contoso Portal');
        memFs.writeText(uri('site/web-roles/Authenticated.webrole.yml'),
            `adx_name: Authenticated Users\nadx_webroleid: ${roleId}`);
        memFs.writeText(uri('site/table-permissions/Test.tablepermission.yml'),
            `adx_entitypermission_webrole:\n- ${roleId}\nadx_scope: 756150002`);

        provider = new MetadataInlayHintsProvider();
        cancellation = new vscode.CancellationTokenSource();
    });

    afterEach(async () => {
        await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
        provider.dispose();
        cancellation.dispose();
        fsRegistration.dispose();
        sandbox.restore();
    });

    it('resolves hints and definition links on virtual URIs when findFiles returns empty', async () => {
        const document = await vscode.workspace.openTextDocument(uri('site/table-permissions/Test.tablepermission.yml'));
        const hints = await provider.provideInlayHints(document, all, cancellation.token);

        const labels = hints.map(hint =>
            typeof hint.label === 'string' ? hint.label : hint.label.map(part => part.value).join(''));
        expect(labels).to.deep.equal(['Authenticated Users', 'Account']);

        const parts = hints[0].label;
        if (typeof parts === 'string' || !parts[0].command) {
            throw new Error('Expected a definition link command on the role inlay hint');
        }
        expect(parts[0].command.command).to.equal('vscode.open');
        const roleUri = uri('site/web-roles/Authenticated.webrole.yml');
        const [targetUri, options] = parts[0].command.arguments ?? [];
        expect(targetUri.toString()).to.equal(roleUri.toString());
        expect(options).to.deep.equal({ selection: new vscode.Range(0, 10, 0, 10) });

        await vscode.commands.executeCommand(parts[0].command.command, ...(parts[0].command.arguments ?? []));
        expect(vscode.window.activeTextEditor?.document.uri.toString()).to.equal(roleUri.toString());
        expect(vscode.window.activeTextEditor?.selection.start).to.deep.equal(new vscode.Position(0, 10));
    });

    it('excludes nested sites and ignored directories during readDirectory fallback', async () => {
        memFs.writeText(uri('site/nested-site/website.yml'), 'name: Nested site');
        memFs.writeText(uri('site/nested-site/webrole.yml'), `name: Nested role\nid: ${roleId}`);
        memFs.writeText(uri('site/node_modules/pkg/webrole.yml'), `name: Node role\nid: ${roleId}`);
        memFs.writeText(uri('site/.portalconfig/webrole.yml'), `name: Config role\nid: ${roleId}`);

        const document = await vscode.workspace.openTextDocument(uri('site/table-permissions/Test.tablepermission.yml'));
        const hints = await provider.provideInlayHints(document, all, cancellation.token);
        const labels = hints.map(hint =>
            typeof hint.label === 'string' ? hint.label : hint.label.map(part => part.value).join(''));

        expect(labels).to.deep.equal(['Authenticated Users', 'Account']);
    });

    it('ignores powerplatform-vfs documents', async () => {
        const statSpy = sandbox.spy(vscode.workspace.fs, 'stat');
        const portalsDocument = {
            uri: vscode.Uri.parse(`${PORTALS_URI_SCHEME}://site/table-permissions/Test.tablepermission.yml`),
            version: 1,
            getText: () => `adx_entitypermission_webrole:\n- ${roleId}\nadx_scope: 756150002`,
            positionAt: () => new vscode.Position(0, 0)
        } as unknown as vscode.TextDocument;

        const hints = await provider.provideInlayHints(portalsDocument, all, cancellation.token);
        expect(hints).to.deep.equal([]);
        expect(statSpy.called).to.equal(false);
    });
});

describe('Power Pages metadata hint registration on virtual and web workspaces', () => {
    const scheme = 'pp-web-reg-test';
    const rootUri = vscode.Uri.parse(`${scheme}://github/contoso/spa-repo`);
    let memFs: InMemoryFileSystem;
    let fsRegistration: vscode.Disposable;
    let sandbox: sinon.SinonSandbox;
    let websites: ReturnType<typeof createWatcher>;
    let foldersChanged: vscode.EventEmitter<vscode.WorkspaceFoldersChangeEvent>;
    let documentOpened: vscode.EventEmitter<vscode.TextDocument>;
    let settingsChanged: vscode.EventEmitter<vscode.ConfigurationChangeEvent>;
    let subscriptions: vscode.Disposable[];
    let findFiles: sinon.SinonStub;
    let register: sinon.SinonStub;
    let disposed: sinon.SinonSpy;
    let folders: readonly vscode.WorkspaceFolder[];
    let openDocuments: vscode.TextDocument[];

    const uri = (relativePath: string) => vscode.Uri.joinPath(rootUri, relativePath);
    const settled = async () => new Promise<void>(resolve => setTimeout(resolve, 25));

    beforeEach(() => {
        sandbox = sinon.createSandbox();
        memFs = new InMemoryFileSystem();
        fsRegistration = vscode.workspace.registerFileSystemProvider(scheme, memFs, { isCaseSensitive: true });
        websites = createWatcher();
        foldersChanged = new vscode.EventEmitter<vscode.WorkspaceFoldersChangeEvent>();
        documentOpened = new vscode.EventEmitter<vscode.TextDocument>();
        settingsChanged = new vscode.EventEmitter<vscode.ConfigurationChangeEvent>();
        subscriptions = [];
        folders = [{ uri: rootUri, name: 'spa-repo', index: 0 }];
        openDocuments = [];

        findFiles = sandbox.stub(vscode.workspace, 'findFiles').resolves([]);
        sandbox.stub(vscode.workspace, 'workspaceFolders').get(() => folders);
        sandbox.stub(vscode.workspace, 'textDocuments').get(() => openDocuments);
        sandbox.stub(vscode.workspace, 'getWorkspaceFolder').callsFake(target =>
            folders.find(folder => target.scheme === folder.uri.scheme && target.authority === folder.uri.authority));
        sandbox.stub(vscode.workspace, 'onDidChangeWorkspaceFolders').callsFake(listener => foldersChanged.event(listener));
        sandbox.stub(vscode.workspace, 'onDidOpenTextDocument').callsFake(listener => documentOpened.event(listener));
        sandbox.stub(vscode.workspace, 'onDidChangeConfiguration').callsFake(listener => settingsChanged.event(listener));
        const configuration = { ...vscode.workspace.getConfiguration('powerPlatform.pages') };
        sandbox.stub(configuration, 'get').callThrough().withArgs('enableMetadataHints', true).returns(true);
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
        documentOpened.dispose();
        settingsChanged.dispose();
        fsRegistration.dispose();
        sandbox.restore();
    });

    it('registers for virtual workspaces containing .powerpages-site even when findFiles returns empty', async () => {
        memFs.writeText(uri('.powerpages-site/website.yml'), 'name: SPA site');

        initializeMetadataInlayHints({ subscriptions }, websites.watcher);
        await settled();

        expect(register.callCount).to.equal(1);
        expect(register.firstCall.args[0]).to.deep.equal([{ pattern: '**/*.yml' }, { pattern: '**/*.yaml' }]);
    });

    it('skips powerplatform-vfs workspace folders without scanning them', async () => {
        folders = [{ uri: vscode.Uri.parse(`${PORTALS_URI_SCHEME}://site/`), name: 'portals', index: 0 }];

        initializeMetadataInlayHints({ subscriptions }, websites.watcher);
        await settled();

        expect(findFiles.called).to.equal(false);
        expect(register.called).to.equal(false);
    });

    it('registers when a YAML document inside a deeply nested virtual site is opened', async () => {
        memFs.writeText(uri('apps/customer/portal/site/website.yml'), 'name: Deep site');
        const deepDocUri = uri('apps/customer/portal/site/table-permissions/Test.tablepermission.yml');
        memFs.writeText(deepDocUri, 'scope: 756150000');

        initializeMetadataInlayHints({ subscriptions }, websites.watcher);
        await settled();
        expect(register.called).to.equal(false);

        const deepDoc = { uri: deepDocUri } as vscode.TextDocument;
        openDocuments = [deepDoc];
        documentOpened.fire(deepDoc);
        await settled();

        expect(register.callCount).to.equal(1);
    });
});
