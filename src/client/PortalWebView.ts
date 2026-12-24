/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as vscode from "vscode";
import * as path from "path";
import { findWebsiteYmlFolder } from "../common/utilities/WorkspaceInfoFinderUtil";

function isHtmlFile(uri: vscode.Uri): boolean {
    return uri.scheme === 'file' && /\.html?$/i.test(uri.path);
}

function getWebFilesFolder(uri: vscode.Uri): vscode.Uri | undefined {
    const root = findWebsiteYmlFolder(path.dirname(uri.fsPath));
    return root ? vscode.Uri.joinPath(vscode.Uri.file(root), 'web-files') : undefined;
}

/** Displays a local preview of a Power Pages HTML file. */
export class PortalWebView {
    public static currentPanel: PortalWebView | undefined;
    public static currentDocument: string | undefined;

    public static readonly viewType = "portalPreview";

    private readonly _panel: vscode.WebviewPanel;
    private _disposables: vscode.Disposable[] = [];

    /**
     * Each split editor has its own title action. Match its resource against the
     * visible files and let VS Code track language mode changes via resourceLangId.
     * https://code.visualstudio.com/api/references/when-clause-contexts#in-and-not-in-conditional-operators
     */
    public static updatePreviewContext(): Thenable<void> {
        const files = vscode.window.visibleTextEditors
            .map(editor => editor.document.uri)
            .filter(uri => isHtmlFile(uri) && getWebFilesFolder(uri));
        return vscode.commands.executeCommand<void>('setContext', 'powerpages.previewableFiles', files);
    }

    public static getHtmlDocument(): vscode.TextDocument | undefined {
        const document = vscode.window.activeTextEditor?.document;
        return document?.languageId === 'html' && isHtmlFile(document.uri) ? document : undefined;
    }

    public static createOrShow(): void {
        const document = PortalWebView.getHtmlDocument();
        if (!document) {
            return;
        }

        const webFiles = getWebFilesFolder(document.uri);
        if (!webFiles) {
            vscode.window.showErrorMessage(vscode.l10n.t("Unable to locate website root folder."));
            return;
        }

        if (PortalWebView.currentPanel) {
            PortalWebView.currentPanel.render(document, webFiles);
            PortalWebView.currentPanel._panel.reveal(vscode.window.activeTextEditor?.viewColumn);
            return;
        }

        const panel = vscode.window.createWebviewPanel(
            PortalWebView.viewType,
            "Portal Preview",
            vscode.ViewColumn.Two,
            {
                localResourceRoots: [webFiles]
            }
        );

        PortalWebView.currentPanel = new PortalWebView(panel);
        PortalWebView.currentPanel.render(document, webFiles);
    }

    public static revive(panel: vscode.WebviewPanel): void {
        PortalWebView.currentPanel = new PortalWebView(panel);
        PortalWebView.currentPanel._update();
    }

    private constructor(panel: vscode.WebviewPanel) {
        this._panel = panel;

        // Listen for when the panel is disposed
        // This happens when the user closes the panel or when the panel is closed programmatically
        this._panel.onDidDispose(() => this.dispose(), null, this._disposables);

        // Update the content based on view changes
        this._panel.onDidChangeViewState(
            () => {
                if (this._panel.visible) {
                    this._update();
                }
            },
            null,
            this._disposables
        );
    }

    public dispose(): void {
        PortalWebView.currentPanel = undefined;

        // Clean up our resources
        this._panel.dispose();

        while (this._disposables.length) {
            const x = this._disposables.pop();
            if (x) {
                x.dispose();
            }
        }
    }

    public _update(): void {
        // Focusing the webview can leave VS Code without an active text editor.
        const document = PortalWebView.getHtmlDocument();
        if (!document) {
            return;
        }

        const webFiles = getWebFilesFolder(document.uri);
        if (webFiles) {
            this.render(document, webFiles);
        }
    }

    private render(document: vscode.TextDocument, webFiles: vscode.Uri): void {
        PortalWebView.currentDocument = document.fileName;
        this._panel.title = "(Preview) " + path.basename(document.fileName);
        const webview = this._panel.webview;
        const html = this.fixLinks(webview.asWebviewUri(webFiles), document.getText());
        const bootstrap = webview.asWebviewUri(vscode.Uri.joinPath(webFiles, 'bootstrap.min.css'));
        const theme = webview.asWebviewUri(vscode.Uri.joinPath(webFiles, 'theme.css'));
        webview.html = `${html}<link href="${bootstrap}" rel="stylesheet" /><link href="${theme}" rel="stylesheet" />`;
    }

    private fixLinks(baseUrl: vscode.Uri, html: string): string {
        // A site-relative src="/Home hero.png" resolves to web-files/Home-hero.png.
        const regex = /<img([^>]*)\ssrc=(['"])(\/[^'"<]*\.(png|jpg|jpeg|svg|gif|PNG|JPG|JPEG|SVG|GIF|bmp|BMP))/g;
        const emptySpace = /[ ]/g;

        let match;
        while ((match = regex.exec(html)) !== null) {
            html = html.replace(match[3], baseUrl + match[3].replace(emptySpace, "-"));
        }

        return html.replace(
            /url\('(?:[^'\]*)*([^']+)'/g,
            "url('" + baseUrl + "/$1'"
        );
    }
}
