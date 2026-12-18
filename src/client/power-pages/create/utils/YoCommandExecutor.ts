/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { execFile } from "child_process";
import { readFileSync, statSync } from "fs";
import * as path from "path";

const GUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Validates that a value is a standard hyphenated Dataverse GUID string.
 * @param value Value read from site YAML metadata.
 * @returns True when the value is a valid GUID string.
 */
export function isValidGuid(value: unknown): value is string {
    return typeof value === "string" && GUID_PATTERN.test(value);
}

/**
 * Captured output from executing a Yeoman generator process.
 */
export interface YoCommandResult {
    stdout: string;
    stderr: string;
}

/**
 * Resolved direct-execution target and argument vector for a Yeoman invocation.
 */
export interface YoProcessInvocation {
    executable: string;
    args: string[];
    env?: NodeJS.ProcessEnv;
}

/**
 * Optional runtime overrides used when resolving a Yeoman invocation.
 */
export interface ResolveYoInvocationDependencies {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    execPath?: string;
    isFile?: (filePath: string) => boolean;
    readFile?: (filePath: string) => string;
}

function defaultIsFile(filePath: string): boolean {
    try {
        return statSync(filePath).isFile();
    } catch {
        return false;
    }
}

function normalizeWin32Path(filePath: string): string {
    return path.win32.normalize(filePath).replace(/[\\/]+$/u, "").toLowerCase();
}

function getWindowsPathEnv(env: NodeJS.ProcessEnv): string {
    return Object.entries(env)
        .filter(([key, value]) => key.toLowerCase() === "path" && Boolean(value))
        .map(([, value]) => value as string)
        .join(";");
}

function isRelativePathInside(baseDir: string, targetPath: string): boolean {
    const relative = path.win32.relative(baseDir, targetPath);
    return Boolean(relative)
        && relative !== ".."
        && !relative.startsWith("..\\")
        && !relative.startsWith("../")
        && !path.win32.isAbsolute(relative);
}

function resolveYoScriptFromShim(
    shimPath: string,
    isFile: (filePath: string) => boolean,
    readFile: (filePath: string) => string
): string | undefined {
    const binDir = path.win32.dirname(shimPath);
    const yoPackageDir = path.win32.resolve(binDir, "..", "yo");
    const packageJsonPath = path.win32.join(yoPackageDir, "package.json");

    if (isFile(packageJsonPath)) {
        try {
            const packageJson = JSON.parse(readFile(packageJsonPath)) as {
                bin?: string | Record<string, string>;
            };
            const binEntry = typeof packageJson.bin === "string"
                ? packageJson.bin
                : packageJson.bin?.yo;
            if (typeof binEntry === "string" && binEntry.trim().length > 0) {
                const resolvedBin = path.win32.resolve(yoPackageDir, binEntry);
                if (isRelativePathInside(yoPackageDir, resolvedBin) && isFile(resolvedBin)) {
                    return resolvedBin;
                }
            }
        } catch {
            // Fall through to the default Yeoman CLI entrypoint path.
        }
    }

    const defaultCliPath = path.win32.join(yoPackageDir, "lib", "cli.js");
    if (isFile(defaultCliPath)) {
        return defaultCliPath;
    }

    return undefined;
}

function resolveWindowsNodeExecutable(
    binDir: string,
    cwd: string,
    env: NodeJS.ProcessEnv,
    execPath: string,
    isFile: (filePath: string) => boolean
): { executable: string; env?: NodeJS.ProcessEnv } {
    const normalizedCwd = normalizeWin32Path(cwd);
    const normalizedBinDir = normalizeWin32Path(binDir);

    // Match npm's cmd-shim lookup for a bundled node.exe next to yo.cmd, excluding the workspace cwd.
    if (normalizedBinDir !== normalizedCwd) {
        const siblingNode = path.win32.join(binDir, "node.exe");
        if (isFile(siblingNode)) {
            return { executable: siblingNode };
        }
    }

    const pathValue = getWindowsPathEnv(env);
    for (const rawDir of pathValue.split(";")) {
        const dir = rawDir.trim().replace(/^"(.*)"$/u, "$1");
        if (!dir || !path.win32.isAbsolute(dir)) {
            continue;
        }
        const normalizedDir = path.win32.normalize(dir);
        if (normalizeWin32Path(normalizedDir) === normalizedCwd) {
            continue;
        }
        for (const ext of [".exe", ".com"]) {
            const candidate = path.win32.join(normalizedDir, `node${ext}`);
            if (isFile(candidate)) {
                return { executable: candidate };
            }
        }
    }

    return {
        executable: execPath,
        env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
    };
}

