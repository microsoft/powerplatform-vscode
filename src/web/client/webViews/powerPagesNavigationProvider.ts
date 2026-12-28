/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as vscode from 'vscode';
import * as path from 'path';
import WebExtensionContext from "../WebExtensionContext";
import { httpMethod } from '../common/constants';
import { getBackToStudioURL, getValidWebsitePreviewUrl } from '../utilities/commonUtil';
import { webExtensionTelemetryEventNames } from '../../../common/OneDSLoggerTelemetry/web/client/webExtensionTelemetryEvents';
import { PowerPagesNavigationConstants } from './constants/powerPagesNavigationConstants';
import { EnableMetadataGraph, EnableOpenInDesktop } from '../../../common/ecs-features/ecsFeatureGates';
import { METADATA_GRAPH_ICON } from '../../../common/metadata-graph/metadataGraphIcon';
import { ECSFeaturesClient } from '../../../common/ecs-features/ecsFeatureClient';
import { formatHttpErrorMessage } from '../utilities/errorHandlerUtil';

export class PowerPagesNavigationProvider implements vscode.TreeDataProvider<PowerPagesNode> {

    private _onDidChangeTreeData: vscode.EventEmitter<PowerPagesNode | undefined | void> = new vscode.EventEmitter<PowerPagesNode | undefined | void>();
    readonly onDidChangeTreeData: vscode.Event<PowerPagesNode | undefined | void> = this._onDidChangeTreeData.event;
    private isWebsitePreviewURLValid?: ReturnType<typeof getValidWebsitePreviewUrl>;

    refresh(): void {
        this._onDidChangeTreeData.fire();
    }

    getTreeItem(element: PowerPagesNode): vscode.TreeItem {
        return element;
    }

    getChildren(element?: PowerPagesNode): Thenable<PowerPagesNode[]> {
        if (element) {
            return Promise.resolve(this.getNodes(path.join(element.label)));
        } else {
            return Promise.resolve(this.getNodes());
        }
    }

    getNodes(label?: string): PowerPagesNode[] {
        const nodes: PowerPagesNode[] = [];
        const previewPowerPage = new PowerPagesNode(vscode.l10n.t(PowerPagesNavigationConstants.messages.PREVIEW_SITE),
            {
                command: PowerPagesNavigationConstants.commands.RUNTIME_PREVIEW,
                title: vscode.l10n.t(PowerPagesNavigationConstants.messages.PREVIEW_SITE),
                arguments: []
            },
            PowerPagesNavigationConstants.icons.PREVIEW_SITE);
        const backToStudio = new PowerPagesNode(vscode.l10n.t(PowerPagesNavigationConstants.messages.OPEN_IN_POWER_PAGES_STUDIO),
            {
                command: PowerPagesNavigationConstants.commands.BACK_TO_STUDIO,
                title: vscode.l10n.t(PowerPagesNavigationConstants.messages.OPEN_IN_POWER_PAGES_STUDIO),
                arguments: []
            },
            PowerPagesNavigationConstants.icons.POWER_PAGES);
        const openInDesktop = new PowerPagesNode(vscode.l10n.t(PowerPagesNavigationConstants.messages.OPEN_IN_VS_CODE_DESKTOP),
            {
                command: PowerPagesNavigationConstants.commands.OPEN_IN_DESKTOP,
                title: vscode.l10n.t(PowerPagesNavigationConstants.messages.OPEN_IN_VS_CODE_DESKTOP),
                arguments: []
            },
            PowerPagesNavigationConstants.icons.DESKTOP);

        const metadataGraph = new PowerPagesNode(PowerPagesNavigationConstants.messages.METADATA_GRAPH,
            {
                command: PowerPagesNavigationConstants.commands.SHOW_METADATA_GRAPH,
                title: PowerPagesNavigationConstants.messages.METADATA_GRAPH,
                arguments: []
            },
            METADATA_GRAPH_ICON);

        // Check if open in desktop is enabled via ECS flag
        const isOpenInDesktopEnabled = ECSFeaturesClient.getConfig(EnableOpenInDesktop).enableOpenInDesktop;
        const isMetadataGraphEnabled = ECSFeaturesClient.getConfig(EnableMetadataGraph).enableMetadataGraph;

        if (label && label === previewPowerPage.label) {
            nodes.push(previewPowerPage);
        } else if (label && label === backToStudio.label) {
            nodes.push(backToStudio);
        } else if (label && label === openInDesktop.label && isOpenInDesktopEnabled) {
            nodes.push(openInDesktop);
        } else if (label && label === metadataGraph.label && isMetadataGraphEnabled) {
            nodes.push(metadataGraph);
        } else {
            nodes.push(previewPowerPage);
            nodes.push(backToStudio);
            if (isOpenInDesktopEnabled) {
                nodes.push(openInDesktop);
            }
            if (isMetadataGraphEnabled) {
                nodes.push(metadataGraph);
            }
        }

        return nodes;
    }

