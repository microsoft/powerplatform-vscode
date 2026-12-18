/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import sinon from "sinon";
import { expect } from "chai";
import {
    dataverseAuthentication,
    getCommonHeaders,
    npsAuthentication,
} from "../../../../common/services/AuthenticationProvider";
import vscode from "vscode";
import * as errorHandler from "../../../../common/utilities/errorHandlerUtil";
import { oneDSLoggerWrapper } from "../../../../common/OneDSLoggerTelemetry/oneDSLoggerWrapper";
import {
    VSCODE_EXTENSION_DATAVERSE_AUTHENTICATION_FAILED,
    VSCODE_EXTENSION_NPS_AUTHENTICATION_FAILED,
    VSCODE_EXTENSION_NPS_AUTHENTICATION_STARTED
} from "../../../../common/services/TelemetryConstants";

describe("Authentication Provider", () => {
    let traceInfoStub: sinon.SinonStub;
    let traceErrorStub: sinon.SinonStub;

    before(() => {
        oneDSLoggerWrapper.instantiate();
    });

    beforeEach(() => {
        traceInfoStub = sinon.stub();
        traceErrorStub = sinon.stub();
        sinon.stub(oneDSLoggerWrapper, "getLogger").returns({
            traceInfo: traceInfoStub,
            traceWarning: sinon.stub(),
            traceError: traceErrorStub,
            featureUsage: sinon.stub(),
        });
    });

    afterEach(() => {
        // Restore the default sandbox here
        sinon.restore();
    });

    it("getHeader", () => {
        const accessToken = "f068ee9f-a010-47b9-b1e1-7e6353730e7d";
        const result = getCommonHeaders(accessToken);
        expect(result.authorization).eq("Bearer " + accessToken);
        expect(result["content-type"]).eq("application/json; charset=utf-8");
        expect(result.accept).eq("application/json");
    });

    it("dataverseAuthentication", async () => {
        const dataverseOrgURL = "f068ee9f-a010-47b9-b1e1-7e6353730e7d";
        const accessToken = "f068ee9f-a010-47b9-b1e1-7e6353730e7d";
        const _mockgetSession = sinon
            .stub(await vscode.authentication, "getSession")
            .resolves({
                accessToken: accessToken,
                account: {} as vscode.AuthenticationSessionAccountInformation,
                id: "",
                scopes: [],
            });

        const result = await dataverseAuthentication(dataverseOrgURL);
        sinon.assert.calledOnce(_mockgetSession);
        expect(result.accessToken).eq("f068ee9f-a010-47b9-b1e1-7e6353730e7d");
        expect(result.userId).empty;
    });

    it("dataverseAuthentication_return_blank_if_accessToken_is_null", async () => {
        const dataverseOrgURL = "f068ee9f-a010-47b9-b1e1-7e6353730e7d";
        const _mockgetSession = sinon
            .stub(await vscode.authentication, "getSession")
            .resolves({
                accessToken: "",
                account: {
                    id: "f068ee9f-a010-47b9-b1e1-7e6353730e7d",
                } as vscode.AuthenticationSessionAccountInformation,
                id: "",
                scopes: [],
            });

        const showErrorDialog = sinon.spy(errorHandler, "showErrorDialog");

        await dataverseAuthentication(dataverseOrgURL);

        sinon.assert.calledWith(
            showErrorDialog,
            "Authorization Failed. Please run again to authorize it"
        );

        sinon.assert.calledTwice(traceErrorStub);
        sinon.assert.calledOnce(showErrorDialog);
        sinon.assert.calledOnce(_mockgetSession);
    });

    it("dataverseAuthentication_return_blank_if_exception_thrown", async () => {
        const errorMessage = "access token not found";
        const dataverseOrgURL = "f068ee9f-a010-47b9-b1e1-7e6353730e7d";
        const _mockgetSession = sinon
            .stub(await vscode.authentication, "getSession")
            .throws({ message: errorMessage });

        const result = await dataverseAuthentication(dataverseOrgURL);

        sinon.assert.calledOnce(traceErrorStub);
        sinon.assert.calledWith(
            traceErrorStub,
            VSCODE_EXTENSION_DATAVERSE_AUTHENTICATION_FAILED,
            errorMessage,
            sinon.match.instanceOf(Error)
        );
        sinon.assert.calledOnce(_mockgetSession);
        expect(result.accessToken).empty;
        expect(result.userId).empty;
    });

    it("npsAuthentication_whenSilentOnlyAndNoSession_shouldNotShowErrorDialog", async () => {
        const _mockgetSession = sinon
            .stub(await vscode.authentication, "getSession")
            .resolves(undefined);

        const showErrorDialog = sinon.spy(errorHandler, "showErrorDialog");

        const result = await npsAuthentication("https://microsoft.onmicrosoft.com/cessurvey/user", true);

        sinon.assert.calledOnce(_mockgetSession);
        sinon.assert.notCalled(showErrorDialog);
        sinon.assert.calledOnceWithExactly(traceInfoStub, VSCODE_EXTENSION_NPS_AUTHENTICATION_STARTED);
        sinon.assert.calledOnce(traceErrorStub);
        expect(result).empty;
    });

    it("npsAuthentication_whenAadsts500014_shouldSuppressErrorDialog", async () => {
        const errorMessage = "AADSTS500014: The service principal for resource 'https://microsoft.onmicrosoft.com/cessurvey' is disabled.";
        const _mockgetSession = sinon
            .stub(await vscode.authentication, "getSession")
            .throws(new Error(errorMessage));

        const showErrorDialog = sinon.spy(errorHandler, "showErrorDialog");

        const result = await npsAuthentication("https://microsoft.onmicrosoft.com/cessurvey/user");

        sinon.assert.calledOnce(_mockgetSession);
        sinon.assert.notCalled(showErrorDialog);
        sinon.assert.calledOnceWithExactly(traceInfoStub, VSCODE_EXTENSION_NPS_AUTHENTICATION_STARTED);
        sinon.assert.calledOnceWithExactly(
            traceErrorStub,
            VSCODE_EXTENSION_NPS_AUTHENTICATION_FAILED,
            errorMessage,
            sinon.match.instanceOf(Error)
        );
        expect(result).empty;
    });
});
