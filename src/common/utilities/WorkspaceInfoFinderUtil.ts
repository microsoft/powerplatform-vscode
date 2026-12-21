/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import {
    WorkspaceFolder
} from 'vscode-languageserver/node';
import { glob } from 'glob';
import * as path from 'path';
import * as fs from 'fs';
import { parse } from 'yaml';
import { GetWebsiteRecordID, sendTelemetryEvent } from '../OneDSLoggerTelemetry/telemetry/telemetry';
import { POWERPAGES_SITE_FOLDER, WEBSITE_YML } from '../constants';

/**
 * Finds portal manifests without blocking the extension host on filesystem I/O.
 * @param workspaceRootFolders Workspace folders to search.
 * @returns Organization URLs and whether their manifests exist.
 */
export async function getPortalsOrgURLs(workspaceRootFolders: WorkspaceFolder[] | null) {
    let output: { orgURL: string; isManifestExists: boolean }[] = [];
    try {
        for (const workspaceRootFolder of workspaceRootFolders || []) {
            // glob v14 returns platform-specific path separators by default; posix: true preserves
            // forward slashes on Windows so the portalconfig path extraction regex below matches cross-platform.
            const manifestFiles = await glob('**/*-manifest.yml', {
                dot: true,
                posix: true,
                cwd: workspaceRootFolder.uri,
                ignore: ['**/node_modules/**', '**/.git/**']
            });
            if (manifestFiles.length == 0) {
                output = [{
                    orgURL: '',
                    isManifestExists: false
                }];
            } else {
                manifestFiles?.forEach(manifestFile => {
                    output.push({
                        orgURL: manifestFile.split("-manifest")[0].replace(/.*[portalconfig]\//, ''),
                        isManifestExists: true
                    });
                })
            }
        }
    } catch (exception) {
        sendTelemetryEvent({ methodName: getPortalsOrgURLs.name, eventName: 'getPortalsOrgURLs', exception: exception as Error });
    }
    return output;
}

export function getWebsiteRecordId(param: { uri: string }[] | string): string {
    try {
        let workspaceFolderPath = "";

        if (Array.isArray(param) && param.length > 0) {
            workspaceFolderPath = param[0].uri;
        }
        else if (typeof param === 'string') {
            workspaceFolderPath = param;
        }

        if (!workspaceFolderPath) {
            return "";
        }

        const websiteYmlPath = path.join(workspaceFolderPath, WEBSITE_YML);
        if (fs.existsSync(websiteYmlPath)) {
            const fileContent = fs.readFileSync(websiteYmlPath, 'utf8');
            const parsedYaml = parse(fileContent);
            if (parsedYaml) {
                // Check for adx_websiteid first, then fallback to id (to support new Git ALM format)
                if (parsedYaml.adx_websiteid) {
                    return parsedYaml.adx_websiteid;
                } else if (parsedYaml.id) {
                    return parsedYaml.id;
                }
            }
        }
    } catch (exception) {
        sendTelemetryEvent({ methodName: getWebsiteRecordId.name, eventName: GetWebsiteRecordID, exception: exception as Error });
    }
    return "";
}

/**
 * Gets the website name from the website.yml file in the specified directory
 * @param workspaceFolderPath The directory path containing website.yml
 * @returns The website name (adx_name or name field), or empty string if not found
 */
export function getWebsiteName(workspaceFolderPath: string): string {
    try {
        if (!workspaceFolderPath) {
            return "";
        }

        // Check for website.yml directly in the folder first
        let websiteYmlPath = path.join(workspaceFolderPath, WEBSITE_YML);
        if (!fs.existsSync(websiteYmlPath)) {
            // Also check inside the .powerpages-site folder
            websiteYmlPath = path.join(workspaceFolderPath, POWERPAGES_SITE_FOLDER, WEBSITE_YML);
        }

        if (fs.existsSync(websiteYmlPath)) {
            const fileContent = fs.readFileSync(websiteYmlPath, 'utf8');
            const parsedYaml = parse(fileContent);
            if (parsedYaml) {
                // Check for adx_name first, then fallback to name (to support different formats)
                if (parsedYaml.adx_name) {
                    return parsedYaml.adx_name;
                } else if (parsedYaml.name) {
                    return parsedYaml.name;
                }
            }
        }
    } catch {
        // Silently fail and return empty string
    }
    return "";
}

export function findWebsiteYmlFolder(startPath: string): string | null {
    let currentPath = startPath;
    while (currentPath) {
        if (fs.existsSync(path.join(currentPath, WEBSITE_YML))) {
            return currentPath;
        }
        const parentPath = path.dirname(currentPath);
        if (parentPath === currentPath) {
            break;
        }
        currentPath = parentPath;
    }
    return null;
}

export function findPowerPagesSiteFolder(startPath: string): string | null {
    let currentPath = startPath;
    while (currentPath) {
        if (fs.existsSync(path.join(currentPath, POWERPAGES_SITE_FOLDER))) {
            return currentPath;
        }
        const parentPath = path.dirname(currentPath);
        if (parentPath === currentPath) {
            break;
        }
        currentPath = parentPath;
    }
    return null;
}

/**
 * Checks if a website.yml file exists in the specified directory
 * @param directoryPath The directory path to check
 * @returns True if website.yml exists, false otherwise
 */
export function hasWebsiteYaml(directoryPath: string): boolean {
    const websiteYamlPath = path.join(directoryPath, WEBSITE_YML);
    return fs.existsSync(websiteYamlPath);
}

/**
 * Gets the path to the website.yml file in the specified directory
 * @param directoryPath The directory path
 * @returns The full path to website.yml
 */
export function getWebsiteYamlPath(directoryPath: string): string {
    return path.join(directoryPath, WEBSITE_YML);
}

/**
 * Gets the path to the .powerpages-site folder in the specified directory
 * @param directoryPath The directory path
 * @returns The full path to .powerpages-site folder
 */
export function getPowerPagesSiteFolderPath(directoryPath: string): string {
    return path.join(directoryPath, POWERPAGES_SITE_FOLDER);
}
