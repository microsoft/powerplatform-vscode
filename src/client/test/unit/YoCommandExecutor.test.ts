/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { expect } from "chai";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
    executeYoCommand,
    isValidGuid,
    resolveYoInvocation,
} from "../../power-pages/create/utils/YoCommandExecutor";

describe("YoCommandExecutor", () => {
    describe("isValidGuid", () => {
        it("accepts standard lowercase and uppercase GUIDs", () => {
            expect(isValidGuid("5b1f4c9e-1111-4222-8333-444444444444")).to.be.true;
            expect(isValidGuid("6C2E5D0F-1111-4222-8333-555555555555")).to.be.true;
        });

        it("rejects shell injection payloads appended to GUIDs", () => {
            expect(
                isValidGuid("8e4a7f2b-1111-4222-8333-777777777777$(id -u > /tmp/EXECUTED-BY-SHELL.txt)")
            ).to.be.false;
            expect(
                isValidGuid('8e4a7f2b-1111-4222-8333-777777777777" & echo EXECUTED-BY-CMD> marker.txt & echo "')
            ).to.be.false;
            expect(isValidGuid("8e4a7f2b-1111-4222-8333-777777777777`whoami`")).to.be.false;
            expect(isValidGuid("8e4a7f2b-1111-4222-8333-777777777777;whoami")).to.be.false;
            expect(isValidGuid("8e4a7f2b-1111-4222-8333-777777777777|whoami")).to.be.false;
            expect(isValidGuid("8e4a7f2b-1111-4222-8333-777777777777\nwhoami")).to.be.false;
            expect(isValidGuid("8e4a7f2b-1111-4222-8333-777777777777\n")).to.be.false;
        });

        it("rejects empty, malformed, braced, and non-string values", () => {
            expect(isValidGuid("")).to.be.false;
            expect(isValidGuid(" 5b1f4c9e-1111-4222-8333-444444444444 ")).to.be.false;
            expect(isValidGuid("{5b1f4c9e-1111-4222-8333-444444444444}")).to.be.false;
            expect(isValidGuid("not-a-guid")).to.be.false;
            expect(isValidGuid(undefined)).to.be.false;
            expect(isValidGuid(null)).to.be.false;
            expect(isValidGuid(12345)).to.be.false;
            expect(isValidGuid({ id: "5b1f4c9e-1111-4222-8333-444444444444" })).to.be.false;
        });
    });

    describe("resolveYoInvocation", () => {
        it("returns the executable and verbatim arguments directly on POSIX platforms", () => {
            const specialPath = '/tmp/site/file"; echo test > "side-effect.txt"; #.html';
            const invocation = resolveYoInvocation(
                "/home/user/.vscode/globalStorage/powerpages/node_modules/.bin/yo",
                ["@microsoft/powerpages:webfile", specialPath, "parent-id"],
                "/tmp/site",
                { platform: "linux" }
            );

            expect(invocation).to.deep.equal({
                executable: "/home/user/.vscode/globalStorage/powerpages/node_modules/.bin/yo",
                args: ["@microsoft/powerpages:webfile", specialPath, "parent-id"],
            });
        });

        it("resolves a Windows yo.cmd shim to node.exe and the yo package bin script without a shell", () => {
            const shimPath = "C:\\storage\\powerpages\\node_modules\\.bin\\yo.cmd";
            const packageJsonPath = "C:\\storage\\powerpages\\node_modules\\yo\\package.json";
            const cliScriptPath = "C:\\storage\\powerpages\\node_modules\\yo\\lib\\cli.js";
            const nodeExePath = "C:\\Program Files\\nodejs\\node.exe";
            const files = new Set([shimPath, packageJsonPath, cliScriptPath, nodeExePath]);

            const invocation = resolveYoInvocation(
                shimPath,
                ["@microsoft/powerpages:webfile", "C:\\workspace\\a&echo test&.html", "parent-id"],
                "C:\\workspace",
                {
                    platform: "win32",
                    env: { Path: "C:\\Program Files\\nodejs" },
                    execPath: "C:\\VSCode\\Code.exe",
                    isFile: (filePath) => files.has(filePath),
                    readFile: () => JSON.stringify({ bin: { yo: "lib/cli.js" } }),
                }
            );

            expect(invocation).to.deep.equal({
                executable: nodeExePath,
                args: [
                    cliScriptPath,
                    "@microsoft/powerpages:webfile",
                    "C:\\workspace\\a&echo test&.html",
                    "parent-id",
                ],
            });
        });

        it("supports a string bin entry in yo package.json on Windows", () => {
            const shimPath = "C:\\storage\\powerpages\\node_modules\\.bin\\yo.cmd";
            const packageJsonPath = "C:\\storage\\powerpages\\node_modules\\yo\\package.json";
            const cliScriptPath = "C:\\storage\\powerpages\\node_modules\\yo\\bin\\yo.js";
            const nodeExePath = "C:\\nodejs\\node.exe";
            const files = new Set([shimPath, packageJsonPath, cliScriptPath, nodeExePath]);

            const invocation = resolveYoInvocation(
                shimPath,
                ["@microsoft/powerpages:webtemplate", "My Template"],
                "C:\\workspace",
                {
                    platform: "win32",
                    env: { PATH: "C:\\nodejs" },
                    execPath: "C:\\VSCode\\Code.exe",
                    isFile: (filePath) => files.has(filePath),
                    readFile: () => JSON.stringify({ bin: "./bin/yo.js" }),
                }
            );

            expect(invocation).to.deep.equal({
                executable: nodeExePath,
                args: [cliScriptPath, "@microsoft/powerpages:webtemplate", "My Template"],
            });
        });

        it("falls back to yo/lib/cli.js when package.json is missing or has a traversal bin path", () => {
            const shimPath = "C:\\storage\\powerpages\\node_modules\\.bin\\yo.cmd";
            const packageJsonPath = "C:\\storage\\powerpages\\node_modules\\yo\\package.json";
            const defaultCliPath = "C:\\storage\\powerpages\\node_modules\\yo\\lib\\cli.js";
            const evilPath = "C:\\storage\\powerpages\\evil.js";
            const nodeExePath = "C:\\nodejs\\node.exe";
            const files = new Set([shimPath, packageJsonPath, defaultCliPath, evilPath, nodeExePath]);

            const invocation = resolveYoInvocation(
                shimPath,
                ["@microsoft/powerpages:webfile", "C:\\workspace\\index.html", "parent-id"],
                "C:\\workspace",
                {
                    platform: "win32",
                    env: { PATH: "C:\\nodejs" },
                    execPath: "C:\\VSCode\\Code.exe",
                    isFile: (filePath) => files.has(filePath),
                    readFile: () => JSON.stringify({ bin: { yo: "../../evil.js" } }),
                }
            );

            expect(invocation.executable).to.equal(nodeExePath);
            expect(invocation.args[0]).to.equal(defaultCliPath);
        });

        it("rejects a Windows .cmd shim when no underlying Yeoman CLI script can be located", () => {
            const shimPath = "C:\\storage\\powerpages\\node_modules\\.bin\\yo.cmd";

            expect(() =>
                resolveYoInvocation(
                    shimPath,
                    ["@microsoft/powerpages:webfile", "C:\\workspace\\index.html", "parent-id"],
                    "C:\\workspace",
                    {
                        platform: "win32",
                        env: { PATH: "C:\\nodejs" },
                        execPath: "C:\\VSCode\\Code.exe",
                        isFile: () => false,
                    }
                )
            ).to.throw(`Unable to locate Yeoman CLI script for "${shimPath}".`);
        });

        it("skips node.exe in the working directory and relative PATH entries on Windows", () => {
            const shimPath = "C:\\storage\\powerpages\\node_modules\\.bin\\yo.cmd";
            const cliScriptPath = "C:\\storage\\powerpages\\node_modules\\yo\\lib\\cli.js";
            const untrustedWorkspaceNode = "C:\\workspace\\node.exe";
            const trustedNode = "C:\\Program Files\\nodejs\\node.exe";
            const files = new Set([shimPath, cliScriptPath, untrustedWorkspaceNode, trustedNode]);

            const invocation = resolveYoInvocation(
                shimPath,
                ["@microsoft/powerpages:webfile", "C:\\workspace\\index.html", "parent-id"],
                "C:\\workspace",
                {
                    platform: "win32",
                    env: { Path: ".;C:\\workspace;\"C:\\Program Files\\nodejs\"" },
                    execPath: "C:\\VSCode\\Code.exe",
                    isFile: (filePath) => files.has(filePath),
                }
            );

            expect(invocation.executable).to.equal(trustedNode);
            expect(invocation.env).to.be.undefined;
        });

        it("falls back to process.execPath with ELECTRON_RUN_AS_NODE when node.exe is not on PATH", () => {
            const shimPath = "C:\\storage\\powerpages\\node_modules\\.bin\\yo.cmd";
            const cliScriptPath = "C:\\storage\\powerpages\\node_modules\\yo\\lib\\cli.js";
            const files = new Set([shimPath, cliScriptPath]);

            const invocation = resolveYoInvocation(
                shimPath,
                ["@microsoft/powerpages:webfile", "C:\\workspace\\index.html", "parent-id"],
                "C:\\workspace",
                {
                    platform: "win32",
                    env: { SYSTEMROOT: "C:\\Windows" },
                    execPath: "C:\\VSCode\\Code.exe",
                    isFile: (filePath) => files.has(filePath),
                }
            );

            expect(invocation.executable).to.equal("C:\\VSCode\\Code.exe");
            expect(invocation.args[0]).to.equal(cliScriptPath);
            expect(invocation.env).to.include({
                SYSTEMROOT: "C:\\Windows",
                ELECTRON_RUN_AS_NODE: "1",
            });
        });

        it("runs direct .js generator scripts through node on Windows", () => {
            const scriptPath = "C:\\storage\\powerpages\\node_modules\\yo\\lib\\cli.js";
            const nodeExePath = "C:\\nodejs\\node.exe";
            const files = new Set([scriptPath, nodeExePath]);

            const invocation = resolveYoInvocation(
                scriptPath,
                ["@microsoft/powerpages:webpage", "home", "parent-id", "template-id"],
                "C:\\workspace",
                {
                    platform: "win32",
                    env: { PATH: "C:\\nodejs" },
                    execPath: "C:\\VSCode\\Code.exe",
                    isFile: (filePath) => files.has(filePath),
                }
            );

            expect(invocation).to.deep.equal({
                executable: nodeExePath,
                args: [scriptPath, "@microsoft/powerpages:webpage", "home", "parent-id", "template-id"],
            });
        });

        it("throws when yoGenPath is empty or contains null bytes", () => {
            expect(() =>
                resolveYoInvocation("", ["@microsoft/powerpages:webfile"], "/tmp")
            ).to.throw("Yeoman generator path is required.");
            expect(() =>
                resolveYoInvocation("/bin/yo\0evil", ["@microsoft/powerpages:webfile"], "/tmp")
            ).to.throw("Yeoman generator path is required.");
            expect(() =>
                resolveYoInvocation("/bin/yo", ["@microsoft/powerpages:webfile", "bad\0arg"], "/tmp")
            ).to.throw("Invalid Yeoman generator argument.");
        });
    });

    describe("executeYoCommand", () => {
        let tempRoot: string;
        let workspaceDir: string;
        let yoCommandPath: string;

        beforeEach(() => {
            tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "yo-exec-test-"));
            workspaceDir = path.join(tempRoot, "workspace");
            const binDir = path.join(tempRoot, "powerpages", "node_modules", ".bin");
            const yoLibDir = path.join(tempRoot, "powerpages", "node_modules", "yo", "lib");
            const yoPkgDir = path.join(tempRoot, "powerpages", "node_modules", "yo");

            fs.mkdirSync(workspaceDir, { recursive: true });
            fs.mkdirSync(binDir, { recursive: true });
            fs.mkdirSync(yoLibDir, { recursive: true });

            const cliScriptPath = path.join(yoLibDir, "cli.js");
            const scriptBody = [
                "#!/usr/bin/env node",
                "process.stdout.write(JSON.stringify(process.argv.slice(2)));",
            ].join("\n");
            fs.writeFileSync(cliScriptPath, scriptBody, "utf8");
            fs.writeFileSync(
                path.join(yoPkgDir, "package.json"),
                JSON.stringify({ name: "yo", bin: { yo: "lib/cli.js" } }),
                "utf8"
            );

            if (process.platform === "win32") {
                yoCommandPath = path.join(binDir, "yo.cmd");
                fs.writeFileSync(yoCommandPath, "@ECHO off\r\nexit /b 1\r\n", "utf8");
            } else {
                fs.chmodSync(cliScriptPath, 0o755);
                yoCommandPath = path.join(binDir, "yo");
                fs.symlinkSync(cliScriptPath, yoCommandPath);
            }
        });

        afterEach(() => {
            fs.rmSync(tempRoot, { recursive: true, force: true });
        });

        it("passes shell metacharacters in arguments verbatim without executing shell commands", async () => {
            const sideEffectFile = path.join(workspaceDir, "side-effect.txt");
            const testInputs = [
                path.join(
                    workspaceDir,
                    'sample.html"; echo test > "side-effect.txt"; #'
                ),
                path.join(
                    workspaceDir,
                    "sample&echo test>side-effect.txt&a.html"
                ),
                path.join(workspaceDir, "$(echo test > side-effect.txt).html"),
                path.join(workspaceDir, "`echo test > side-effect.txt`.html"),
                path.join(workspaceDir, "pipe|echo test > side-effect.txt^&%OS%.html"),
            ];

            for (const fileArg of testInputs) {
                const parentIdArg = 'id"; echo test > side-effect.txt & echo %OS%';
                const result = await executeYoCommand(
                    yoCommandPath,
                    ["@microsoft/powerpages:webfile", fileArg, parentIdArg],
                    workspaceDir
                );

                expect(fs.existsSync(sideEffectFile), `side-effect file must not be created for argument: ${fileArg}`).to.be.false;
                expect(JSON.parse(result.stdout)).to.deep.equal([
                    "@microsoft/powerpages:webfile",
                    fileArg,
                    parentIdArg,
                ]);
            }
        });

        it("rejects when the generator exits with a non-zero status code", async () => {
            const cliScriptPath = path.join(
                tempRoot,
                "powerpages",
                "node_modules",
                "yo",
                "lib",
                "cli.js"
            );
            fs.writeFileSync(
                cliScriptPath,
                "#!/usr/bin/env node\nprocess.stderr.write('boom');\nprocess.exit(2);\n",
                "utf8"
            );
            if (process.platform !== "win32") {
                fs.chmodSync(cliScriptPath, 0o755);
            }

            let caughtError: Error | undefined;
            try {
                await executeYoCommand(
                    yoCommandPath,
                    ["@microsoft/powerpages:webfile", path.join(workspaceDir, "file.html"), "parent-id"],
                    workspaceDir
                );
            } catch (error) {
                caughtError = error as Error;
            }

            expect(caughtError).to.be.instanceOf(Error);
        });
    });

    describe("package.json workspace trust gating", () => {
        const CREATE_COMMANDS = [
            "microsoft-powerapps-portals.webpage",
            "microsoft-powerapps-portals.webfile",
            "microsoft-powerapps-portals.webtemplate",
            "microsoft-powerapps-portals.contentsnippet",
            "microsoft-powerapps-portals.pagetemplate",
        ];

        it("requires isWorkspaceTrusted for all Power Pages create commands in menus", () => {
            const packageJsonPath = path.resolve(__dirname, "../../../../package.json");
            const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, "utf8")) as {
                contributes: {
                    menus: {
                        commandPalette: Array<{ command: string; when?: string }>;
                        "microsoft-powerapps-portals.powerpages": Array<{ command: string; when?: string }>;
                    };
                };
            };

            const commandPalette = packageJson.contributes.menus.commandPalette;
            const explorerSubmenu = packageJson.contributes.menus["microsoft-powerapps-portals.powerpages"];

            for (const commandId of CREATE_COMMANDS) {
                const paletteEntry = commandPalette.find((item) => item.command === commandId);
                expect(paletteEntry, `commandPalette entry for ${commandId}`).to.not.be.undefined;
                expect(paletteEntry?.when).to.include("isWorkspaceTrusted");

                const submenuEntry = explorerSubmenu.find((item) => item.command === commandId);
                expect(submenuEntry, `explorer submenu entry for ${commandId}`).to.not.be.undefined;
                expect(submenuEntry?.when).to.include("isWorkspaceTrusted");
            }
        });
    });
});
