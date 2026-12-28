/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as path from 'path';
import * as vscode from 'vscode';
import { oneDSLoggerWrapper } from '../../common/OneDSLoggerTelemetry/oneDSLoggerWrapper';
import { getMetadataHints, readMetadataDefinitions } from './MetadataHints';

interface NamedMetadata {
    name: string;
    location: vscode.Location;
}

// Dataverse scope choices also apply to PAC's adx_scope serialization.
// https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/mspp_entitypermission#mspp_scope
const scopeLabels = new Map<number, string>([
    [756150000, vscode.l10n.t("Global")],
    [756150001, vscode.l10n.t("Contact")],
    [756150002, vscode.l10n.t("Account")],
    [756150003, vscode.l10n.t("Parent")],
    [756150004, vscode.l10n.t("Self")],
    [756150005, vscode.l10n.t("Custom")]
]);

/**
 * Adds read-only labels to local Power Pages metadata, independently of PAC or sign-in.
 */
export class MetadataInlayHintsProvider implements vscode.InlayHintsProvider, vscode.Disposable {
    private readonly changed = new vscode.EventEmitter<void>();
    public readonly onDidChangeInlayHints = this.changed.event;
    private readonly disposables: vscode.Disposable[];
    private readonly indexCache = new Map<string, Promise<Map<string, NamedMetadata>>>();
    private readonly definitionSources = new Set<string>();
    private revision = 0;

    constructor() {
        const watcher = vscode.workspace.createFileSystemWatcher('**/*.{yml,yaml}');
        const refresh = (uri?: vscode.Uri, text?: string) => {
            const key = uri?.toString();
            const sites = [...this.indexCache.keys()].filter(site => !key || key.startsWith(site.endsWith('/') ? site : `${site}/`));
            if (!sites.length || (uri && !/\.ya?ml$/i.test(uri.path))) {
                return;
            }
            if (uri && text !== undefined && !uri.path.endsWith('/website.yml') &&
                !this.definitionSources.has(uri.toString()) && !readMetadataDefinitions(text, uri.path).length) {
                return;
            }
            this.revision++;
            sites.forEach(site => this.indexCache.delete(site));
            this.changed.fire();
        };
        this.disposables = [
            watcher,
            watcher.onDidCreate(refresh),
            watcher.onDidChange(refresh),
            watcher.onDidDelete(refresh),
            vscode.workspace.onDidChangeTextDocument(event => refresh(event.document.uri, event.document.getText())),
            vscode.workspace.onDidOpenTextDocument(document => refresh(document.uri, document.getText())),
            vscode.workspace.onDidCloseTextDocument(document => refresh(document.uri, document.getText())),
            vscode.workspace.onDidChangeWorkspaceFolders(() => refresh())
        ];
    }

    public async provideInlayHints(document: vscode.TextDocument, range: vscode.Range,
        token: vscode.CancellationToken): Promise<vscode.InlayHint[]> {
        const revision = this.revision;
        const version = document.version;
        const folder = vscode.workspace.getWorkspaceFolder(document.uri);
        if (document.uri.scheme !== 'file' || !folder || !/\.ya?ml$/i.test(document.uri.path)) {
            return [];
        }
        const tablePermission = /\.tablepermission\.ya?ml$/i.test(document.uri.path);
        const references = getMetadataHints(document.getText(), tablePermission);
        if (!references.length || token.isCancellationRequested) {
            return [];
        }
        try {
            const site = await this.findSite(document.uri, folder.uri, token);
            if (!site || token.isCancellationRequested || revision !== this.revision) {
                return [];
            }
            const definitions = references.some(reference => reference.id)
                ? await this.getDefinitions(site) : new Map<string, NamedMetadata>();
            // A rename/edit may finish while filesystem reads are pending. Let the refresh
            // request recompute rather than returning labels from two different snapshots.
            if (token.isCancellationRequested || version !== document.version || revision !== this.revision) {
                return [];
            }
            return references
                .flatMap(value => {
                    const position = document.positionAt(value.offset);
                    const definition = value.id ? definitions.get(value.id) : undefined;
                    const label = definition?.name ?? (value.scope === undefined ? undefined : scopeLabels.get(value.scope));
                    if (!range.contains(position) || !label) {
                        return [];
                    }
                    let hint: vscode.InlayHint;
                    if (definition) {
                        const part = new vscode.InlayHintLabelPart(label);
                        // A label's location navigates through a language definition provider.
                        // PAC YAML has none, so open the indexed local file directly instead.
                        // https://code.visualstudio.com/api/references/vscode-api#InlayHintLabelPart
                        part.command = {
                            title: vscode.l10n.t("Open metadata definition"),
                            command: 'vscode.open',
                            arguments: [definition.location.uri, { selection: definition.location.range }]
                        };
                        hint = new vscode.InlayHint(position, [part]);
                    } else {
                        hint = new vscode.InlayHint(position, label);
                    }
                    hint.paddingLeft = true;
                    return [hint];
                });
        } catch (error) {
            if (!token.isCancellationRequested) {
                oneDSLoggerWrapper.getLogger().traceError('MetadataInlayHintsFailed',
                    'Could not read local Power Pages metadata for inline hints',
                    error instanceof Error ? error : new Error(String(error)));
            }
            return [];
        }
    }

    private getDefinitions(site: vscode.Uri): Promise<Map<string, NamedMetadata>> {
        const key = site.toString();
        let definitions = this.indexCache.get(key);
        if (!definitions) {
            // Readers share a site snapshot, not an individual editor's cancellation
            // token. Source changes invalidate it and stale callers discard the result.
            definitions = this.readDefinitions(site, () => this.indexCache.get(key) === definitions);
            this.indexCache.set(key, definitions);
            void definitions.catch(() => {
                if (this.indexCache.get(key) === definitions) {
                    this.indexCache.delete(key);
                }
            });
        }
        return definitions;
    }

