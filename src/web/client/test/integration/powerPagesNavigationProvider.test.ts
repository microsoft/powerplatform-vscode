/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { expect } from "chai";
import sinon from "sinon";
import * as vscode from "vscode";
import { UriHandlerUtils } from "../../../../client/uriHandler/utils/uriHandlerUtils";
import { portalSchemaVersion } from "../../common/constants";
import WebExtensionContext from "../../WebExtensionContext";
import { PowerPagesNavigationProvider } from "../../webViews/powerPagesNavigationProvider";

describe("Power Pages Desktop URI", () => {
    const resolvedName = 'Café 東京 + R&D #1';
    const previewUrl = 'https://site.example.test/?a=1&b=2';
    const sandbox = sinon.createSandbox();
    let parameters: Map<string, string>;
    let schema: portalSchemaVersion | undefined;
    let orgUrl: string;

    beforeEach(() => {
        schema = portalSchemaVersion.V2;
        orgUrl = 'https://example.crm.dynamics.com';
        parameters = new Map([
            ['orgurl', orgUrl],
            ['websiteid', 'site-id'],
            ['organizationid', 'org-id'],
            ['envid', 'env-id'],
            ['websitepreviewid', 'preview-id'],
            ['geo', 'test'],
            ['referrersessionid', 'session-id'],
            ['referrer', 'PowerPagesStudio'],
            ['referrersource', 'CanvasHeader'],
            ['sku', 'test'],
        ]);
        sandbox.stub(WebExtensionContext, 'urlParametersMap').get(() => parameters);
        sandbox.stub(WebExtensionContext, 'websiteName').get(() => resolvedName);
        sandbox.stub(WebExtensionContext, 'orgUrl').get(() => orgUrl);
        sandbox.stub(WebExtensionContext, 'schema').get(() => schema);
        sandbox.stub(WebExtensionContext.telemetry, 'sendErrorTelemetry');
    });

    afterEach(() => sandbox.restore());

    const desktopUri = async () => {
        const provider = new PowerPagesNavigationProvider();
        const uri = await provider['buildDesktopUri']('site-id', 'env-id');
        if (!uri) {
            throw new Error('Expected a Desktop URI');
        }
        // Reproduce VS Code's external opener before Desktop parses the protocol link.
        // https://github.com/microsoft/vscode/blob/d08eaec48943b0e5b29966b65fe53a7b09af2785/src/vs/editor/browser/services/openerService.ts#L258-L266
        return vscode.Uri.parse(encodeURI(uri.toString(true)));
    };

    it("round-trips resolved website metadata without forwarding unrelated launch fields", async () => {
        sandbox.stub(WebExtensionContext, 'websiteUrl').get(() => previewUrl);
        const uri = await desktopUri();
        const parsed = UriHandlerUtils.parseUriParameters(uri);

        expect(parsed.modelVersion).to.equal(2);
        expect(parsed.siteName).to.equal(resolvedName);
        expect(parsed.siteUrl).to.equal(previewUrl);
        expect([...new URLSearchParams(uri.query)]).to.have.deep.members([
            ['websiteid', 'site-id'],
            ['envid', 'env-id'],
            ['orgurl', 'https://example.crm.dynamics.com'],
            ['schema', portalSchemaVersion.V2],
            ['websitepreviewid', 'preview-id'],
            ['websitename', resolvedName],
            ['websitepreviewurl', previewUrl],
        ]);
        expect(parameters.has('websitename')).to.be.false;
        expect(parameters.has('websitepreviewurl')).to.be.false;
    });

    it("uses the resolved name when the launch name is empty", async () => {
        parameters.set('websitename', '');
        parameters.set('websitepreviewurl', previewUrl);

        expect(UriHandlerUtils.parseUriParameters(await desktopUri()).siteName).to.equal(resolvedName);
    });

    it("preserves legacy folder hints without forwarding region or tenant ID", async () => {
        sandbox.stub(WebExtensionContext, 'websiteUrl').get(() => previewUrl);
        parameters.set('websitename', 'Original site');
        parameters.set('websitepreviewurl', 'https://original.example.test/');
        parameters.set('region', 'test');
        parameters.set('tenantid', 'tenant-id');
        const query = new URLSearchParams((await desktopUri()).query);

        expect(query.getAll('websitename')).to.deep.equal(['Original site']);
        expect(query.get('websitepreviewurl')).to.equal('https://original.example.test/');
        expect(query.has('tenantid')).to.be.false;
        expect(query.has('region')).to.be.false;
    });

    it("falls back to legacy organization and model fields without inventing a preview URL", async () => {
        orgUrl = '';
        schema = undefined;
        sandbox.stub(WebExtensionContext, 'websiteUrl').get(() => '');
        parameters.set('schema', 'PortalSchemaV1');
        parameters.set('websitename', 'Original site');

        expect(UriHandlerUtils.parseUriParameters(await desktopUri())).to.include({
            orgUrl: 'https://example.crm.dynamics.com', modelVersion: 1, siteName: 'Original site', siteUrl: null,
        });
    });
});
