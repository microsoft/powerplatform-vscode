/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as vscode from 'vscode';
import { spawn } from 'child_process';
import * as fs from 'fs-extra';
import * as path from 'path';
import { PORTAL_YEOMAN_GENERATOR_PACKAGE_NAME, PORTAL_YEOMAN_GENERATOR_PACKAGE_TARBALL_NAME } from '../../common/constants';
import { CliAcquisitionContext } from './CliAcquisitionContext';
import { glob } from 'glob';
import commandExists from 'command-exists';
import { oneDSLoggerWrapper } from '../../common/OneDSLoggerTelemetry/oneDSLoggerWrapper';
import { resolveCommandFromPath } from '../uriHandler/utils/agentHostCommandProbe';
import { isLaunchableFile } from '../uriHandler/utils/agentHostSearchPath';

declare const __GENERATOR_PACKAGE_VERSION__: string | undefined;

const INSTALL_EVENT = 'PowerPagesGeneratorInstallComplete';
const MAX_STDERR_CHARS = 2048;

export type IGeneratorAcquisitionContext = Pick<CliAcquisitionContext,
    'extensionPath' | 'globalStorageLocalPath' | 'withGeneratorInstallProgress' | 'showInformationMessage' | 'showErrorMessage'>;

/** Keep the diagnostic code separate from npm output, which can contain local paths and registry details. */
class GeneratorInstallError extends Error {
    constructor(readonly code: string, message: string) {
        super(message);
    }
}

/** Installs the Power Pages generator and its local Yeoman executable. */
export class GeneratorAcquisition implements vscode.Disposable {
    private readonly _ppagesGlobalPath: string;
    private readonly _installedPackageJson: string;
    private readonly _generatorVersion: string;
    private readonly _yoCommandPath: string;
    private _disposed = false;

    public constructor(private readonly _context: IGeneratorAcquisitionContext) {
        this._ppagesGlobalPath = path.resolve(_context.globalStorageLocalPath, 'powerpages');
        this._installedPackageJson = path.resolve(this._ppagesGlobalPath, 'package.json');
        this._yoCommandPath = path.join(this._ppagesGlobalPath, 'node_modules', '.bin', process.platform === 'win32' ? 'yo.cmd' : 'yo');
        this._generatorVersion = (typeof __GENERATOR_PACKAGE_VERSION__ !== 'undefined' && __GENERATOR_PACKAGE_VERSION__) || '1.0.0';
    }

    public dispose(): void {
        this._disposed = true;
    }

    /**
     * @returns The local yo path once the requested generator is ready, or null on failure.
     */
    public async ensureInstalled(): Promise<string | null> {
        try {
            await fs.ensureDir(this._ppagesGlobalPath);
            const tgzFolder = path.join(this._context.extensionPath, 'dist', 'powerpages');
            const packages = await glob(`${PORTAL_YEOMAN_GENERATOR_PACKAGE_TARBALL_NAME}*.tgz`, { cwd: tgzFolder });
            const version = packages.length ? `file:${path.join(tgzFolder, packages.sort()[0])}` : this._generatorVersion;
            const previous = await fs.pathExists(this._installedPackageJson)
                ? await fs.readFile(this._installedPackageJson, 'utf8')
                : undefined;

            if (previous && this.getInstalledVersion(previous) === version && await fs.pathExists(this._yoCommandPath)) {
                return this._yoCommandPath;
            }

            // Node version managers can expose only npm.exe. Resolve once in PATH
            // order, without letting a workspace file supply the installer.
            const npm = process.platform === 'win32'
                ? resolveCommandFromPath('npm', process.platform, process.env.PATH, '.exe;.cmd',
                    candidate => isLaunchableFile(candidate) && !vscode.workspace.getWorkspaceFolder(vscode.Uri.file(candidate)))
                : await commandExists('npm').catch(() => undefined);
            if (this._disposed) {
                return null;
            }
            if (!npm) {
                this._context.showErrorMessage(vscode.l10n.t({
                    message: 'Cannot install Power Pages generator. Please install npm and try again.',
                    comment: ["Do not translate 'npm'"]
                }));
                return null;
            }
            await this._context.withGeneratorInstallProgress(version, progress => this.install(npm, version, previous, progress));
            if (this._disposed) {
                return null;
            }
            oneDSLoggerWrapper.getLogger().traceInfo(INSTALL_EVENT, { cliVersion: this._generatorVersion });
            this._context.showInformationMessage(vscode.l10n.t("The Power Pages generator is ready."));
            return this._yoCommandPath;
        } catch (error) {
            if (!this._disposed) {
                const reason = error instanceof Error && 'code' in error ? String(error.code) : 'GeneratorInstallFailed';
                oneDSLoggerWrapper.getLogger().traceError(INSTALL_EVENT, reason, new Error(reason), { cliVersion: this._generatorVersion });
                this._context.showErrorMessage(vscode.l10n.t({
                    message: "Cannot install Power Pages generator: {0}",
                    args: [error instanceof Error ? error.message : String(error)],
                    comment: ["{0} represents the error message returned from the exception"]
                }));
            }
            return null;
        }
    }