    private async readDefinitions(site: vscode.Uri, isCurrent: () => boolean): Promise<Map<string, NamedMetadata>> {
        const files = await vscode.workspace.findFiles(
            new vscode.RelativePattern(site, '**/*.{yml,yaml}'), '**/{.portalconfig,node_modules,.git}/**');
        const nestedSites = files.filter(uri => uri.path.endsWith('/website.yml') &&
            uri.toString() !== vscode.Uri.joinPath(site, 'website.yml').toString())
            .map(uri => uri.with({ path: uri.path.slice(0, -'website.yml'.length) }).toString());
        const metadataFiles = files.filter(uri => !nestedSites.some(nested => uri.toString().startsWith(nested)));
        const definitions = new Map<string, NamedMetadata>();
        const duplicates = new Set<string>();
        // Bound filesystem pressure for large sites and stop an invalidated scan
        // before reading more batches. Its callers discard the obsolete snapshot.
        const batchSize = 32;
        for (let index = 0; index < metadataFiles.length; index += batchSize) {
            if (!isCurrent()) {
                return new Map();
            }
            const sources = await Promise.all(metadataFiles.slice(index, index + batchSize).map(async uri => {
                const open = vscode.workspace.textDocuments.find(candidate => candidate.uri.toString() === uri.toString());
                const text = open ? open.getText() : Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
                const records = readMetadataDefinitions(text, uri.path);
                if (records.length) {
                    this.definitionSources.add(uri.toString());
                }
                return records.map(definition => {
                    // Use the indexed snapshot for CRLF and unsaved buffer positions,
                    // without opening every source file in an editor.
                    const before = text.slice(0, definition.offset).split('\n');
                    const position = new vscode.Position(before.length - 1, before[before.length - 1].length);
                    return { id: definition.id, name: definition.name, location: new vscode.Location(uri, position) };
                });
            }));
            for (const definition of sources.flat()) {
                if (definitions.has(definition.id)) {
                    duplicates.add(definition.id);
                }
                definitions.set(definition.id, definition);
            }
        }
        duplicates.forEach(id => definitions.delete(id));
        return definitions;
    }

    private async findSite(uri: vscode.Uri, boundary: vscode.Uri, token: vscode.CancellationToken): Promise<vscode.Uri | undefined> {
        let current = vscode.Uri.file(path.dirname(uri.fsPath));
        while (!token.isCancellationRequested) {
            try {
                const marker = await vscode.workspace.fs.stat(vscode.Uri.joinPath(current, 'website.yml'));
                if (marker.type === vscode.FileType.File) {
                    return current;
                }
            } catch (error) {
                if (!(error instanceof vscode.FileSystemError) || error.code !== 'FileNotFound') {
                    throw error;
                }
            }
            if (current.fsPath === boundary.fsPath || path.dirname(current.fsPath) === current.fsPath) {
                return undefined;
            }
            current = vscode.Uri.file(path.dirname(current.fsPath));
        }
        return undefined;
    }

    public dispose(): void {
        this.revision++;
        this.indexCache.clear();
        this.definitionSources.clear();
        this.disposables.forEach(disposable => disposable.dispose());
        this.changed.dispose();
    }
}

/**
 * Registers desktop-only hints only while an open local workspace contains a Power Pages site.
 * @param context Extension lifetime owning the provider and its watchers.
 * @param websiteWatcher Existing watcher for site marker creation and deletion.
 */
export function initializeMetadataInlayHints(context: Pick<vscode.ExtensionContext, 'subscriptions'>,
    websiteWatcher: vscode.FileSystemWatcher): void {
    let registration: vscode.Disposable | undefined;
    let revision = 0;
    const update = async () => {
        const current = ++revision;
        if (!vscode.workspace.getConfiguration('powerPlatform.pages').get<boolean>('enableMetadataHints', true)) {
            registration?.dispose();
            registration = undefined;
            return;
        }
        try {
            const sites = await Promise.all((vscode.workspace.workspaceFolders ?? [])
                .filter(folder => folder.uri.scheme === 'file')
                .map(folder => vscode.workspace.findFiles(
                    new vscode.RelativePattern(folder, '**/website.yml'), '**/{node_modules,.git}/**', 1)));
            // Workspace changes and disposal can overtake an earlier site scan.
            if (current !== revision) {
                return;
            }
            if (sites.some(files => files.length > 0)) {
                if (!registration) {
                    const provider = new MetadataInlayHintsProvider();
                    registration = vscode.Disposable.from(provider, vscode.languages.registerInlayHintsProvider(
                        [{ scheme: 'file', pattern: '**/*.yml' }, { scheme: 'file', pattern: '**/*.yaml' }], provider));
                }
            } else {
                registration?.dispose();
                registration = undefined;
            }
        } catch (error) {
            oneDSLoggerWrapper.getLogger().traceError('MetadataInlayHintsRegistrationFailed',
                'Could not check the workspace for local Power Pages sites',
                error instanceof Error ? error : new Error(String(error)));
        }
    };
    context.subscriptions.push(
        websiteWatcher.onDidCreate(() => { void update(); }),
        websiteWatcher.onDidDelete(() => { void update(); }),
        vscode.workspace.onDidChangeWorkspaceFolders(() => { void update(); }),
        vscode.workspace.onDidChangeConfiguration(event => {
            if (event.affectsConfiguration('powerPlatform.pages.enableMetadataHints')) {
                void update();
            }
        }),
        new vscode.Disposable(() => {
            revision++;
            registration?.dispose();
        }));
    void update();
}
