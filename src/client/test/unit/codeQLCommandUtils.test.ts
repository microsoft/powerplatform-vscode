/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { expect } from "chai";
import {
    DEFAULT_CODEQL_QUERY_SUITE,
    buildCodeQLDatabaseAnalyzeArgs,
    buildCodeQLDatabaseCreateArgs,
    formatCodeQLCommandForDisplay,
    getCodeQLCommandType,
    resolveCodeQLFromPath,
    validateCodeQLQuerySuite
} from "../../power-pages/actions-hub/handlers/code-ql/codeQLCommandUtils";

describe("codeQLCommandUtils", () => {
    describe("validateCodeQLQuerySuite", () => {
        it("accepts valid CodeQL pack and query suite specifiers", () => {
            const validPacks = [
                DEFAULT_CODEQL_QUERY_SUITE,
                "codeql/javascript-queries",
                "codeql/javascript-queries:codeql-suites/javascript-security-extended.qls",
                "codeql/javascript-queries@1.2.3",
                "codeql/javascript-queries@^1.2.0:codeql-suites/javascript-code-scanning.qls",
                "codeql/javascript-queries@~1.2.x:Security/CWE-079/Xss.ql",
                "my-org/custom-queries@0.1.0-beta.1:suites/custom_suite.qls",
                "  codeql/javascript-queries:codeql-suites/javascript-security-and-quality.qls  "
            ];

            for (const query of validPacks) {
                expect(validateCodeQLQuerySuite(query), query).to.equal(query.trim());
            }
        });

        it("accepts valid local .ql and .qls file paths", () => {
            const validPaths = [
                "custom.qls",
                "queries/my-query.ql",
                "./queries/custom.qls",
                ".\\queries\\custom.qls",
                "/opt/security/custom.qls",
                "C:\\Users\\Jane Doe\\queries\\custom.qls",
                "C:/Users/dev/queries/custom.ql"
            ];

            for (const query of validPaths) {
                expect(validateCodeQLQuerySuite(query), query).to.equal(query);
            }
        });

        it("rejects query values containing shell metacharacters or control characters", () => {
            const invalidMetacharacterInputs = [
                "custom.qls; echo test > \"output.txt\"; #",
                "custom.qls && echo test",
                "custom.qls || echo test",
                "custom.qls | echo test",
                "custom.qls & echo test",
                "$(echo test).qls",
                "`echo test`.qls",
                "codeql/javascript-queries;echo",
                "codeql/javascript-queries\necho",
                "codeql/javascript-queries\recho",
                "codeql/javascript-queries\0.qls",
                "custom.qls > out.txt",
                "custom.qls < in.txt",
                "custom\"quote.qls",
                "custom'quote.qls",
                "%COMSPEC%.qls"
            ];

            for (const input of invalidMetacharacterInputs) {
                expect(validateCodeQLQuerySuite(input), input).to.be.undefined;
            }
        });

        it("rejects CLI option flags and argfile prefixes", () => {
            const flagInputs = [
                "--output=/tmp/results.sarif",
                "--output=/tmp/results.qls",
                "-J-Xmx1024m",
                "-o",
                "@args.txt",
                "@suite.qls",
                "codeql/javascript-queries --additional-packs=/packs"
            ];

            for (const input of flagInputs) {
                expect(validateCodeQLQuerySuite(input), input).to.be.undefined;
            }
        });

        it("rejects traversal paths, UNC paths, non-query files, and non-strings", () => {
            const invalidInputs: unknown[] = [
                "../escape.qls",
                "queries/../../escape.qls",
                "codeql/javascript-queries:../escape.qls",
                "codeql/javascript-queries:/absolute/path.qls",
                "codeql/js..queries",
                "\\\\server\\share\\query.qls",
                "//server/share/query.qls",
                "queries/not-a-query.txt",
                ".qls",
                "..qls",
                "foo/   /bar.qls",
                "",
                "   ",
                null,
                undefined,
                123,
                true,
                ["codeql/javascript-queries"],
                { query: "codeql/javascript-queries" },
                `codeql/javascript-queries:${"a".repeat(520)}.qls`
            ];

            for (const input of invalidInputs) {
                expect(validateCodeQLQuerySuite(input), String(input)).to.be.undefined;
            }
        });
    });

    describe("buildCodeQLDatabaseCreateArgs", () => {
        it("builds argument array with -- before positional dbPath and preserves special characters verbatim", () => {
            const dbPath = "/tmp/my db/.codeql/codeql-db-site";
            const sitePath = "/tmp/site with spaces; $(id)";

            const args = buildCodeQLDatabaseCreateArgs(dbPath, sitePath);

            expect(args).to.deep.equal([
                "database",
                "create",
                "--language=javascript-typescript",
                `--source-root=${sitePath}`,
                "--overwrite",
                "--no-run-unnecessary-builds",
                "--",
                dbPath
            ]);
        });
    });

    describe("buildCodeQLDatabaseAnalyzeArgs", () => {
        it("builds argument array with -- before positional arguments", () => {
            const dbPath = "C:\\Temp\\my db\\.codeql\\codeql-db-site";
            const resultsPath = "C:\\Temp\\my db\\.codeql\\results.sarif";

            const args = buildCodeQLDatabaseAnalyzeArgs(dbPath, DEFAULT_CODEQL_QUERY_SUITE, resultsPath);

            expect(args).to.deep.equal([
                "database",
                "analyze",
                "--format=sarif-latest",
                `--output=${resultsPath}`,
                "--download",
                "--",
                dbPath,
                DEFAULT_CODEQL_QUERY_SUITE
            ]);
        });

        it("throws when given an invalid query suite", () => {
            expect(() => buildCodeQLDatabaseAnalyzeArgs(
                "/tmp/db",
                "custom.qls; echo test; #",
                "/tmp/results.sarif"
            )).to.throw("Invalid CodeQL query suite specification.");
        });
    });

    describe("getCodeQLCommandType", () => {
        it("classifies commands from args without inspecting paths", () => {
            expect(getCodeQLCommandType(["database", "create", "--", "/tmp/db"])).to.equal("database_create");
            expect(getCodeQLCommandType(["database", "analyze", "--", "/tmp/database create/db", "suite.qls"])).to.equal("database_analyze");
            expect(getCodeQLCommandType(["version"])).to.equal("version");
            expect(getCodeQLCommandType(["unknown"])).to.equal("unknown");
        });
    });

    describe("formatCodeQLCommandForDisplay", () => {
        it("quotes arguments containing whitespace for display only", () => {
            const display = formatCodeQLCommandForDisplay(
                "C:\\Program Files\\codeql\\codeql.exe",
                ["database", "analyze", "--output=C:\\my dir\\results.sarif", "--", "C:\\my dir\\db", "codeql/javascript-queries"]
            );

            expect(display).to.equal(
                "\"C:\\Program Files\\codeql\\codeql.exe\" database analyze \"--output=C:\\my dir\\results.sarif\" -- \"C:\\my dir\\db\" codeql/javascript-queries"
            );
        });
    });

    describe("resolveCodeQLFromPath", () => {
        it("resolves native codeql.exe from Windows PATH while skipping cwd, relative entries, and batch shims", () => {
            const existingFiles = new Set([
                "C:\\workspace\\codeql.exe",
                "C:\\shims\\codeql.cmd",
                "C:\\shims\\codeql.bat",
                "C:\\tools\\codeql\\codeql.exe"
            ]);

            const resolved = resolveCodeQLFromPath(
                "win32",
                ".;C:\\workspace;C:\\shims;\"C:\\tools\\codeql\"",
                "C:\\workspace",
                (filePath) => existingFiles.has(filePath)
            );

            expect(resolved).to.equal("C:\\tools\\codeql\\codeql.exe");
        });

        it("resolves codeql from POSIX PATH while skipping cwd and relative entries", () => {
            const existingFiles = new Set([
                "/untrusted/codeql",
                "/usr/local/bin/codeql"
            ]);

            const resolved = resolveCodeQLFromPath(
                "linux",
                ".:/untrusted:/usr/local/bin",
                "/untrusted",
                (filePath) => existingFiles.has(filePath)
            );

            expect(resolved).to.equal("/usr/local/bin/codeql");
        });

        it("returns undefined when codeql is not found in PATH", () => {
            const resolved = resolveCodeQLFromPath(
                "linux",
                "/usr/local/bin:/usr/bin",
                "/workspace",
                () => false
            );

            expect(resolved).to.be.undefined;
        });
    });
});