    async previewPowerPageSite(): Promise<void> {
        let requestSentAtTime = new Date().getTime();

        this.isWebsitePreviewURLValid ??= getValidWebsitePreviewUrl();
        const { isValid, websiteUrl } = await this.isWebsitePreviewURLValid;

        if (!isValid) {
            vscode.window.showErrorMessage(vscode.l10n.t(PowerPagesNavigationConstants.messages.PREVIEW_SITE_URL_INVALID));

            WebExtensionContext.telemetry.sendErrorTelemetry(
                webExtensionTelemetryEventNames.WEB_EXTENSION_WEBSITE_PREVIEW_URL_INVALID,
                this.previewPowerPageSite.name,
                `websitePreviewUrl:${websiteUrl}`
            );
            return;
        }

        // Runtime clear cache call
        const requestUrl = `${websiteUrl.endsWith('/') ? websiteUrl : websiteUrl.concat('/')}${PowerPagesNavigationConstants.endpoints.CACHE_CONFIG}`;

        WebExtensionContext.telemetry.sendAPITelemetry(
            requestUrl,
            "Preview power pages site",
            httpMethod.DELETE,
            this.previewPowerPageSite.name
        );
        requestSentAtTime = new Date().getTime();
        WebExtensionContext.dataverseAuthentication();

        await vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                cancellable: true,
                title: vscode.l10n.t(PowerPagesNavigationConstants.messages.OPENING_PREVIEW_SITE),
            },
            async () => {
                const response = await WebExtensionContext.concurrencyHandler.handleRequest(requestUrl, {
                    headers: {
                        [PowerPagesNavigationConstants.headers.AUTHORIZATION]: PowerPagesNavigationConstants.headers.BEARER_PREFIX + WebExtensionContext.dataverseAccessToken,
                        [PowerPagesNavigationConstants.headers.ACCEPT]: PowerPagesNavigationConstants.headers.ACCEPT_ALL,
                        [PowerPagesNavigationConstants.headers.CONTENT_TYPE]: PowerPagesNavigationConstants.headers.TEXT_PLAIN,
                    },
                    method: 'DELETE',
                });

                if (response.ok) {
                    WebExtensionContext.telemetry.sendAPISuccessTelemetry(
                        requestUrl,
                        "Preview power pages site",
                        httpMethod.DELETE,
                        new Date().getTime() - requestSentAtTime,
                        this.previewPowerPageSite.name
                    );
                } else {
                    WebExtensionContext.telemetry.sendAPIFailureTelemetry(
                        requestUrl,
                        "Preview power pages site",
                        httpMethod.DELETE,
                        new Date().getTime() - requestSentAtTime,
                        this.previewPowerPageSite.name,
                        formatHttpErrorMessage({ statusCode: response.status, statusText: response.statusText }),
                        '',
                        response?.status.toString()
                    );
                }


            }
        );

        vscode.env.openExternal(vscode.Uri.parse(websiteUrl));
        WebExtensionContext.telemetry.sendInfoTelemetry(webExtensionTelemetryEventNames.WEB_EXTENSION_PREVIEW_SITE_TRIGGERED);
    }

    backToStudio(): void {
        const backToStudioUrl = getBackToStudioURL();

        if (backToStudioUrl === undefined) {
            vscode.window.showErrorMessage(vscode.l10n.t(PowerPagesNavigationConstants.messages.POWER_PAGES_STUDIO_URL_NOT_AVAILABLE));

            WebExtensionContext.telemetry.sendErrorTelemetry(
                webExtensionTelemetryEventNames.WEB_EXTENSION_BACK_TO_STUDIO_TRIGGERED,
                vscode.l10n.t(PowerPagesNavigationConstants.messages.POWER_PAGES_STUDIO_URL_NOT_AVAILABLE)
            );
            return;
        }

        vscode.env.openExternal(vscode.Uri.parse(backToStudioUrl));

        WebExtensionContext.telemetry.sendInfoTelemetry(webExtensionTelemetryEventNames.WEB_EXTENSION_BACK_TO_STUDIO_TRIGGERED, {
            backToStudioUrl: backToStudioUrl
        });
    }

    openInDesktop(): void {
        WebExtensionContext.telemetry.sendInfoTelemetry(
            webExtensionTelemetryEventNames.WEB_EXTENSION_OPEN_DESKTOP_CLICKED,
            {
                hasECSFeatureGate: 'true'
            }
        );

        try {
            const websiteId = WebExtensionContext.urlParametersMap?.get(PowerPagesNavigationConstants.urlParams.WEBSITE_ID);
            const envId = WebExtensionContext.urlParametersMap?.get(PowerPagesNavigationConstants.urlParams.ENV_ID);

            // Check if open in desktop is enabled via ECS flag
            const isOpenInDesktopEnabled = ECSFeaturesClient.getConfig(EnableOpenInDesktop).enableOpenInDesktop;

            // Track ECS feature flag status
            if (!isOpenInDesktopEnabled) {
                WebExtensionContext.telemetry.sendInfoTelemetry(
                    webExtensionTelemetryEventNames.WEB_EXTENSION_OPEN_DESKTOP_FEATURE_DISABLED,
                    {
                        reason: 'ecs_feature_flag_disabled'
                    }
                );
                return;
            }

            // Validate required parameters
            if (!websiteId) {
                vscode.window.showErrorMessage(vscode.l10n.t(PowerPagesNavigationConstants.messages.WEBSITE_ID_NOT_AVAILABLE));
                WebExtensionContext.telemetry.sendErrorTelemetry(
                    webExtensionTelemetryEventNames.WEB_EXTENSION_OPEN_DESKTOP_FAILED,
                    this.openInDesktop.name,
                    "Missing website ID"
                );
                return;
            }

            if (!envId) {
                vscode.window.showErrorMessage(vscode.l10n.t(PowerPagesNavigationConstants.messages.ENVIRONMENT_ID_NOT_AVAILABLE));
                WebExtensionContext.telemetry.sendErrorTelemetry(
                    webExtensionTelemetryEventNames.WEB_EXTENSION_OPEN_DESKTOP_FAILED,
                    this.openInDesktop.name,
                    "Missing environment ID"
                );
                return;
            }

            // Extract environment ID from the URL format if needed
            const environmentId = envId.split("/").pop() || envId;

            this.buildDesktopUri(websiteId, environmentId).then((desktopUri) => {
                if (!desktopUri) {
                    vscode.window.showErrorMessage(vscode.l10n.t(PowerPagesNavigationConstants.messages.UNABLE_TO_GENERATE_DESKTOP_URL));
                    WebExtensionContext.telemetry.sendErrorTelemetry(
                        webExtensionTelemetryEventNames.WEB_EXTENSION_OPEN_DESKTOP_FAILED,
                        this.openInDesktop.name,
                        "Unable to generate desktop URI"
                    );
                    return;
                }

                // Track desktop flow trigger (before attempting to open)
                WebExtensionContext.telemetry.sendInfoTelemetry(
                    webExtensionTelemetryEventNames.WEB_EXTENSION_OPEN_DESKTOP_TRIGGERED,
                    {
                        websiteId: websiteId,
                        environmentId: environmentId,
                        desktopUri: PowerPagesNavigationConstants.urls.DESKTOP_URI_SCHEME
                    }
                );

                // Open in VS Code Desktop
                vscode.env.openExternal(desktopUri);

                // Track successful URI opening
                WebExtensionContext.telemetry.sendInfoTelemetry(
                    webExtensionTelemetryEventNames.WEB_EXTENSION_OPEN_DESKTOP_URI_OPENED,
                    {
                        websiteId: websiteId,
                        environmentId: environmentId,
                        uriGenerated: PowerPagesNavigationConstants.values.TRUE,
                    }
                );

                // Show informational message with fallback options (don't await to avoid blocking)
                vscode.window.showInformationMessage(
                    vscode.l10n.t(PowerPagesNavigationConstants.messages.OPENING_IN_VS_CODE_DESKTOP),
                    vscode.l10n.t(PowerPagesNavigationConstants.messages.DOWNLOAD_VS_CODE),
                    vscode.l10n.t(PowerPagesNavigationConstants.messages.UPDATE_EXTENSION),
                ).then((selectedOption) => {
                    if (selectedOption === vscode.l10n.t(PowerPagesNavigationConstants.messages.DOWNLOAD_VS_CODE)) {
                        WebExtensionContext.telemetry.sendInfoTelemetry(
                            webExtensionTelemetryEventNames.WEB_EXTENSION_OPEN_DESKTOP_DIALOG_DOWNLOAD_CLICKED,
                            {
                                websiteId: websiteId,
                                environmentId: environmentId,
                                action: 'download_vscode_clicked'
                            }
                        );
                        vscode.env.openExternal(vscode.Uri.parse(PowerPagesNavigationConstants.urls.VS_CODE_DOWNLOAD));
                    } else if (selectedOption === vscode.l10n.t(PowerPagesNavigationConstants.messages.UPDATE_EXTENSION)) {
                        WebExtensionContext.telemetry.sendInfoTelemetry(
                            webExtensionTelemetryEventNames.WEB_EXTENSION_OPEN_DESKTOP_DIALOG_UPDATE_CLICKED,
                            {
                                websiteId: websiteId,
                                environmentId: environmentId,
                                action: 'update_extension_clicked'
                            }
                        );
                        vscode.env.openExternal(vscode.Uri.parse(PowerPagesNavigationConstants.urls.VS_CODE_MARKETPLACE));
                    }
                });
            }).catch((error: unknown) => {
                const errorMessage = error instanceof Error ? error.message : String(error);
                vscode.window.showErrorMessage(vscode.l10n.t(PowerPagesNavigationConstants.messages.FAILED_TO_GENERATE_DESKTOP_URL, errorMessage));
                WebExtensionContext.telemetry.sendErrorTelemetry(
                    webExtensionTelemetryEventNames.WEB_EXTENSION_OPEN_DESKTOP_FAILED,
                    this.openInDesktop.name,
                    errorMessage
                );
            });

        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            vscode.window.showErrorMessage(vscode.l10n.t(PowerPagesNavigationConstants.messages.FAILED_TO_OPEN_IN_DESKTOP, errorMessage));

            WebExtensionContext.telemetry.sendErrorTelemetry(
                webExtensionTelemetryEventNames.WEB_EXTENSION_OPEN_DESKTOP_FAILED,
                this.openInDesktop.name,
                errorMessage
            );
        }
    }

    private async buildDesktopUri(websiteId: string, environmentId: string): Promise<vscode.Uri | null> {
        try {
            const launch = WebExtensionContext.urlParametersMap;
            const keys = PowerPagesNavigationConstants.urlParams;
            const orgUrl = WebExtensionContext.orgUrl || launch.get(keys.ORG_URL);
            const schema = WebExtensionContext.schema || launch.get(keys.SCHEMA);
            const portalId = launch.get(keys.PORTAL_ID);
            const siteUrl = launch.get(keys.SITE_URL) || WebExtensionContext.websiteUrl;
            // Desktop can match the downloaded folder only when it has both the name and the preview URL.
            // https://github.com/microsoft/powerplatform-vscode/blob/862107917f9946e29483337ddc4a36973ab7170a/src/client/uriHandler/utils/uriHandlerUtils.ts#L52-L60
            const siteName = launch.get(keys.SITE_NAME) || (siteUrl && WebExtensionContext.websiteName);

            // Validate required parameters for desktop URI
            if (!orgUrl || !schema) {
                WebExtensionContext.telemetry.sendErrorTelemetry(
                    webExtensionTelemetryEventNames.WEB_EXTENSION_OPEN_DESKTOP_FAILED,
                    this.buildDesktopUri.name,
                    `Missing required parameters: orgUrl=${!!orgUrl}, schema=${!!schema}`
                );
                return null;
            }

            // Base desktop URI format - this should match the VS Code desktop extension's expected format
            const baseUri = PowerPagesNavigationConstants.urls.DESKTOP_URI_SCHEME;

            // Build query parameters for the desktop extension
            const params = new URLSearchParams();
            params.append(keys.WEBSITE_ID, websiteId);
            params.append(keys.ENV_ID, environmentId);
            params.append(keys.ORG_URL, orgUrl);
            params.append(keys.SCHEMA, schema);

            if (portalId) {
                params.append(keys.PORTAL_ID, portalId);
            }
            if (siteName) {
                params.append(keys.SITE_NAME, siteName);
            }
            if (siteUrl) {
                params.append(keys.SITE_URL, siteUrl);
            }

            // Parsing the full URI decodes %26 and %2B before Desktop can split the query into fields.
            // https://github.com/microsoft/vscode/blob/d08eaec48943b0e5b29966b65fe53a7b09af2785/src/vs/base/common/uri.ts#L271-L284
            return vscode.Uri.parse(baseUri).with({ query: params.toString() });

        } catch (error) {
            WebExtensionContext.telemetry.sendErrorTelemetry(
                webExtensionTelemetryEventNames.WEB_EXTENSION_OPEN_DESKTOP_FAILED,
                this.buildDesktopUri.name,
                `Error building desktop URI: ${error instanceof Error ? error.message : String(error)}`
            );
            return null;
        }
    }
}

