/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as vscode from 'vscode';
import { PORTALS_URI_SCHEME, POWERPAGES_SITE_FOLDER, WEBSITE_YML } from '../constants';
import { oneDSLoggerWrapper } from '../OneDSLoggerTelemetry/oneDSLoggerWrapper';
import { getMetadataHints, readMetadataDefinitions } from './MetadataHints';

interface NamedMetadata {
    name: string;
    location: vscode.Location;
}

interface SiteSnapshot {
    site: vscode.Uri;
    definitions: Promise<Map<string, NamedMetadata>>;
}

const EXCLUDED_DIRS = new Set(['.portalconfig', 'node_modules', '.git']);
const SITE_SCAN_EXCLUDED_DIRS = new Set(['node_modules', '.git']);
const SITE_SCAN_MAX_DEPTH = 2;
const SITE_SCAN_MAX_DIRECTORIES = 32;
const UTF8_DECODER = new TextDecoder('utf-8');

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

function normalizeUriPath(uri: vscode.Uri): string {
    let normalized = uri.path || '/';
    if (uri.scheme === 'file') {
        normalized = normalized.replace(/^\/([A-Za-z]):/, (_, drive: string) => `/${drive.toLowerCase()}:`);
    }
    return normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
}

function uriKey(uri: vscode.Uri): string {
    return `${uri.scheme}://${uri.authority}${normalizeUriPath(uri)}`;
}

function isSameUri(left: vscode.Uri, right: vscode.Uri): boolean {
    return left.scheme === right.scheme &&
        left.authority === right.authority &&
        normalizeUriPath(left) === normalizeUriPath(right);
}

function isUriWithin(uri: vscode.Uri, container: vscode.Uri): boolean {
    if (uri.scheme !== container.scheme || uri.authority !== container.authority) {
        return false;
    }
    const uriPath = normalizeUriPath(uri);
    const containerPath = normalizeUriPath(container);
    if (containerPath === '/') {
        return uriPath.startsWith('/');
    }
    return uriPath === containerPath || uriPath.startsWith(`${containerPath}/`);
}

function isFileEntry(type: vscode.FileType): boolean {
    return (type & vscode.FileType.File) !== 0;
}

function isDirectoryEntry(type: vscode.FileType): boolean {
    return (type & vscode.FileType.Directory) !== 0 && (type & vscode.FileType.SymbolicLink) === 0;
}

