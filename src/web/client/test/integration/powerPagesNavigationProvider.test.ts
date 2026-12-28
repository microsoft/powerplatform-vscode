/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { expect } from "chai";
import sinon from "sinon";
import * as vscode from "vscode";
import { UriHandlerUtils } from "../../../../client/uriHandler/utils/uriHandlerUtils";
import WebExtensionContext from "../../WebExtensionContext";
import * as commonUtil from "../../utilities/commonUtil";
import { PowerPagesNavigationProvider } from "../../webViews/powerPagesNavigationProvider";

describe("Power Pages Desktop URI", () => {
    const resolvedName = 'Café 東京 + R&D #1';
    const previewUrl = 'https://site.example.test/?a=1&b=2';
    const sandbox = sinon.createSandbox();
    let parameters: Map<string, string>;

    beforeEach(() => {
        parameters = new Map([
            ['orgurl', 'https://example.crm.dynamics.com'],
            ['schema', 'PortalSchemaV2'],
            ['region', 'test'],
            ['tenantid', 'tenant-id'],
            ['websitepreviewid', 'preview-id'],
            ['websitepreviewurl', previewUrl],
        ]);
        sandbox.stub(WebExtensionContext, 'urlParametersMap').get(() => parameters);
        sandbox.stub(WebExtensionContext, 'websiteName').get(() => resolvedName);
        sandbox.stub(commonUtil, 'getValidWebsitePreviewUrl').resolves({ websiteUrl: '', isValid: false });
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

    it("round-trips the resolved name and preview URL when the launch link omits the name", async () => {
        const uri = await desktopUri();
        const parsed = UriHandlerUtils.parseUriParameters(uri);

        expect(parsed.siteName).to.equal(resolvedName);
        expect(parsed.siteUrl).to.equal(previewUrl);
        expect([...new URLSearchParams(uri.query)]).to.have.deep.members([
            ['websiteid', 'site-id'],
            ['envid', 'env-id'],
            ...parameters,
            ['websitename', resolvedName],
        ]);
        expect(parameters.has('websitename')).to.be.false;
    });

    it("uses the resolved name when the launch name is empty", async () => {
        parameters.set('websitename', '');

        expect(UriHandlerUtils.parseUriParameters(await desktopUri()).siteName).to.equal(resolvedName);
    });

    it("omits the resolved name when a management app link has no preview URL", async () => {
        parameters.delete('websitepreviewurl');

        const query = new URLSearchParams((await desktopUri()).query);

        expect(query.has('websitename')).to.be.false;
        expect(query.has('websitepreviewurl')).to.be.false;
    });

    it("keeps the name from older links and does not invent a preview URL", async () => {
        parameters.set('websitename', 'Original site');
        expect(UriHandlerUtils.parseUriParameters(await desktopUri()).siteName).to.equal('Original site');

        parameters.delete('websitepreviewurl');
        const query = new URLSearchParams((await desktopUri()).query);

        expect(query.getAll('websitename')).to.deep.equal(['Original site']);
        expect(query.has('websitepreviewurl')).to.be.false;
    });
});