    private getInstalledVersion(manifest: string): string | undefined {
        try {
            return JSON.parse(manifest)?.dependencies?.[PORTAL_YEOMAN_GENERATOR_PACKAGE_NAME];
        } catch {
            // A partial manifest from an interrupted install needs to be rebuilt.
            return undefined;
        }
    }

    private async install(
        npm: string,
        version: string,
        previous: string | undefined,
        progress: vscode.Progress<{ message: string }>
    ): Promise<void> {
        await fs.writeJson(this._installedPackageJson, {
            name: 'PowerPages VSCODE',
            version: '1.0.0',
            dependencies: {
                yo: '4.3.1',
                [PORTAL_YEOMAN_GENERATOR_PACKAGE_NAME]: version
            }
        });
        try {
            await this.runNpmInstall(npm);
            progress.report({ message: vscode.l10n.t("Verifying the Power Pages generator installation...") });
            if (!await fs.pathExists(this._yoCommandPath)) {
                throw new GeneratorInstallError('MissingYo', vscode.l10n.t("npm finished, but the Yeoman executable is missing."));
            }
        } catch (error) {
            // An old yo shim can survive a failed upgrade. Don't let the new manifest
            // turn that failure into a cache hit the next time VS Code starts.
            const restore = previous === undefined
                ? fs.unlink(this._installedPackageJson)
                : fs.writeFile(this._installedPackageJson, previous, 'utf8');
            await restore.catch((restoreError: NodeJS.ErrnoException) => {
                const reason = restoreError.code ?? 'RestoreFailed';
                oneDSLoggerWrapper.getLogger().traceError('PowerPagesGeneratorManifestRestoreFailed', reason, new Error(reason));
            });
            throw error;
        }
    }

    private runNpmInstall(npm: string): Promise<void> {
        return new Promise((resolve, reject) => {
            // Only .cmd shims need a shell. Expand the resolved path inside quotes
            // so paths like C:\Node & tools\npm.cmd stay out of the command string.
            // https://nodejs.org/api/child_process.html#spawning-bat-and-cmd-files-on-windows
            const shim = process.platform === 'win32' && path.extname(npm) === '.cmd';
            const child = spawn(shim ? '"%POWERPAGES_NPM_CMD%" install' : npm, shim ? [] : ['install'], {
                cwd: this._ppagesGlobalPath,
                shell: shim,
                env: shim ? { ...process.env, POWERPAGES_NPM_CMD: npm } : process.env,
                windowsHide: true,
                stdio: ['ignore', 'ignore', 'pipe'],
            });
            let stderr = '';
            child.stderr.setEncoding('utf8');
            child.stderr.on('data', (chunk: string) => {
                stderr = (stderr + chunk).slice(-MAX_STDERR_CHARS);
            });
            child.once('error', reject);
            child.once('close', (code, signal) => {
                if (code === 0) {
                    resolve();
                    return;
                }
                const reason = signal
                    ? vscode.l10n.t("npm install stopped with signal {0}.", signal)
                    : vscode.l10n.t("npm install failed with exit code {0}.", String(code));
                reject(new GeneratorInstallError(signal ?? `NpmExitCode${code}`, `${reason} ${stderr.trim()}`.trim()));
            });
        });
    }
}
