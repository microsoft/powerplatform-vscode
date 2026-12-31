/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { expect } from "chai";
import { buildMetadataGraph, IMetadataGraphOptions, IMetadataGraphResult } from "../../../metadata-graph/buildMetadataGraph";
import { ContentLanguage, getContentLanguage } from "../../../metadata-graph/contentComments";
import { createMetadataRecord, IMetadataRecord } from "../../../metadata-graph/metadataRecord";
import { MetadataNodeType, MetadataRecordType } from "../../../metadata-graph/metadataTypes";

describe("buildMetadataGraph", () => {
    const id = (value: number) => `00000000-0000-0000-0000-${String(value).padStart(12, "0")}`;
    const record = (type: MetadataRecordType, fields: Record<string, unknown>, contents: string[] = [], language: ContentLanguage = "html"): IMetadataRecord =>
        createMetadataRecord(type, fields, { id: JSON.stringify(fields), name: "unnamed" }, contents.map(text => ({ text, language })));
    const build = (records: IMetadataRecord[], options: Partial<IMetadataGraphOptions> = {}) =>
        buildMetadataGraph(records, { siteName: "Contoso", ...options });
    const describeEdges = ({ graph }: IMetadataGraphResult) => {
        const names = new Map(graph.nodes.map(node => [node.id, `${node.type}:${node.name}`]));
        return graph.edges.map(edge => `${names.get(edge.source)} -> ${names.get(edge.target)} (${edge.kind}: ${edge.via.join(", ")})`);
    };

    it("should connect the same references in every metadata format", async () => {
        const formats: Record<string, unknown>[][] = [
            [{ adx_webpageid: id(1), adx_name: "Home", adx_pagetemplateid: id(2) }, { adx_pagetemplateid: id(2), adx_name: "Default" }],
            [{ id: id(1), name: "Home", pagetemplateid: id(2) }, { id: id(2), name: "Default" }],
            [{ mspp_webpageid: id(1), mspp_name: "Home", mspp_pagetemplateid: id(2) }, { mspp_pagetemplateid: id(2), mspp_name: "Default" }],
            [{ adx_webpageid: id(1), adx_name: "Home", _adx_pagetemplateid_value: id(2).toUpperCase() }, { adx_pagetemplateid: id(2), adx_name: "Default" }]
        ];

        for (const [page, pageTemplate] of formats) {
            expect(describeEdges(await build([record("webPage", page), record("pageTemplate", pageTemplate)])))
                .to.deep.equal(["webPage:Home -> pageTemplate:Default (configuration: pagetemplateid)"]);
        }
    });

    it("should merge localized pages, translated snippets, and web links into one node", async () => {
        const result = await build([
            record("webPage", { adx_webpageid: id(1), adx_name: "Home" }),
            record("webPage", { adx_webpageid: id(2), adx_name: "Home", adx_rootwebpageid: id(1) }, ["{{ snippets['Welcome'] }}"]),
            record("contentSnippet", { adx_contentsnippetid: id(3), adx_name: "Welcome" }),
            record("contentSnippet", { adx_contentsnippetid: id(4), adx_name: "Welcome" }),
            record("webLinkSet", { adx_weblinksetid: id(5), adx_name: "Main" }),
            record("webLink", { adx_weblinkid: id(6), adx_name: "Go home", adx_weblinksetid: id(5), adx_pageid: id(2) })
        ]);

        expect(result.graph.nodes.map(node => node.name)).to.deep.equal(["Home", "Welcome", "Main"]);
        expect(describeEdges(result)).to.deep.equal([
            "webPage:Home -> contentSnippet:Welcome (content: snippets)",
            "webLinkSet:Main -> webPage:Home (configuration: pageid)"
        ]);
        expect(result.recordIdsByNodeId.get(id(1))).to.deep.equal([id(1), id(2)]);
        expect(result.recordIdsByNodeId.get(id(3))).to.deep.equal([id(3), id(4)]);
    });

    it("should keep a localized page whose root page isn't available", async () => {
        const { graph } = await build([record("webPage", { adx_webpageid: id(2), adx_name: "Home", adx_rootwebpageid: id(1) })]);

        expect(graph.nodes.map(node => node.name)).to.deep.equal(["Home"]);
    });

    it("should support templates that include each other", async () => {
        const result = await build([
            record("webTemplate", { adx_webtemplateid: id(1), adx_name: "Page Header", adx_source: "{% include 'Card' %}" }),
            record("webTemplate", { adx_webtemplateid: id(2), adx_name: "Card", adx_source: "{% include 'page_header' %}{% include 'Card' %}" })
        ]);

        expect(describeEdges(result)).to.deep.equal([
            "webTemplate:Page Header -> webTemplate:Card (content: include)",
            "webTemplate:Card -> webTemplate:Page Header (content: include)"
        ]);
    });

    it("should show missing items once, but not built-in templates, uncertain names, or types that didn't load", async () => {
        const template = record("webTemplate", {
            adx_webtemplateid: id(1), adx_name: "A",
            adx_source: "{% include 'Gone' %}{% include 'gone' %}{% include 'breadcrumbs' %}{{ snippets.Maybe }}{{ settings['X'] }}"
        });

        const { graph } = await build([template], { unavailableTypes: new Set<MetadataRecordType>(["siteSetting"]) });

        expect(graph.nodes.filter(node => node.missing).map(node => `${node.type}:${node.name}:${node.canOpen}`))
            .to.deep.equal(["webTemplate:Gone:false"]);
        expect(graph.edges).to.have.lengthOf(1);
    });

    it("should give pages and web files their full URL, unless a page above them isn't available", async () => {
        const { graph } = await build([
            record("webPage", { adx_webpageid: id(1), adx_name: "Home", adx_partialurl: "/" }),
            record("webPage", { adx_webpageid: id(2), adx_name: "About", adx_partialurl: "about", adx_parentpageid: id(1) }),
            record("webFile", { adx_webfileid: id(3), adx_name: "Logo", adx_partialurl: "logo.svg", adx_parentpageid: id(2) }),
            record("webPage", { adx_webpageid: id(4), adx_name: "Orphan", adx_partialurl: "orphan", adx_parentpageid: id(9) }),
            record("webPage", { adx_webpageid: id(5), adx_name: "Loop", adx_partialurl: "loop", adx_parentpageid: id(5) }),
            record("webTemplate", { adx_webtemplateid: id(6), adx_name: "Card", adx_partialurl: "card" })
        ]);

        expect(Object.fromEntries(graph.nodes.map(({ name, url }) => [name, url]))).to.deep.equal(
            { Home: "/", About: "/about", Logo: "/about/logo.svg", Orphan: undefined, Loop: undefined, Card: undefined });
    });

    it("should connect content to web files by their full URL", async () => {
        const result = await build([
            record("webPage", { adx_webpageid: id(1), adx_name: "Home", adx_partialurl: "/" }, ["<img src='~/docs/Logo.svg?v=1'><img src='/logo.svg'>"]),
            record("webPage", { adx_webpageid: id(2), adx_name: "Docs", adx_partialurl: "docs", adx_parentpageid: id(1) }),
            record("webFile", { adx_webfileid: id(3), adx_name: "logo.svg", adx_partialurl: "logo.svg", adx_parentpageid: id(2) })
        ]);

        expect(describeEdges(result).filter(edge => edge.includes("content")))
            .to.deep.equal(["webPage:Home -> webFile:logo.svg (content: url)"]);
    });

    it("should connect content to pages, with relative and language-specific URLs", async () => {
        const result = await build([
            record("webPage", { adx_webpageid: id(1), adx_name: "Home", adx_partialurl: "/" }, ["<a href='docs/'>Docs</a><a href='/en-US/docs/faq'>FAQ</a>"]),
            record("webPage", { adx_webpageid: id(2), adx_name: "Docs", adx_partialurl: "docs", adx_parentpageid: id(1) }, ["<a href='../'>Home</a><img src='./a.png'>"]),
            record("webPage", { adx_webpageid: id(3), adx_name: "FAQ", adx_partialurl: "faq", adx_parentpageid: id(2) }),
            record("webFile", { adx_webfileid: id(4), adx_name: "a.png", adx_partialurl: "a.png", adx_parentpageid: id(2) }),
            record("webTemplate", { adx_webtemplateid: id(5), adx_name: "Nav", adx_source: "<a href='docs'>Docs</a><a href='{{ '/docs' | escape }}'>Docs</a>" })
        ]);

        expect(describeEdges(result).filter(edge => edge.includes("content"))).to.deep.equal([
            "webPage:Home -> webPage:Docs (content: url)",
            "webPage:Home -> webPage:FAQ (content: url)",
            "webPage:Docs -> webPage:Home (content: url)",
            "webPage:Docs -> webFile:a.png (content: url)",
            "webTemplate:Nav -> webPage:Docs (content: url)"
        ]);
    });

    it("should connect a page to the items that it chooses for the templates that it includes", async () => {
        const template = (key: number, name: string, source: string) =>
            record("webTemplate", { adx_webtemplateid: id(key), adx_name: name, adx_source: source });
        const snippet = (key: number, name: string) => record("contentSnippet", { adx_contentsnippetid: id(key), adx_name: name });
        const result = await build([
            record("webPage", { adx_webpageid: id(1), adx_name: "Home" }, ["{% assign footer = 'Hours' %}{% include 'Card' title: 'Welcome' part: 'Banner' %}"]),
            record("webPage", { adx_webpageid: id(2), adx_name: "About" }, ["{% include 'Card' %}"]),
            template(3, "Card", "{{ snippets['Own'] }}{{ snippets[title] }}{% include part %}{% assign own = 'Own' %}{% include 'Inner' text: title %}"),
            template(4, "Inner", "{{ snippets[text] }}{{ snippets[footer] }}{{ snippets[own] }}{% include 'Card' %}"),
            template(5, "Banner", ""),
            snippet(6, "Hours"), snippet(7, "Own"), snippet(8, "Welcome")
        ]);

        expect(describeEdges(result).filter(edge => edge.startsWith("webPage"))).to.deep.equal([
            "webPage:Home -> webTemplate:Card (content: include)",
            "webPage:About -> webTemplate:Card (content: include)",
            "webPage:Home -> contentSnippet:Welcome (content: snippets)",
            "webPage:Home -> webTemplate:Banner (content: include)",
            "webPage:Home -> contentSnippet:Hours (content: snippets)"
        ]);
        expect(result.graph.nodes.filter(node => node.missing)).to.have.lengthOf(0);
    });

    it("should connect scripts to the cloud flows that they start", async () => {
        const result = await build([
            record("webTemplate", { adx_webtemplateid: id(1), adx_name: "Contact" }, [`fetch("/_api/cloudflow/v1.0/trigger/${id(3)}")`]),
            record("other", { id: id(2), name: "Send email", flowapiurl: `/_api/cloudflow/v1.0/trigger/${id(3)}` })
        ]);

        expect(describeEdges(result)).to.deep.equal(["webTemplate:Contact -> other:Send email (content: id)"]);
    });

    it("should find IDs in nested settings and role lists", async () => {
        const result = await build([
            record("list", { adx_entitylistid: id(1), adx_name: "Courses", adx_settings: `{"Create":{"Form":{"Id":"${id(2)}"}}}` }),
            record("basicForm", { adx_entityformid: id(2), adx_name: "Create course" }),
            record("tablePermission", { adx_entitypermissionid: id(3), adx_entityname: "Read", adx_entitypermission_webrole: [{ adx_webroleid: id(4) }] }),
            record("webRole", { adx_webroleid: id(4), adx_name: "Members" })
        ]);

        expect(describeEdges(result)).to.deep.equal([
            "list:Courses -> basicForm:Create course (configuration: settings)",
            "tablePermission:Read -> webRole:Members (configuration: entitypermission_webrole)"
        ]);
    });

    it("should connect the website to its templates and top-level pages only", async () => {
        const result = await build([
            record("website", { adx_websiteid: id(1), adx_name: "Site", adx_headerwebtemplateid: id(2) }),
            record("webTemplate", { adx_webtemplateid: id(2), adx_name: "Header", adx_websiteid: id(1) }),
            record("webPage", { adx_webpageid: id(3), adx_name: "Home", adx_websiteid: id(1) }),
            record("webPage", { adx_webpageid: id(4), adx_name: "About", adx_websiteid: id(1), adx_parentpageid: id(3) })
        ]);

        expect(result.graph.siteName).to.equal("Site");
        expect(describeEdges(result)).to.deep.equal([
            "website:Site -> webTemplate:Header (configuration: headerwebtemplateid)",
            "webPage:Home -> website:Site (configuration: websiteid)",
            "webPage:About -> webPage:Home (configuration: parentpageid)"
        ]);
    });

    it("should never derive anything from site setting values", async () => {
        const { graph } = await build([record("siteSetting", {
            adx_sitesettingid: id(1), adx_name: "ClientSecret", adx_value: "{{ snippets['hunter2'] }}"
        })]);

        expect(graph.nodes.map(node => node.name)).to.deep.equal(["ClientSecret"]);
        expect(JSON.stringify(graph)).not.to.include("hunter2");
    });

    describe("usage", () => {
        const home = record("webPage", { adx_webpageid: id(1), adx_name: "Home", adx_partialurl: "/" });
        const template = (value: number, name: string, source: string, fields = {}) =>
            record("webTemplate", { adx_webtemplateid: id(value), adx_name: name, ...fields }, [source]);
        const file = (value: number, url: string, ...contents: string[]) =>
            record("webFile", { adx_webfileid: id(value), adx_name: url.split("/").pop(), adx_partialurl: url, adx_parentpageid: id(1) }, contents, getContentLanguage(url));
        const getUnreferencedNames = ({ graph }: IMetadataGraphResult) =>
            graph.nodes.filter(node => node.unreferenced).map(node => node.name);
        const describeMentions = ({ graph }: IMetadataGraphResult) => {
            const names = new Map(graph.nodes.map(node => [node.id, node.name]));
            return graph.mentions.map(({ source, target, location }) => `${names.get(source)} -> ${names.get(target)} (${location.text})`);
        };

        it("should locate the code that makes each reference", async () => {
            const { graph } = await build([
                template(1, "Page", "<main>\n  {% include 'Card' title: 'Hours' %}\n</main>"),
                template(2, "Card", "{{ snippets[title] }}"),
                record("contentSnippet", { adx_contentsnippetid: id(3), adx_name: "Hours" }),
                record("pageTemplate", { adx_pagetemplateid: id(4), adx_name: "Default", adx_webtemplateid: id(1) })
            ]);

            const include = { text: "{% include 'Card' title: 'Hours' %}", line: 1 };
            expect(graph.edges.map(({ source, target, location }) => [source, target, location])).to.have.deep.members([
                [id(1), id(2), include],
                // The page chooses the snippet, so the location is in the page and not in the template that shows it.
                [id(1), id(3), include],
                [id(4), id(1), undefined]
            ]);
        });

        it("should mark items that nothing refers to, unless Power Pages uses them by itself", async () => {
            const result = await build([
                home,
                template(2, "Used", ""),
                template(3, "Unused", "{% include 'Used' %}{% include 'Unused' %}"),
                record("contentSnippet", { adx_contentsnippetid: id(4), adx_name: "Account/SignIn/PageTitle" }),
                record("contentSnippet", { adx_contentsnippetid: id(5), adx_name: "Old offer" }),
                record("pageTemplate", { adx_pagetemplateid: id(6), adx_name: "Default", adx_isdefault: true }),
                record("pageTemplate", { adx_pagetemplateid: id(7), adx_name: "Old", adx_isdefault: false }),
                record("siteSetting", { adx_sitesettingid: id(8), adx_name: "Search/Enabled" }),
                file(9, "custom.css"),
                file(10, "old.png")
            ]);

            expect(getUnreferencedNames(result)).to.deep.equal(["Old", "Unused", "Old offer", "old.png"]);
        });

        it("should mark style sheets in apps, because Power Pages doesn't add them to the page", async () => {
            const result = await build([home, file(2, "index.html", "<link href='/assets/new.css'>"), file(3, "assets/new.css"), file(4, "assets/old.css")]);

            expect(getUnreferencedNames(result)).to.deep.equal(["old.css"]);
        });

        it("should connect web files that refer to each other from their own folder or the root of the site", async () => {
            const result = await build([
                home,
                file(2, "assets/app.js", "import('./page.js');\nload(['assets/late.js'])"),
                file(3, "assets/page.js", "const image = '../img/a.png'; const text = '{% include \"Card\" %}';"),
                file(4, "assets/late.js"),
                file(5, "img/a.png")
            ]);

            expect(describeEdges(result).filter(edge => edge.includes("(content"))).to.deep.equal([
                "webFile:app.js -> webFile:page.js (content: url)",
                "webFile:app.js -> webFile:late.js (content: url)",
                "webFile:page.js -> webFile:a.png (content: url)"
            ]);
        });

        it("should not mark anything when references might be missing", async () => {
            const records = [home, template(2, "A", ""), file(3, "a.png")];

            const incomplete = await build(records, { unavailableTypes: new Set<MetadataRecordType>(["webPage"]) });
            const withoutFileContent = await build(records, { uncheckedTypes: new Set<MetadataNodeType>(["webFile"]) });

            expect([getUnreferencedNames(incomplete), incomplete.graph.checkedTypes]).to.deep.equal([[], []]);
            expect(getUnreferencedNames(withoutFileContent)).to.deep.equal(["A"]);
        });

        it("should find where the names of unreferenced items are mentioned, but not in comments", async () => {
            const result = await build([
                home,
                template(2, "Sale banner", ""),
                template(3, "Card", ""),
                template(4, "Layout", "{% comment %}{% include 'Sale banner' %}{% endcomment %}<!-- Sale banner -->\n<p>Card</p>"),
                template(5, "Menu", "my Sale banner-2\nconst name = 'Card';"),
                template(6, "Offers", "{% comment %}Sale banner{% endcomment %}\n<p>Sale banner {{ page.title }}</p>"),
                file(7, "badge-1.png"),
                file(8, "badge-2.png"),
                file(9, "app.js", "// badge-1.png, badge-2.png\nconst text = 'Card';\nconst badges = 'my-badge-1.png badge-1.png'.split(' ');"),
                record("siteSetting", { adx_sitesettingid: id(10), adx_name: "Secret", adx_value: "Sale banner" }),
                record("webPage", { adx_webpageid: id(11), adx_name: "About", adx_customjavascript: "/* 'Card' */", adx_customcss: "/* 'Card' */" })
            ]);

            expect(describeMentions(result)).to.deep.equal([
                "Menu -> Card (const name = 'Card';)",
                "Offers -> Sale banner (<p>Sale banner {{ page.title }}</p>)",
                "app.js -> badge-1.png (const badges = 'my-badge-1.png badge-1.png'.split(' ');)"
            ]);
        });

        it("should mark a file that's only used in comments", async () => {
            const result = await build([
                home,
                template(2, "Layout", "<!-- <img src='/old.png'> --><img src='/new.png'>"),
                record("pageTemplate", { adx_pagetemplateid: id(3), adx_name: "Default", adx_webtemplateid: id(2), adx_isdefault: true }),
                file(4, "old.png"),
                file(5, "new.png")
            ]);

            expect(getUnreferencedNames(result)).to.deep.equal(["old.png"]);
        });
    });
});
