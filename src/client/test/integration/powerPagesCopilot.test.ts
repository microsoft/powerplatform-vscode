/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { expect } from "chai";
import * as sinon from "sinon";
import * as vscode from "vscode";
import { PowerPagesCopilot } from "../../../common/copilot/PowerPagesCopilot";
import { ECSFeaturesClient } from "../../../common/ecs-features/ecsFeatureClient";
import { CopilotDisableList, EnableProDevCopilot, EnableProdevCopilotGovernanceCheck } from "../../../common/ecs-features/ecsFeatureGates";
import { oneDSLoggerWrapper } from "../../../common/OneDSLoggerTelemetry/oneDSLoggerWrapper";
import { ArtemisService } from "../../../common/services/ArtemisService";
import { BAPService } from "../../../common/services/BAPService";
import { ServiceEndpointCategory } from "../../../common/services/Constants";
import { PPAPIService } from "../../../common/services/PPAPIService";

describe("Power Pages Copilot regional notice", () => {
    const sandbox = sinon.createSandbox();
    let panel: PowerPagesCopilot | undefined;

    beforeEach(() => {
        Object.defineProperty(globalThis, "IS_DESKTOP", { value: false, configurable: true });
        sandbox.stub(vscode.commands, "registerCommand").returns(new vscode.Disposable(() => undefined));
        sandbox.stub(vscode.commands, "executeCommand").resolves();
        sandbox.stub(vscode.authentication, "getSession").resolves(undefined);
        sandbox.stub(oneDSLoggerWrapper, "getLogger").returns({
            traceInfo: sandbox.stub(),
            traceWarning: sandbox.stub(),
            traceError: sandbox.stub(),
            featureUsage: sandbox.stub(),
        });
        sandbox.stub(BAPService, "getCrossGeoCopilotDataMovementEnabledFlag").resolves(true);
    });

    afterEach(() => {
        panel?.dispose();
        sandbox.restore();
        Reflect.deleteProperty(globalThis, "IS_DESKTOP");
    });

    const loadPanel = async (geoName: string, disabledGeos: string, governanceEnabled = false) => {
        sandbox.stub(ArtemisService, "getArtemisResponse").resolves({
            stamp: ServiceEndpointCategory.PROD,
            response: {
                geoName,
                environment: "prod",
                clusterNumber: "1",
                geoLongName: "",
                clusterCategory: "",
                clusterName: "",
                clusterType: "",
            },
        });
        const getConfig = sandbox.stub(ECSFeaturesClient, "getConfig");
        getConfig.withArgs(EnableProDevCopilot).returns({ ...EnableProDevCopilot.fallback, unsupportedProDevCopilotGeoList: disabledGeos });
        getConfig.withArgs(EnableProdevCopilotGovernanceCheck).returns({ ...EnableProdevCopilotGovernanceCheck.fallback, enableProdevCopilotGovernanceCheck: governanceEnabled });
        getConfig.withArgs(CopilotDisableList).returns(CopilotDisableList.fallback);
        sandbox.stub(PPAPIService, "getGovernanceFlag").resolves(false);

        panel = new PowerPagesCopilot(vscode.Uri.file(__dirname), {} as vscode.ExtensionContext, undefined, {
            orgId: "test-org",
            environmentId: "test-environment",
            environmentName: "Test environment",
            activeOrgUrl: "https://example.test",
        });

        const postMessage = sandbox.stub().resolves(true);
        const onDidReceiveMessage = sandbox.stub();
        const view = {
            webview: { asWebviewUri: (uri: vscode.Uri) => uri, postMessage, onDidReceiveMessage },
        } as unknown as vscode.WebviewView;
        const cancellation = new vscode.CancellationTokenSource();
        try {
            await panel.resolveWebviewView(view, { state: undefined }, cancellation.token);
            postMessage.resetHistory();
            await onDidReceiveMessage.firstCall.args[0]({ type: "webViewLoaded" });
            return postMessage.getCalls().map(call => call.args[0].type);
        } finally {
            cancellation.dispose();
        }
    };

    it("shows the deprecation notice for a regionally blocked EU environment", async () => {
        expect(await loadPanel("eu", "eu,ca", true)).to.deep.equal(["copilotStrings", "DeprecatedInRegion"]);
    });

    it("keeps the existing unavailable message for a regionally blocked non-EU environment", async () => {
        expect(await loadPanel("ca", "eu,ca")).to.deep.equal(["copilotStrings", "Unavailable"]);
    });

    it("does not show the deprecation notice when governance alone blocks an EU environment", async () => {
        expect(await loadPanel("eu", "", true)).to.deep.equal(["copilotStrings", "Unavailable"]);
    });

    it("opens the normal chat panel when the EU region is not blocked", async () => {
        expect(await loadPanel("eu", "ca")).to.include("welcomeScreen").and.not.include("DeprecatedInRegion");
    });
});
