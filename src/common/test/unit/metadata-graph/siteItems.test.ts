/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { expect } from "chai";
import { findAffectedPages } from "../../../metadata-graph/affectedPages";
import { findFittingLabels } from "../../../metadata-graph/labelLayout";
import { IMetadataGraph, IMetadataGraphEdge, IMetadataGraphNode } from "../../../metadata-graph/metadataGraphModel";
import { MetadataNodeType } from "../../../metadata-graph/metadataTypes";
import { searchItems } from "../../../metadata-graph/searchItems";
import { SiteItems } from "../../../metadata-graph/siteItems";

function createNode(id: string, type: MetadataNodeType = "webPage", name = id): IMetadataGraphNode {
    return { id, type, name, missing: false, canOpen: true };
}

function createGraph(types: Record<string, MetadataNodeType>, references: [string, string][]): IMetadataGraph {
    return {
        siteName: "Contoso",
        nodes: Object.entries(types).map(([id, type]) => createNode(id, type)),
        edges: references.map(([source, target]): IMetadataGraphEdge => ({ source, target, kind: "content", via: ["include"] })),
        mentions: [],
        checkedTypes: []
    };
}

describe("findAffectedPages", () => {
    const graph = createGraph({
        site: "website", home: "webPage", courses: "webPage", about: "webPage", layout: "pageTemplate",
        main: "webTemplate", card: "webTemplate", header: "webTemplate", loop: "webTemplate", role: "webRole"
    }, [
        ["home", "card"], ["courses", "layout"], ["layout", "main"], ["main", "card"], ["about", "home"],
        ["site", "header"], ["header", "loop"], ["loop", "header"], ["home", "site"]
    ]);

    it("should find pages that use an item through others, but not pages that only link to those pages", () => {
        expect(findAffectedPages(graph, "card")).to.deep.equal({
            pages: [{ pageId: "home", throughId: undefined }, { pageId: "courses", throughId: "layout" }],
            isInHeaderOrFooter: false
        });
    });

    it("should recognize what the header uses, also when templates include each other", () => {
        expect(findAffectedPages(graph, "loop")).to.deep.equal({ pages: [], isInHeaderOrFooter: true });
    });

    it("should not answer for items that pages don't show", () => {
        expect(findAffectedPages(graph, "role")).to.equal(undefined);
        expect(findAffectedPages(graph, "home")).to.equal(undefined);
    });
});

describe("searchItems", () => {
    it("should put the names that match best first", () => {
        const names = ["Research", "Site Search", "Search results", "search", "Header/Search", "Home"];
        const nodes = names.map(name => createNode(name));

        expect(searchItems(nodes, " Search ").map(({ name }) => name))
            .to.deep.equal(["search", "Search results", "Site Search", "Header/Search", "Research"]);
        expect(searchItems(nodes, " ")).to.deep.equal([]);
    });
});

describe("findFittingLabels", () => {
    it("should keep the first of the labels that overlap", () => {
        const createBox = (id: string, left: number, top: number, width = 50) => ({ id, left, top, width, height: 10 });

        const ids = findFittingLabels([
            createBox("first", 0, 0), createBox("covered", 40, 5), createBox("beside", 50, 0),
            createBox("wide", -300, 20, 600), createBox("covered by wide", 280, 25)
        ]);

        expect([...ids]).to.deep.equal(["first", "beside", "wide"]);
    });
});

describe("SiteItems", () => {
    it("should combine the references between two items, in the order of the graph", () => {
        const graph = createGraph({ home: "webPage", layout: "pageTemplate", card: "webTemplate" }, []);
        const location = { text: "{% include 'card' %}", line: 2 };
        graph.edges = [
            { source: "home", target: "card", kind: "content", via: ["include"], location },
            { source: "home", target: "card", kind: "configuration", via: ["webtemplateid"] },
            { source: "home", target: "layout", kind: "configuration", via: ["pagetemplateid"] }
        ];
        const site = new SiteItems(graph);

        expect(site.getRelatedItems("home", "source")).to.deep.equal([
            { node: graph.nodes[1], columns: ["pagetemplateid"], location: undefined, kind: "configuration" },
            { node: graph.nodes[2], columns: ["webtemplateid"], location, kind: "configuration" }
        ]);
        expect(site.getCounts("home")).to.deep.equal({ outgoing: 2, incoming: 0 });
        expect(site.getCounts("card")).to.deep.equal({ outgoing: 0, incoming: 1 });
    });
});
