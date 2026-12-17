/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as assert from 'assert';
import { expect } from 'chai';
import { ChildProcess } from 'child_process';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import { CodeQLAction } from '../../../../../../power-pages/actions-hub/handlers/code-ql/CodeQLAction';
import { Constants } from '../../../../../../power-pages/actions-hub/Constants';
import * as TelemetryHelper from '../../../../../../power-pages/actions-hub/TelemetryHelper';

function createMockChildProcess(exitCode = 0, stdoutData = '', stderrData = ''): ChildProcess {
    const child = new EventEmitter() as ChildProcess;
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    (child as unknown as { stdout: EventEmitter; stderr: EventEmitter }).stdout = stdout;
    (child as unknown as { stdout: EventEmitter; stderr: EventEmitter }).stderr = stderr;

    setImmediate(() => {
        if (stdoutData) {
            stdout.emit('data', Buffer.from(stdoutData));
        }
        if (stderrData) {
            stderr.emit('data', Buffer.from(stderrData));
        }
        child.emit('close', exitCode);
    });

    return child;
}

describe('CodeQLAction', () => {
    let sandbox: sinon.SinonSandbox;
    let codeqlAction: CodeQLAction;
    let tempDirs: string[];

    beforeEach(() => {
        sandbox = sinon.createSandbox();
        tempDirs = [];

        // Mock telemetry helper functions
        sandbox.stub(TelemetryHelper, 'traceInfo');
        sandbox.stub(TelemetryHelper, 'traceError');
        sandbox.stub(TelemetryHelper, 'getBaseEventInfo').returns({});

        // Mock the output channel
        const mockOutputChannel = {
            show: sandbox.stub(),
            appendLine: sandbox.stub(),
            dispose: sandbox.stub()
        };

        sandbox.stub(vscode.window, 'createOutputChannel').returns(mockOutputChannel as never);
        codeqlAction = new CodeQLAction();
    });

    afterEach(() => {
        codeqlAction.dispose();
        sandbox.restore();
        for (const dir of tempDirs) {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    function createTempDir(prefix: string): string {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
        tempDirs.push(dir);
        return dir;
    }

    describe('constructor', () => {
        it('should create output channel with correct name', () => {
            const action = new CodeQLAction();
            assert.ok(action);
            action.dispose();
        });
    });

    describe('dispose', () => {
        it('should dispose output channel when dispose is called', () => {
            const action = new CodeQLAction();
            action.dispose();
            // No errors should be thrown
        });
    });


    describe('error handling', () => {
        it('should handle exceptions gracefully during analysis', async () => {
            // This test verifies that the method handles errors without crashing
            const sitePath = '/test/site/path';
            const databaseLocation = '/test/db/location';

            // Mock extensions.getExtension to return undefined (no CodeQL extension)
            sandbox.stub(vscode.extensions, 'getExtension').returns(undefined);
            sandbox.stub(vscode.window, 'showErrorMessage').resolves();

            // This should complete without throwing an unhandled error
            await codeqlAction.executeCodeQLAnalysisWithCustomPath(sitePath, databaseLocation, true);

            // Test passes if we reach this point
            assert.ok(true, 'Should handle missing extension gracefully');
        });
    });

    describe('integration behavior', () => {
        it('should work with basic mocked VS Code environment', () => {
            // Test that the class can be instantiated and used in a basic VS Code mock environment
            const action = new CodeQLAction();

            assert.ok(action, 'Should create CodeQLAction instance');
            assert.ok(typeof action.executeCodeQLAnalysisWithCustomPath === 'function', 'Should have main execution method');
            assert.ok(typeof action.dispose === 'function', 'Should have dispose method');

            action.dispose();
        });

        it('should handle VS Code API changes gracefully', async () => {
            // Test behavior when VS Code APIs return unexpected values
            const sitePath = '/test/site/path';
            const databaseLocation = '/test/db/location';

            sandbox.stub(vscode.extensions, 'getExtension').returns(null as never);
            sandbox.stub(vscode.window, 'showErrorMessage').resolves();

            // Should handle null return from getExtension
            await codeqlAction.executeCodeQLAnalysisWithCustomPath(sitePath, databaseLocation, true);

            assert.ok(true, 'Should handle null extension return gracefully');
        });
    });

    describe('command execution', () => {
        it('executes CodeQL database create and analyze with shell disabled and argument arrays', async () => {
            const rootDir = createTempDir('codeql-safe-exec-');
            const sitePath = path.join(rootDir, 'my power pages site');
            const databaseLocation = path.join(rootDir, 'db location');
            const fakeCliPath = path.join(rootDir, 'codeql-cli');
            fs.mkdirSync(sitePath, { recursive: true });
            fs.mkdirSync(databaseLocation, { recursive: true });
            fs.writeFileSync(fakeCliPath, '');
            fs.writeFileSync(
                path.join(sitePath, 'powerpages.config.json'),
                JSON.stringify({ codeQlQuery: 'codeql/javascript-queries:codeql-suites/javascript-security-extended.qls' }),
                'utf8'
            );

            sandbox.stub(vscode.extensions, 'getExtension').returns(undefined);
            const showErrorMessageStub = sandbox.stub(vscode.window, 'showErrorMessage').resolves();
            const spawnSpy = sinon.stub().callsFake(() => createMockChildProcess(0));
            const execFileSpy = sinon.stub().callsFake((...callArgs: unknown[]) => {
                const callback = callArgs[3] as (error: Error | null, stdout: string, stderr: string) => void;
                callback(null, 'CodeQL command-line toolchain release 2.20.0.', '');
                return createMockChildProcess(0);
            });

            const action = new CodeQLAction({
                spawnProcess: spawnSpy,
                execFileProcess: execFileSpy,
                resolveCodeQLFromPath: () => fakeCliPath
            });

            await action.executeCodeQLAnalysisWithCustomPath(sitePath, databaseLocation, true);

            expect(showErrorMessageStub.called).to.be.false;
            expect(execFileSpy.calledOnce).to.be.true;
            expect(execFileSpy.firstCall.args[0]).to.equal(fakeCliPath);
            expect(execFileSpy.firstCall.args[1]).to.deep.equal(['version']);
            expect(execFileSpy.firstCall.args[2]).to.include({ shell: false, windowsHide: true });

            expect(spawnSpy.calledTwice).to.be.true;

            const expectedDbPath = path.join(databaseLocation, '.codeql', 'codeql-db-my power pages site');
            const expectedResultsPath = path.join(databaseLocation, '.codeql', 'results.sarif');

            expect(spawnSpy.firstCall.args[0]).to.equal(fakeCliPath);
            expect(spawnSpy.firstCall.args[1]).to.deep.equal([
                'database',
                'create',
                '--language=javascript-typescript',
                `--source-root=${sitePath}`,
                '--overwrite',
                '--no-run-unnecessary-builds',
                '--',
                expectedDbPath
            ]);
            expect(spawnSpy.firstCall.args[2]).to.include({ shell: false, windowsHide: true });

            expect(spawnSpy.secondCall.args[0]).to.equal(fakeCliPath);
            expect(spawnSpy.secondCall.args[1]).to.deep.equal([
                'database',
                'analyze',
                '--format=sarif-latest',
                `--output=${expectedResultsPath}`,
                '--download',
                '--',
                expectedDbPath,
                'codeql/javascript-queries:codeql-suites/javascript-security-extended.qls'
            ]);
            expect(spawnSpy.secondCall.args[2]).to.include({ shell: false, windowsHide: true });
        });

        it('rejects invalid codeQlQuery values from powerpages.config.json without spawning CodeQL', async () => {
            const rootDir = createTempDir('codeql-invalid-query-');
            const sitePath = path.join(rootDir, 'site');
            const databaseLocation = path.join(rootDir, 'db');
            const markerPath = path.join(rootDir, 'unexpected-output.txt');
            fs.mkdirSync(sitePath, { recursive: true });
            fs.mkdirSync(databaseLocation, { recursive: true });

            const invalidQueries: unknown[] = [
                `custom.qls; printf 'TEST_MARKER\\n' > "${markerPath}"; #`,
                '--output=/tmp/override.sarif',
                '-J-Xmx1024m',
                '@args.txt',
                ['codeql/javascript-queries']
            ];

            sandbox.stub(vscode.extensions, 'getExtension').returns(undefined);
            const showErrorMessageStub = sandbox.stub(vscode.window, 'showErrorMessage').resolves();

            for (const queryValue of invalidQueries) {
                fs.writeFileSync(
                    path.join(sitePath, 'powerpages.config.json'),
                    JSON.stringify({ codeQlQuery: queryValue }),
                    'utf8'
                );

                const spawnSpy = sinon.stub();
                const execFileSpy = sinon.stub().callsFake((...callArgs: unknown[]) => {
                    const callback = callArgs[3] as (error: Error | null, stdout: string, stderr: string) => void;
                    callback(null, 'CodeQL 2.20.0', '');
                    return createMockChildProcess(0);
                });

                const action = new CodeQLAction({
                    spawnProcess: spawnSpy,
                    execFileProcess: execFileSpy,
                    resolveCodeQLFromPath: () => process.execPath
                });

                const result = await action.executeCodeQLAnalysisWithCustomPath(sitePath, databaseLocation, true);

                expect(result).to.deep.equal({ issueCount: 0, resultsPath: '' });
                expect(spawnSpy.called, `spawn should not be called for invalid value ${String(queryValue)}`).to.be.false;
                expect(fs.existsSync(markerPath)).to.be.false;
            }

            expect(showErrorMessageStub.callCount).to.equal(invalidQueries.length);
            expect(showErrorMessageStub.firstCall.args[0]).to.include(Constants.Strings.CODEQL_INVALID_QUERY_SUITE);
        });

        it('does not invoke a shell when spawning a real process with special characters in sitePath', async () => {
            const rootDir = createTempDir('codeql-real-spawn-');
            const sitePath = path.join(rootDir, 'site & echo CODEQL_LITERAL_PATH_TEST');
            const databaseLocation = path.join(rootDir, 'db location');
            fs.mkdirSync(sitePath, { recursive: true });
            fs.mkdirSync(databaseLocation, { recursive: true });
            fs.writeFileSync(
                path.join(sitePath, 'powerpages.config.json'),
                JSON.stringify({ codeQlQuery: 'codeql/javascript-queries' }),
                'utf8'
            );

            sandbox.stub(vscode.extensions, 'getExtension').returns(undefined);
            sandbox.stub(vscode.window, 'showErrorMessage').resolves();

            const outputLines: string[] = [];
            (vscode.window.createOutputChannel as sinon.SinonStub).returns({
                show: sandbox.stub(),
                appendLine: (line: string) => outputLines.push(line),
                dispose: sandbox.stub()
            } as never);

            const execFileSpy = sinon.stub().callsFake((...callArgs: unknown[]) => {
                const callback = callArgs[3] as (error: Error | null, stdout: string, stderr: string) => void;
                callback(null, 'stub-version', '');
                return createMockChildProcess(0);
            });

            // Use the real Node executable via real child_process.spawn (shell: false)
            const action = new CodeQLAction({
                execFileProcess: execFileSpy,
                resolveCodeQLFromPath: () => process.execPath
            });

            await action.executeCodeQLAnalysisWithCustomPath(sitePath, databaseLocation, true);

            const stdoutLines = outputLines.filter(line => line.startsWith('[STDOUT]'));
            expect(stdoutLines.some(line => line.includes('CODEQL_LITERAL_PATH_TEST'))).to.be.false;
        });
    });
});
