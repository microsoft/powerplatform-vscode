/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { expect } from "chai";
import * as sinon from "sinon";
import * as authentication from "../../../../common/services/AuthenticationProvider";
import { PPAPIService } from "../../../../common/services/PPAPIService";
import { ServiceEndpointCategory, WebsiteDataModel } from "../../../../common/services/Constants";
import { IWebsiteDetails } from "../../../../common/services/Interfaces";
import { initializeWebsiteDetails } from "../../extension";
import WebExtensionContext from "../../WebExtensionContext";
import { portalSchemaVersion, queryParameters } from "../../common/constants";
import { PowerPagesNavigationProvider } from "../../webViews/powerPagesNavigationProvider";
import { UriHandlerUtils } from "../../../../client/uriHandler/utils/uriHandlerUtils";
import * as vscode from "vscode";

describe("Website initialization without a hosted site", () => {
    const orgId = '12345678-1234-1234-1234-123456789abc';
    const websiteId = '22345678-1234-1234-1234-123456789abc';
    const environmentId = '32345678-1234-1234-1234-123456789abc';
    const tenantId = '42345678-1234-1234-1234-123456789abc';
    const orgUrl = 'https://example.crm.dynamics.com';
    const sandbox = sinon.createSandbox();
    let parameters: Map<string, string>;
    let fetchStub: sinon.SinonStub;
    let originalContext: Pick<typeof WebExtensionContext,
        'serviceEndpointCategory' | 'websiteId' | 'websiteName' | 'websiteUrl' | 'schema' |
        'siteVisibility' | 'orgUrl' | 'tenantId' | 'organizationId'>;

    beforeEach(() => {
        originalContext = {
            serviceEndpointCategory: WebExtensionContext.serviceEndpointCategory,
            websiteId: WebExtensionContext.websiteId,
            websiteName: WebExtensionContext.websiteName,
            websiteUrl: WebExtensionContext.websiteUrl,
            schema: WebExtensionContext.schema,
            siteVisibility: WebExtensionContext.siteVisibility,
            orgUrl: WebExtensionContext.orgUrl,
            tenantId: WebExtensionContext.tenantId,
            organizationId: WebExtensionContext.organizationId,
        };
        parameters = new Map([
            [queryParameters.ORG_ID, orgId],
            [queryParameters.WEBSITE_ID, websiteId],
            [queryParameters.ENV_ID, environmentId],
            ['orgurl', orgUrl],
            [queryParameters.REFERRER, 'Management'],
            [queryParameters.REFERRER_SOURCE, 'Form'],
            [queryParameters.REFERRER_SESSION_ID, 'session-id'],
            [queryParameters.SOURCE_ATTRIBUTE, 'custom_javascript'],
        ]);
        WebExtensionContext.serviceEndpointCategory = ServiceEndpointCategory.PROD;
        sandbox.stub(PPAPIService, "getAllWebsiteDetails").resolves([]);
        sandbox.stub(authentication, "dataverseAuthentication").resolves({
            accessToken: `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify({ tid: tenantId })).toString('base64url')}.`,
            userId: 'test-user',
        });
        sandbox.stub(vscode.window, "showErrorMessage").resolves();
        sandbox.stub(WebExtensionContext.telemetry, "sendErrorTelemetry");
        fetchStub = sandbox.stub(globalThis, "fetch");
        fetchStub.onFirstCall().resolves(new Response(JSON.stringify({
            OrganizationId: orgId,
        })));
        fetchStub.onSecondCall().resolves(new Response(JSON.stringify({
            powerpagesiteid: websiteId,
            name: 'Inactive site',
        })));
    });

    afterEach(() => {
        Object.assign(WebExtensionContext, originalContext);
        sandbox.restore();
    });

    const desktopParameters = async () => {
        sandbox.stub(WebExtensionContext, 'urlParametersMap').get(() => parameters);
        const provider = new PowerPagesNavigationProvider();
        const uri = await provider['buildDesktopUri'](websiteId, environmentId);
        if (!uri) {
            throw new Error('Expected a Desktop URI');
        }
        return UriHandlerUtils.parseUriParameters(uri);
    };

    it("opens a Dataverse website absent from a successful PPAPI list", async () => {
        WebExtensionContext.websiteUrl = 'https://previous.example.test/';
        const result = await initializeWebsiteDetails(parameters);

        expect(result).to.equal(true);
        expect(WebExtensionContext.websiteId).to.equal(websiteId);
        expect(WebExtensionContext.websiteName).to.equal('Inactive site');
        expect(WebExtensionContext.schema).to.equal(portalSchemaVersion.V2);
        expect(WebExtensionContext.orgUrl).to.equal(orgUrl);
        expect(WebExtensionContext.tenantId).to.equal(tenantId);
        expect(parameters.has(queryParameters.PORTAL_ID)).to.equal(false);
        expect(fetchStub.secondCall.args[0]).to.contain(`powerpagesites(${websiteId})`);
        expect(await desktopParameters()).to.include({ modelVersion: 2, siteName: null, siteUrl: null, orgUrl });
    });

    it("detects a standard-model website without requiring a schema query parameter", async () => {
        fetchStub.onSecondCall().resolves(new Response('', { status: 404 }));
        fetchStub.onThirdCall().resolves(new Response(JSON.stringify({
            adx_websiteid: websiteId,
            adx_name: 'Standard site',
        })));

        expect(await initializeWebsiteDetails(parameters)).to.equal(true);
        expect(WebExtensionContext.schema).to.equal(portalSchemaVersion.V1);
        expect(fetchStub.thirdCall.args[0]).to.contain(`adx_websites(${websiteId})`);
        expect(await desktopParameters()).to.include({ modelVersion: 1, siteName: null, siteUrl: null, orgUrl });
    });

    for (const status of [401, 403, 429, 500]) {
        it(`does not hide Dataverse HTTP ${status} by probing another data model`, async () => {
            fetchStub.onSecondCall().resolves(new Response('', { status }));

            expect(await initializeWebsiteDetails(parameters)).to.equal(false);
            expect(fetchStub.callCount).to.equal(2);
        });
    }

    it("fails when neither data model contains the website record", async () => {
        fetchStub.onSecondCall().resolves(new Response('', { status: 404 }));
        fetchStub.onThirdCall().resolves(new Response('', { status: 404 }));

        expect(await initializeWebsiteDetails(parameters)).to.equal(false);
    });

    it("rejects a Dataverse URL belonging to a different organization", async () => {
        fetchStub.onFirstCall().resolves(new Response(JSON.stringify({
            OrganizationId: environmentId,
        })));

        expect(await initializeWebsiteDetails(parameters)).to.equal(false);
        expect(fetchStub.callCount).to.equal(1);
    });

    it("rejects website metadata for a different record", async () => {
        fetchStub.onSecondCall().resolves(new Response(JSON.stringify({
            powerpagesiteid: environmentId,
            name: 'Wrong site',
        })));

        expect(await initializeWebsiteDetails(parameters)).to.equal(false);
    });

    it("does not fall back when PPAPI fails", async () => {
        (PPAPIService.getAllWebsiteDetails as sinon.SinonStub).rejects(new Error('HTTP 503'));

        expect(await initializeWebsiteDetails(parameters)).to.equal(false);
        expect(fetchStub.called).to.equal(false);
    });

    for (const status of [401, 403, 429, 500]) {
        it(`preserves PPAPI HTTP ${status} instead of treating it as an empty list`, async () => {
            const listStub = PPAPIService.getAllWebsiteDetails as sinon.SinonStub;
            listStub.resetBehavior();
            listStub.callThrough();
            sandbox.stub(authentication, "powerPlatformAPIAuthentication").resolves('test-ppapi-token');
            sandbox.stub(PPAPIService, "getPPAPIServiceEndpoint").resolves('https://api.powerplatform.com/websites');
            fetchStub.onFirstCall().resolves(new Response('', { status }));

            expect(await initializeWebsiteDetails(parameters)).to.equal(false);
            expect(fetchStub.callCount).to.equal(1);
            expect((authentication.dataverseAuthentication as sinon.SinonStub).called).to.equal(false);
        });
    }

    it("rejects a malformed successful PPAPI response", async () => {
        const listStub = PPAPIService.getAllWebsiteDetails as sinon.SinonStub;
        listStub.resetBehavior();
        listStub.callThrough();
        sandbox.stub(authentication, "powerPlatformAPIAuthentication").resolves('test-ppapi-token');
        sandbox.stub(PPAPIService, "getPPAPIServiceEndpoint").resolves('https://api.powerplatform.com/websites');
        fetchStub.onFirstCall().resolves(new Response('{}'));

        expect(await initializeWebsiteDetails(parameters)).to.equal(false);
        expect(fetchStub.callCount).to.equal(1);
    });

    it("fails without legacy organization metadata instead of guessing a Dataverse URL", async () => {
        parameters.delete('orgurl');

        expect(await initializeWebsiteDetails(parameters)).to.equal(false);
        expect(fetchStub.called).to.equal(false);
    });

    const hostedWebsite: IWebsiteDetails = {
        id: 'hosted-site',
        websiteRecordId: websiteId,
        name: 'Hosted site',
        dataModel: WebsiteDataModel.Enhanced,
        dataverseInstanceUrl: orgUrl,
        dataverseOrganizationId: orgId,
        environmentId,
        tenantId,
        siteVisibility: undefined,
        websiteUrl: 'https://example.powerappsportals.com',
        siteManagementUrl: '',
        creator: '',
        createdOn: '',
        languageCode: 'en-US',
        isCodeSite: false,
    };

    it("preserves hosted website initialization without requesting Dataverse metadata", async () => {
        (PPAPIService.getAllWebsiteDetails as sinon.SinonStub).resolves([hostedWebsite]);
        const byId = sandbox.stub(PPAPIService, "getWebsiteDetailsById").resolves(null);

        expect(await initializeWebsiteDetails(parameters)).to.equal(true);
        expect(WebExtensionContext.websiteName).to.equal('Hosted site');
        expect(parameters.get(queryParameters.PORTAL_ID)).to.equal('hosted-site');
        expect(await desktopParameters()).to.include({
            modelVersion: 2, siteName: hostedWebsite.name, siteUrl: hostedWebsite.websiteUrl,
        });
        expect(byId.called).to.be.false;
        expect(fetchStub.called).to.equal(false);
    });

    it("uses the initial hosting lookup for Desktop without a second preview request", async () => {
        parameters.set(queryParameters.PORTAL_ID, 'hosted-site');
        parameters.delete('orgurl');
        const byId = sandbox.stub(PPAPIService, 'getWebsiteDetailsById').resolves({
            ...hostedWebsite, dataModel: WebsiteDataModel.Standard,
        });

        expect(await initializeWebsiteDetails(parameters)).to.equal(true);
        expect(await desktopParameters()).to.include({
            modelVersion: 1, siteName: hostedWebsite.name, siteUrl: hostedWebsite.websiteUrl, orgUrl,
        });
        expect(byId.calledOnce).to.be.true;
        expect(fetchStub.called).to.be.false;
    });

    it("uses PPAPI organization metadata when the inactive-site launch has no organization URL", async () => {
        parameters.delete('orgurl');
        (PPAPIService.getAllWebsiteDetails as sinon.SinonStub).resolves([
            { ...hostedWebsite, websiteRecordId: environmentId },
        ]);

        expect(await initializeWebsiteDetails(parameters)).to.equal(true);
        expect(WebExtensionContext.websiteId).to.equal(websiteId);
        expect(WebExtensionContext.orgUrl).to.equal(orgUrl);
    });

    it("does not authenticate to an insecure Dataverse URL", async () => {
        parameters.set('orgurl', 'http://example.crm.dynamics.com');

        expect(await initializeWebsiteDetails(parameters)).to.equal(false);
        expect((authentication.dataverseAuthentication as sinon.SinonStub).called).to.equal(false);
        expect(fetchStub.called).to.equal(false);
    });

    it("does not fall back when the hosted-site picker is canceled", async () => {
        (PPAPIService.getAllWebsiteDetails as sinon.SinonStub).resolves([hostedWebsite, { ...hostedWebsite, id: 'other-host' }]);
        sandbox.stub(vscode.window, "showQuickPick").resolves(undefined);

        expect(await initializeWebsiteDetails(parameters)).to.equal(false);
        expect(fetchStub.called).to.equal(false);
    });

    it("does not fall back when an explicit hosting ID cannot be resolved", async () => {
        parameters.set(queryParameters.PORTAL_ID, 'hosted-site');
        sandbox.stub(PPAPIService, "getWebsiteDetailsById").resolves(null);

        expect(await initializeWebsiteDetails(parameters)).to.equal(false);
        expect(fetchStub.called).to.equal(false);
    });
});
