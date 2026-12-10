/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as fs from 'fs';
import * as path from 'path';

export const DEFAULT_CODEQL_QUERY_SUITE = 'codeql/javascript-queries:codeql-suites/javascript-security-and-quality.qls';

const MAX_CODEQL_QUERY_LENGTH = 512;
const WINDOWS_NATIVE_EXTENSIONS = ['.exe', '.com'];

/**
 * Matches CodeQL pack/query suite specifiers of the form:
 *   scope/name
 *   scope/name@version
 *   scope/name:relative/path
 *   scope/name@version:relative/path
 */
const CODEQL_PACK_QUERY_PATTERN =
    /^[A-Za-z0-9][A-Za-z0-9_-]*\/[A-Za-z0-9][A-Za-z0-9_-]*(?:@(?:[\^~])?[0-9]+(?:\.(?:[0-9]+|[xX])){0,2}(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)?(?::[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*)?$/;

/**
 * Matches local .ql or .qls file paths without shell metacharacters, flags, UNC prefixes, or argfile prefixes.
 */
const CODEQL_LOCAL_FILE_PATTERN =
    /^(?:[A-Za-z]:[\\/]|\/|\.[\\/])?(?:[A-Za-z0-9 ._+-]+[\\/])*[A-Za-z0-9 ._+-]+\.qls?$/;

function hasControlCharacter(value: string): boolean {
    for (let i = 0; i < value.length; i++) {
        const charCode = value.charCodeAt(i);
        if (charCode <= 31 || charCode === 127) {
            return true;
        }
    }
    return false;
}

/**
 * Validates a CodeQL query or query suite value loaded from powerpages.config.json.
 * Accepts CodeQL pack/suite specifiers (`scope/name[@version][:relative/path]`) and
 * local `.ql` or `.qls` file paths without shell metacharacters, CLI flag prefixes,
 * picocli `@` argfile prefixes, UNC prefixes, or `..` traversal segments.
 *
 * @param value Raw value from configuration
 * @returns Trimmed valid query suite string, or undefined if invalid
 */
export function validateCodeQLQuerySuite(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }

    const trimmed = value.trim();
    if (
        trimmed.length === 0
        || trimmed.length > MAX_CODEQL_QUERY_LENGTH
        || hasControlCharacter(trimmed)
        || trimmed.startsWith('-')
        || trimmed.startsWith('@')
    ) {
        return undefined;
    }

    if (CODEQL_PACK_QUERY_PATTERN.test(trimmed)) {
        const colonIndex = trimmed.indexOf(':');
        const packAndVersion = colonIndex >= 0 ? trimmed.slice(0, colonIndex) : trimmed;
        const packPath = colonIndex >= 0 ? trimmed.slice(colonIndex + 1) : undefined;

        if (packAndVersion.includes('..')) {
            return undefined;
        }

        if (packPath !== undefined) {
            const pathSegments = packPath.split('/');
            if (pathSegments.some(segment => segment === '.' || segment === '..')) {
                return undefined;
            }
        }

        return trimmed;
    }

    if (CODEQL_LOCAL_FILE_PATTERN.test(trimmed)) {
        const pathWithoutDrive = trimmed.replace(/^[A-Za-z]:/, '');
        const segments = pathWithoutDrive.split(/[\\/]/).filter(segment => segment.length > 0);
        if (segments.length === 0) {
            return undefined;
        }
        if (segments.some(segment => segment === '..' || segment.trim().length === 0)) {
            return undefined;
        }

        const fileName = segments[segments.length - 1];
        const stem = fileName.replace(/\.qls?$/, '');
        if (!/[A-Za-z0-9]/.test(stem)) {
            return undefined;
        }

        return trimmed;
    }

    return undefined;
}

/**
 * Builds the argument array for `codeql database create` without shell interpolation.
 *
 * @param dbPath Target path for the CodeQL database
 * @param sitePath Source root path for the Power Pages site
 * @returns Argument list to pass directly to `spawn` with `shell: false`
 */
export function buildCodeQLDatabaseCreateArgs(dbPath: string, sitePath: string): string[] {
    return [
        'database',
        'create',
        '--language=javascript-typescript',
        `--source-root=${sitePath}`,
        '--overwrite',
        '--no-run-unnecessary-builds',
        '--',
        dbPath
    ];
}

/**
 * Builds the argument array for `codeql database analyze` without shell interpolation.
 *
 * @param dbPath Path to the CodeQL database
 * @param querySuite Validated query suite or query file path
 * @param resultsPath Destination path for the SARIF results file
 * @returns Argument list to pass directly to `spawn` with `shell: false`
 */
export function buildCodeQLDatabaseAnalyzeArgs(dbPath: string, querySuite: string, resultsPath: string): string[] {
    const validatedQuerySuite = validateCodeQLQuerySuite(querySuite);
    if (!validatedQuerySuite) {
        throw new Error('Invalid CodeQL query suite specification.');
    }

    return [
        'database',
        'analyze',
        '--format=sarif-latest',
        `--output=${resultsPath}`,
        '--download',
        '--',
        dbPath,
        validatedQuerySuite
    ];
}

/**
 * Classifies a CodeQL CLI command from its argument list for telemetry.
 *
 * @param args CodeQL CLI arguments
 * @returns Normalized command type identifier
 */
export function getCodeQLCommandType(args: readonly string[]): string {
    if (args[0] === 'database' && args[1] === 'create') {
        return 'database_create';
    }
    if (args[0] === 'database' && args[1] === 'analyze') {
        return 'database_analyze';
    }
    if (args[0] === 'version') {
        return 'version';
    }
    return 'unknown';
}

function quoteArgForDisplay(arg: string): string {
    return /\s/.test(arg) ? `"${arg}"` : arg;
}

/**
 * Formats an executable and argument list for display in output logs and telemetry.
 * The returned string is for human-readable logging only and must never be passed to a shell.
 *
 * @param executable Path to the CodeQL executable
 * @param args Argument list
 * @returns Formatted display string
 */
export function formatCodeQLCommandForDisplay(executable: string, args: readonly string[]): string {
    return [executable, ...args].map(quoteArgForDisplay).join(' ');
}

function defaultIsExecutableFile(filePath: string, platform: NodeJS.Platform): boolean {
    try {
        if (!fs.statSync(filePath).isFile()) {
            return false;
        }
        if (platform !== 'win32') {
            fs.accessSync(filePath, fs.constants.X_OK);
        }
        return true;
    } catch {
        return false;
    }
}

/**
 * Resolves the native `codeql` executable from absolute PATH entries without searching the current working directory.
 * On Windows, only native `.exe` and `.com` executables are accepted (excluding `.cmd` and `.bat` shims).
 *
 * @param platform Target platform
 * @param environmentPath PATH environment variable value
 * @param currentDirectory Current working directory to exclude from resolution
 * @param isExecutableFile Predicate checking whether a candidate path is an executable file
 * @returns Absolute path to the `codeql` executable, or undefined if not found
 */
export function resolveCodeQLFromPath(
    platform: NodeJS.Platform = process.platform,
    environmentPath: string = process.env.PATH ?? '',
    currentDirectory: string = process.cwd(),
    isExecutableFile: (filePath: string) => boolean = (filePath) => defaultIsExecutableFile(filePath, platform)
): string | undefined {
    const pathApi = platform === 'win32' ? path.win32 : path.posix;
    const delimiter = platform === 'win32' ? ';' : ':';
    const normalizedCurrentDirectory = pathApi.normalize(currentDirectory);
    const candidateNames = platform === 'win32'
        ? WINDOWS_NATIVE_EXTENSIONS.map(extension => `codeql${extension}`)
        : ['codeql'];

    for (const rawDirectory of environmentPath.split(delimiter)) {
        const directory = rawDirectory.trim().replace(/^"(.*)"$/, '$1');
        if (!directory || !pathApi.isAbsolute(directory)) {
            continue;
        }

        const normalizedDirectory = pathApi.normalize(directory);
        const isCurrentDirectory = platform === 'win32'
            ? normalizedDirectory.toLowerCase() === normalizedCurrentDirectory.toLowerCase()
            : normalizedDirectory === normalizedCurrentDirectory;
        if (isCurrentDirectory) {
            continue;
        }

        for (const name of candidateNames) {
            const candidate = pathApi.join(normalizedDirectory, name);
            if (isExecutableFile(candidate)) {
                return candidate;
            }
        }
    }

    return undefined;
}