/**
 * Resolves a shell-free process invocation for a Yeoman generator path.
 * On Windows, `.cmd`/`.bat` shims are resolved to their underlying Node.js CLI script so `cmd.exe` is never invoked.
 *
 * @param yoGenPath Path to the Yeoman executable or Windows `.cmd` shim.
 * @param args Argument vector passed verbatim to Yeoman.
 * @param cwd Working directory for generator execution.
 * @param deps Optional runtime dependencies for testing.
 * @returns Executable, argument vector, and optional environment overrides.
 */
export function resolveYoInvocation(
    yoGenPath: string,
    args: readonly string[],
    cwd: string,
    deps: ResolveYoInvocationDependencies = {}
): YoProcessInvocation {
    if (!yoGenPath || yoGenPath.trim().length === 0 || yoGenPath.includes("\0")) {
        throw new Error("Yeoman generator path is required.");
    }

    for (const arg of args) {
        if (typeof arg !== "string" || arg.includes("\0")) {
            throw new Error("Invalid Yeoman generator argument.");
        }
    }

    const platform = deps.platform ?? process.platform;
    const env = deps.env ?? process.env;
    const execPath = deps.execPath ?? process.execPath;
    const isFile = deps.isFile ?? defaultIsFile;
    const readFile = deps.readFile ?? ((filePath: string) => readFileSync(filePath, "utf8"));

    if (platform !== "win32") {
        return {
            executable: yoGenPath,
            args: [...args],
        };
    }

    if (/\.(?:cmd|bat)$/iu.test(yoGenPath)) {
        const yoScriptPath = resolveYoScriptFromShim(yoGenPath, isFile, readFile);
        if (!yoScriptPath) {
            throw new Error(`Unable to locate Yeoman CLI script for "${yoGenPath}".`);
        }
        const nodeProcess = resolveWindowsNodeExecutable(
            path.win32.dirname(yoGenPath),
            cwd,
            env,
            execPath,
            isFile
        );
        return {
            executable: nodeProcess.executable,
            args: [yoScriptPath, ...args],
            ...(nodeProcess.env ? { env: nodeProcess.env } : {}),
        };
    }

    if (/\.(?:c|m)?js$/iu.test(yoGenPath)) {
        const nodeProcess = resolveWindowsNodeExecutable(
            path.win32.dirname(yoGenPath),
            cwd,
            env,
            execPath,
            isFile
        );
        return {
            executable: nodeProcess.executable,
            args: [yoGenPath, ...args],
            ...(nodeProcess.env ? { env: nodeProcess.env } : {}),
        };
    }

    return {
        executable: yoGenPath,
        args: [...args],
    };
}

/**
 * Executes a Yeoman generator command directly without invoking a shell.
 *
 * @param yoGenPath Path to the Yeoman executable or Windows `.cmd` shim.
 * @param args Argument vector passed verbatim to Yeoman.
 * @param cwd Working directory for generator execution.
 * @param deps Optional runtime dependencies for testing.
 * @returns Captured standard output and standard error.
 */
export function executeYoCommand(
    yoGenPath: string,
    args: readonly string[],
    cwd: string,
    deps?: ResolveYoInvocationDependencies
): Promise<YoCommandResult> {
    return new Promise((resolve, reject) => {
        let invocation: YoProcessInvocation;
        try {
            invocation = resolveYoInvocation(yoGenPath, args, cwd, deps);
        } catch (error) {
            reject(error);
            return;
        }

        try {
            execFile(
                invocation.executable,
                invocation.args,
                {
                    cwd,
                    ...(invocation.env ? { env: invocation.env } : {}),
                    encoding: "utf8",
                    shell: false,
                    windowsHide: true,
                },
                (error, stdout, stderr) => {
                    if (error) {
                        reject(error);
                        return;
                    }
                    resolve({
                        stdout: stdout ?? "",
                        stderr: stderr ?? "",
                    });
                }
            );
        } catch (error) {
            reject(error);
        }
    });
}