export class PowerPagesNode extends vscode.TreeItem {
    constructor(
        public readonly label: string,
        public readonly command: vscode.Command,
        public readonly icon: string | vscode.ThemeIcon
    ) {
        super(label, vscode.TreeItemCollapsibleState.None);

        this.tooltip = this.label;
        this.command = command;
        this.iconPath = typeof icon === 'string' ? this.getIconPath(icon) : icon;
    }

    getIconPath(svgFileName: string) {
        // Check if this icon has theme-specific versions
        const iconName = svgFileName.replace('.svg', '');
        const hasThemeVariants = PowerPagesNavigationConstants.icons.THEME_VARIANTS.includes(iconName);

        if (hasThemeVariants) {
            return {
                light: vscode.Uri.joinPath(WebExtensionContext.extensionUri, PowerPagesNavigationConstants.paths.ASSETS, `${iconName}-icon`, PowerPagesNavigationConstants.paths.LIGHT_ICONS, svgFileName),
                dark: vscode.Uri.joinPath(WebExtensionContext.extensionUri, PowerPagesNavigationConstants.paths.ASSETS, `${iconName}-icon`, PowerPagesNavigationConstants.paths.DARK_ICONS, svgFileName)
            };
        }

        // Fallback to single icon for both themes
        return {
            light: vscode.Uri.joinPath(WebExtensionContext.extensionUri, PowerPagesNavigationConstants.paths.ASSETS, svgFileName),
            dark: vscode.Uri.joinPath(WebExtensionContext.extensionUri, PowerPagesNavigationConstants.paths.ASSETS, svgFileName)
        };
    }
}
