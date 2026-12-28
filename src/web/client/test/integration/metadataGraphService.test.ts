/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { expect } from "chai";
import sinon from "sinon";
import { buildMetadataGraph } from "../../../../common/metadata-graph/buildMetadataGraph";
import { fetchSiteMetadata, IDataverseSiteMetadata } from "../../services/metadataGraphService";
import * as commonUtil from "../../utilities/commonUtil";
import WebExtensionContext from "../../WebExtensionContext";

describe("metadataGraphService", () => {
    const id = (value: number) => `00000000-0000-0000-0000-${String(value).padStart(12, "0")}`;
    const siteId = id(99);
    let requestUrls: string[];

    const stubResponses = (getResponse: (url: string) => object | undefined) => {
        sinon.stub(WebExtensionContext.concurrencyHandler, "handleRequest").callsFake(async request => {
            const url = String(request);
            requestUrls.push(url);
            const body = getResponse(url);
            const response = { ok: body !== undefined, status: body ? 200 : 400, json: async () => body, text: async () => "", clone: () => response };
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            return response as any;
        });
    };
    const getEdges = async ({ records, unavailableTypes }: IDataverseSiteMetadata) => {
        const { graph } = await buildMetadataGraph(records, { siteName: "", unavailableTypes });
        const names = new Map(graph.nodes.map(node => [node.id, node.name]));
        return graph.edges.map(edge => `${names.get(edge.source)} -> ${names.get(edge.target)}`);
    };

    beforeEach(() => {
        requestUrls = [];
        sinon.stub(WebExtensionContext, "orgUrl").get(() => "https://contoso.crm.dynamics.com/");
        sinon.stub(WebExtensionContext, "websiteId").get(() => siteId);
    });

    afterEach(() => {
        sinon.restore();
    });

    describe("enhanced data model", () => {
        const page = { powerpagecomponentid: id(1), name: "Home", powerpagecomponenttype: 2, content: JSON.stringify({ pagetemplateid: id(2), copy: "{{ snippets['Welcome'] }}" }) };
        const pageTemplate = { powerpagecomponentid: id(2), name: "Default", powerpagecomponenttype: 6, content: "{}" };
        const snippet = { powerpagecomponentid: id(3), name: "Welcome", powerpagecomponenttype: 7, content: "not JSON" };
        const permission = { powerpagecomponentid: id(4), name: "Read", powerpagecomponenttype: 18, content: "{}" };
        const role = { powerpagecomponentid: id(5), name: "Members", powerpagecomponenttype: 11, content: "{}" };
        const site = { powerpagesiteid: siteId, name: "Contoso", content: "{}" };

        beforeEach(() => {
            sinon.stub(commonUtil, "isPortalVersionV2").returns(true);
        });

        it("should combine every page of components with role assignments", async () => {
            stubResponses(url => {
                if (url.includes("/powerpagesites(")) {
                    return site;
                }
                if (url.includes("$expand")) {
                    return { value: [{ powerpagecomponentid: id(4), powerpagecomponent_powerpagecomponent: [{ powerpagecomponentid: id(5) }] }] };
                }
                return url === "https://next" ? { value: [snippet, permission, role] } : { value: [page, pageTemplate], "@odata.nextLink": "https://next" };
            });

            const metadata = await fetchSiteMetadata();

            expect(await getEdges(metadata)).to.have.members(["Home -> Contoso", "Home -> Default", "Home -> Welcome", "Read -> Members"]);
            expect(metadata.unavailableTypes.size).to.equal(0);
            expect(requestUrls[0]).to.match(/^https:\/\/contoso\.crm\.dynamics\.com\/api\/data\/v9\.2\//);
        });

        it("should report role assignments as unavailable only when the content doesn't include them", async () => {
            let permissionContent = "{}";
            stubResponses(url => url.includes("$expand") ? undefined
                : url.includes("/powerpagesites(") ? site : { value: [{ ...permission, content: permissionContent }, role] });

            expect([...(await fetchSiteMetadata()).unavailableTypes]).to.deep.equal(["webRole"]);

            permissionContent = JSON.stringify({ adx_entitypermission_webrole: [id(5)] });
            const metadata = await fetchSiteMetadata();
            expect(metadata.unavailableTypes.size).to.equal(0);
            expect(await getEdges(metadata)).to.deep.equal(["Read -> Members"]);
        });
    });

    describe("standard data model", () => {
        beforeEach(() => {
            sinon.stub(commonUtil, "isPortalVersionV2").returns(false);
        });

        it("should read child rows, and continue when a table isn't available", async () => {
            stubResponses(url => {
                if (url.includes("/adx_websites(")) {
                    return { adx_websiteid: siteId, adx_name: "Contoso" };
                }
                if (url.includes("/adx_serverlogics")) {
                    return undefined;
                }
                if (url.includes("/adx_webpages")) {
                    return { value: [{ adx_webpageid: id(1), adx_name: "Home", _adx_pagetemplateid_value: null }] };
                }
                if (url.includes("/adx_weblinksets")) {
                    return { value: [{ adx_weblinksetid: id(2), adx_name: "Main", adx_weblinkset_weblink: [{ adx_weblinkid: id(3), adx_name: "Go home", _adx_weblinksetid_value: id(2), _adx_pageid_value: id(1) }] }] };
                }
                return { value: [] };
            });

            const metadata = await fetchSiteMetadata();

            expect(await getEdges(metadata)).to.have.members(["Home -> Contoso", "Main -> Home"]);
            expect([...metadata.unavailableTypes]).to.deep.equal(["serverLogic"]);
            const settingsUrl = requestUrls.find(url => url.includes("/adx_sitesettings"));
            expect(settingsUrl).to.include("$select=adx_sitesettingid,adx_name").and.not.include("adx_value");
        });

        it("should fail when nothing can be loaded", async () => {
            stubResponses(url => url.includes("/adx_websites(") ? { adx_websiteid: siteId, adx_name: "Contoso" } : undefined);

            let error: Error | undefined;
            await fetchSiteMetadata().catch(reason => error = reason);

            expect(error?.message).to.equal("Every site metadata request failed.");
        });
    });
});
