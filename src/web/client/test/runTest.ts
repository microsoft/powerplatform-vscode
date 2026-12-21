/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as path from "path";
import * as fs from "fs";
import * as os from "os";

import { runTests } from "@vscode/test-electron";

async function main() {
    // VS Code creates IPC sockets under the user-data directory. Keeping that
    // directory in the system temp path avoids macOS Unix socket path limits when
    // tests run from long worktree paths.
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "pp-vscode-web-"));

    try {
        // The folder containing the Extension Manifest package.json
        // Passed to `--extensionDevelopmentPath`
        const extensionDevelopmentPath = path.resolve(__dirname, "../../../../");

        // The path to test runner
        // Passed to --extensionTestsPath
        const extensionTestsPath = path.resolve(
            __dirname,
            "./integration/index"
        );

        // Download VS Code, unzip it and run the integration test
        await runTests({
            // Pin to 'stable' rather than 'insiders' so CI runs against a
            // predictable build. 'insiders' pulls whatever was published that
            // day, which historically broke @vscode/test-electron's macOS
            // binary resolution before the resolver was hardened in 3.1.0.
            version: 'stable',
            extensionDevelopmentPath,
            extensionTestsPath,
            launchArgs: [`--user-data-dir=${userDataDir}`]
        });
    } catch (err) {
        console.error("Failed to run tests");
        process.exit(1);
    } finally {
        try {
            fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        } catch {
            // Best-effort temp cleanup; background CLI extraction may still be releasing handles.
        }
    }
}

exports.main = main;