function isFileNotFoundError(error: unknown): boolean {
    return (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') ||
        (typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'FileNotFound');
}

function allowDirectoryFallback(uri: vscode.Uri): boolean {
    return vscode.env.uiKind === vscode.UIKind.Web || uri.scheme !== 'file';
}

async function findSiteMarkerUpwards(uri: vscode.Uri, boundary: vscode.Uri,
    token?: vscode.CancellationToken): Promise<vscode.Uri | undefined> {
    if (!isUriWithin(uri, boundary)) {
        return undefined;
    }
    let current = vscode.Uri.joinPath(uri, '..');
    while (!token?.isCancellationRequested) {
        if (!isUriWithin(current, boundary)) {
            return undefined;
        }
        try {
            const marker = await vscode.workspace.fs.stat(vscode.Uri.joinPath(current, WEBSITE_YML));
            if (isFileEntry(marker.type)) {
                return current;
            }
        } catch (error) {
            if (!isFileNotFoundError(error)) {
                throw error;
            }
        }
        if (isSameUri(current, boundary)) {
            return undefined;
        }
        const parent = vscode.Uri.joinPath(current, '..');
        if (isSameUri(parent, current)) {
            return undefined;
        }
        current = parent;
    }
    return undefined;
}

async function collectSiteYamlFiles(site: vscode.Uri, isCurrent: () => boolean): Promise<vscode.Uri[]> {
    const files: vscode.Uri[] = [];
    const queue: vscode.Uri[] = [site];
    while (queue.length > 0) {
        if (!isCurrent()) {
            return [];
        }
        const directory = queue.shift() as vscode.Uri;
        let entries: [string, vscode.FileType][];
        try {
            entries = await vscode.workspace.fs.readDirectory(directory);
        } catch (error) {
            if (isFileNotFoundError(error)) {
                continue;
            }
            throw error;
        }
        if (!isSameUri(directory, site) &&
            entries.some(([name, type]) => name === WEBSITE_YML && isFileEntry(type))) {
            continue;
        }
        for (const [name, type] of entries) {
            if (isDirectoryEntry(type)) {
                if (!EXCLUDED_DIRS.has(name)) {
                    queue.push(vscode.Uri.joinPath(directory, name));
                }
            } else if (isFileEntry(type) && /\.ya?ml$/i.test(name)) {
                files.push(vscode.Uri.joinPath(directory, name));
            }
        }
    }
    return files;
}

async function hasSiteMarkerInFolder(folder: vscode.WorkspaceFolder): Promise<boolean> {
    const queue: Array<{ uri: vscode.Uri; depth: number }> = [{ uri: folder.uri, depth: 0 }];
    let visited = 0;
    while (queue.length > 0 && visited < SITE_SCAN_MAX_DIRECTORIES) {
        const current = queue.shift() as { uri: vscode.Uri; depth: number };
        visited++;
        let entries: [string, vscode.FileType][];
        try {
            entries = await vscode.workspace.fs.readDirectory(current.uri);
        } catch (error) {
            if (isFileNotFoundError(error)) {
                continue;
            }
            throw error;
        }
        if (entries.some(([name, type]) => name === WEBSITE_YML && isFileEntry(type))) {
            return true;
        }
        if (current.depth >= SITE_SCAN_MAX_DEPTH) {
            continue;
        }
        // Check .powerpages-site before sibling directories so SPA sites are discovered immediately.
        const subdirectories = entries
            .filter(([name, type]) => isDirectoryEntry(type) && !SITE_SCAN_EXCLUDED_DIRS.has(name))
            .sort(([left], [right]) => (left === POWERPAGES_SITE_FOLDER ? -1 : right === POWERPAGES_SITE_FOLDER ? 1 : 0));
        for (const [name] of subdirectories) {
            queue.push({ uri: vscode.Uri.joinPath(current.uri, name), depth: current.depth + 1 });
        }
    }
    return false;
}

async function folderHasSite(folder: vscode.WorkspaceFolder): Promise<boolean> {
    const useFallback = allowDirectoryFallback(folder.uri);
    try {
        const found = await vscode.workspace.findFiles(
            new vscode.RelativePattern(folder, `**/${WEBSITE_YML}`), '**/{node_modules,.git}/**', 1);
        if (found.length > 0) {
            return true;
        }
    } catch (error) {
        if (!useFallback) {
            throw error;
        }
    }
    if (!useFallback) {
        return false;
    }
    // Check already-open YAML documents first so deeply nested sites are detected without broad scans.
    for (const document of vscode.workspace.textDocuments) {
        if (/\.ya?ml$/i.test(document.uri.path) && isUriWithin(document.uri, folder.uri)) {
            if (await findSiteMarkerUpwards(document.uri, folder.uri)) {
                return true;
            }
        }
    }
    return hasSiteMarkerInFolder(folder);
}

/**
 * Adds read-only labels to Power Pages metadata, independently of PAC or sign-in.
 */
export class MetadataInlayHintsProvider implements vscode.InlayHintsProvider, vscode.Disposable {
    private readonly changed = new vscode.EventEmitter<void>();
    public readonly onDidChangeInlayHints = this.changed.event;
    private readonly disposables: vscode.Disposable[];
    private readonly indexCache = new Map<string, SiteSnapshot>();
    private readonly definitionSources = new Set<string>();
    private revision = 0;

    constructor() {
        const watcher = vscode.workspace.createFileSystemWatcher('**/*.{yml,yaml}');
        const refresh = (uri?: vscode.Uri, text?: string) => {
            const sites = [...this.indexCache.entries()].filter(([, entry]) => !uri || isUriWithin(uri, entry.site));
            if (!sites.length || (uri && !/\.ya?ml$/i.test(uri.path))) {
                return;
            }
            if (uri && text !== undefined && !uri.path.endsWith(`/${WEBSITE_YML}`) &&
                !this.definitionSources.has(uriKey(uri)) && !readMetadataDefinitions(text, uri.path).length) {
                return;
            }
            this.revision++;
            sites.forEach(([key]) => this.indexCache.delete(key));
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
        if (document.uri.scheme === PORTALS_URI_SCHEME || !folder ||
            document.uri.scheme !== folder.uri.scheme || !/\.ya?ml$/i.test(document.uri.path)) {
            return [];
        }
        const tablePermission = /\.tablepermission\.ya?ml$/i.test(document.uri.path);
        const references = getMetadataHints(document.getText(), tablePermission);
        if (!references.length || token.isCancellationRequested) {
            return [];
        }
        try {
            const site = await findSiteMarkerUpwards(document.uri, folder.uri, token);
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
                        // PAC YAML has none, so open the indexed metadata file directly instead.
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
                    'Could not read Power Pages metadata for inline hints',
                    error instanceof Error ? error : new Error(String(error)));
            }
            return [];
        }
    }

    private getDefinitions(site: vscode.Uri): Promise<Map<string, NamedMetadata>> {
        const key = uriKey(site);
        let entry = this.indexCache.get(key);
        if (!entry) {
            // Readers share a site snapshot, not an individual editor's cancellation
            // token. Source changes invalidate it and stale callers discard the result.
            const definitions = this.readDefinitions(site, () => this.indexCache.get(key)?.definitions === definitions);
            entry = { site, definitions };
            this.indexCache.set(key, entry);
            void definitions.catch(() => {
                if (this.indexCache.get(key)?.definitions === definitions) {
                    this.indexCache.delete(key);
                }
            });
        }
        return entry.definitions;
    }

    private async readDefinitions(site: vscode.Uri, isCurrent: () => boolean): Promise<Map<string, NamedMetadata>> {
        const useFallback = allowDirectoryFallback(site);
        let files: vscode.Uri[] = [];
        try {
            files = await vscode.workspace.findFiles(
                new vscode.RelativePattern(site, '**/*.{yml,yaml}'), '**/{.portalconfig,node_modules,.git}/**');
        } catch (error) {
            if (!useFallback) {
                throw error;
            }
        }
        if (!files.length && useFallback) {
            files = await collectSiteYamlFiles(site, isCurrent);
        }
        const siteMarker = vscode.Uri.joinPath(site, WEBSITE_YML);
        const nestedSites = files
            .filter(uri => uri.path.endsWith(`/${WEBSITE_YML}`) && !isSameUri(uri, siteMarker))
            .map(uri => vscode.Uri.joinPath(uri, '..'));
        const metadataFiles = files.filter(uri => !nestedSites.some(nested => isUriWithin(uri, nested)));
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
                const open = vscode.workspace.textDocuments.find(candidate => isSameUri(candidate.uri, uri));
                const text = open ? open.getText() : UTF8_DECODER.decode(await vscode.workspace.fs.readFile(uri));
                const records = readMetadataDefinitions(text, uri.path);
                if (records.length) {
                    this.definitionSources.add(uriKey(uri));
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

    public dispose(): void {
        this.revision++;
        this.indexCache.clear();
        this.definitionSources.clear();
        this.disposables.forEach(disposable => disposable.dispose());
        this.changed.dispose();
    }
}

/**
 * Registers metadata hints only while an open workspace contains a Power Pages site.
 * @param context Extension lifetime owning the provider and its watchers.
 * @param websiteWatcher Existing watcher for site marker creation and deletion.
 */
export function initializeMetadataInlayHints(context: Pick<vscode.ExtensionContext, 'subscriptions'>,
    websiteWatcher: vscode.FileSystemWatcher): void {
    let registration: vscode.Disposable | undefined;
    let disposed = false;
    let revision = 0;
    const update = async () => {
        if (disposed) {
            return;
        }
        const current = ++revision;
        if (!vscode.workspace.getConfiguration('powerPlatform.pages').get<boolean>('enableMetadataHints', true)) {
            registration?.dispose();
            registration = undefined;
            return;
        }
        try {
            const folders = (vscode.workspace.workspaceFolders ?? [])
                .filter(folder => folder.uri.scheme !== PORTALS_URI_SCHEME);
            const sites = await Promise.all(folders.map(folderHasSite));
            // Workspace changes and disposal can overtake an earlier site scan.
            if (disposed || current !== revision) {
                return;
            }
            if (sites.some(Boolean)) {
                if (!registration) {
                    const provider = new MetadataInlayHintsProvider();
                    registration = vscode.Disposable.from(provider, vscode.languages.registerInlayHintsProvider(
                        [{ pattern: '**/*.yml' }, { pattern: '**/*.yaml' }], provider));
                }
            } else {
                registration?.dispose();
                registration = undefined;
            }
        } catch (error) {
            oneDSLoggerWrapper.getLogger().traceError('MetadataInlayHintsRegistrationFailed',
                'Could not check the workspace for Power Pages sites',
                error instanceof Error ? error : new Error(String(error)));
        }
    };
    context.subscriptions.push(
        websiteWatcher.onDidCreate(() => { void update(); }),
        websiteWatcher.onDidDelete(() => { void update(); }),
        vscode.workspace.onDidChangeWorkspaceFolders(() => { void update(); }),
        vscode.workspace.onDidOpenTextDocument(document => {
            if (disposed || registration || document.uri.scheme === PORTALS_URI_SCHEME ||
                !/\.ya?ml$/i.test(document.uri.path) || !allowDirectoryFallback(document.uri) ||
                !vscode.workspace.getConfiguration('powerPlatform.pages').get<boolean>('enableMetadataHints', true)) {
                return;
            }
            const folder = vscode.workspace.getWorkspaceFolder(document.uri);
            if (!folder || folder.uri.scheme === PORTALS_URI_SCHEME || document.uri.scheme !== folder.uri.scheme) {
                return;
            }
            void findSiteMarkerUpwards(document.uri, folder.uri)
                .then(site => {
                    if (!disposed && site && !registration) {
                        void update();
                    }
                })
                .catch(error => {
                    oneDSLoggerWrapper.getLogger().traceError('MetadataInlayHintsRegistrationFailed',
                        'Could not check the workspace for Power Pages sites',
                        error instanceof Error ? error : new Error(String(error)));
                });
        }),
        vscode.workspace.onDidChangeConfiguration(event => {
            if (event.affectsConfiguration('powerPlatform.pages.enableMetadataHints')) {
                void update();
            }
        }),
        new vscode.Disposable(() => {
            disposed = true;
            revision++;
            registration?.dispose();
            registration = undefined;
        }));
    void update();
}
