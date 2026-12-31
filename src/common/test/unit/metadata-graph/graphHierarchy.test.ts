/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { expect } from "chai";
import { GraphHierarchy, HIERARCHY_PAGE_SIZE, IHierarchyItem, MAX_EXPANDED_ITEMS } from "../../../metadata-graph/graphHierarchy";
import { ReferenceKind } from "../../../metadata-graph/metadataGraphModel";
import { MetadataNodeType } from "../../../metadata-graph/metadataTypes";

describe("GraphHierarchy", () => {
    type Edge = [source: string, target: string, via: string, kind?: ReferenceKind];
    const createGraph = (nodes: Record<string, MetadataNodeType>, edges: Edge[]) => ({
        nodes: Object.entries(nodes).map(([id, type]) => ({ id, type, name: id, missing: false, canOpen: true })),
        edges: edges.map(([source, target, via, kind = "configuration"]) => ({ source, target, kind, via: [via] }))
    });
    /** Describes positions as indented lines. */
    const describeItems = (hierarchy: GraphHierarchy, items = hierarchy.getRoots(), indent = ""): string[] =>
        items.flatMap(item => [
            `${indent}${item.node?.name ?? `[${item.type}]`}`,
            ...describeItems(hierarchy, hierarchy.getChildren(item), `${indent}  `)
        ]);
    const describeLinks = ({ links }: GraphHierarchy) => links.map(({ source, target }) => `${source} -> ${target}`);

    const site = createGraph(
        {
            site: "website", home: "webPage", about: "webPage", standard: "pageTemplate", layout: "webTemplate",
            welcome: "contentSnippet", unused: "contentSnippet", logo: "webFile", marker: "siteMarker"
        },
        [
            ["home", "site", "websiteid"], ["about", "home", "parentpageid"], ["logo", "home", "parentpageid"],
            ["home", "standard", "pagetemplateid"], ["about", "standard", "pagetemplateid"],
            ["standard", "layout", "webtemplateid"], ["layout", "welcome", "snippets", "content"],
            ["home", "welcome", "snippets", "content"], ["marker", "about", "pageid"], ["home", "about", "url", "content"]
        ]);

    it("should put pages below their parent page, and an item below the only item that uses it", () => {
        const hierarchy = new GraphHierarchy(site, "structure");

        expect(describeItems(hierarchy)).to.deep.equal([
            "site",
            "  home",
            "    about",
            "    logo",
            "  [pageTemplate]",
            "    standard",
            "      layout",
            "  [contentSnippet]",
            "    welcome",
            "    unused",
            "  [siteMarker]",
            "    marker"
        ]);
        expect(describeLinks(hierarchy)).to.deep.equal(
            ["home -> standard", "about -> standard", "layout -> welcome", "home -> welcome", "marker -> about"]);
    });

    it("should put pages below their page template, and an item below the only item that it uses", () => {
        const hierarchy = new GraphHierarchy(site, "usage");

        expect(describeItems(hierarchy)).to.deep.equal([
            "site",
            "  [pageTemplate]",
            "    standard",
            "      home",
            "      about",
            "        marker",
            "  [contentSnippet]",
            "    welcome",
            "      layout",
            "    unused",
            "  [webFile]",
            "    logo"
        ]);
        expect(describeLinks(hierarchy)).to.deep.equal(
            ["home -> site", "about -> home", "logo -> home", "standard -> layout", "home -> welcome", "home -> about"]);
    });

    (["structure", "usage"] as const).forEach(mode => {
        it(`should show every item once, even in loops, when items are arranged by ${mode}`, () => {
            const graph = createGraph(
                { site: "website", header: "webTemplate", menu: "webTemplate", first: "webTemplate", second: "webTemplate", self: "webPage" },
                [
                    ["site", "header", "headerwebtemplateid"], ["header", "menu", "include", "content"], ["menu", "header", "include", "content"],
                    ["first", "second", "include", "content"], ["second", "first", "include", "content"], ["self", "self", "parentpageid"]
                ]);
            const hierarchy = new GraphHierarchy(graph, mode);
            const names = describeItems(hierarchy).map(line => line.trim()).filter(line => !line.startsWith("["));

            expect(hierarchy.getRoots().map(item => item.node?.name)).to.deep.equal(["site"]);
            expect(names).to.have.members(Object.keys({ site: 0, header: 0, menu: 0, first: 0, second: 0, self: 0 }));
        });

        it(`should start with groups when the website is hidden and items are arranged by ${mode}`, () => {
            const nodes = site.nodes.filter(node => node.type !== "website");
            const roots = new GraphHierarchy({ nodes, edges: site.edges.filter(edge => edge.target !== "site") }, mode, site).getRoots();

            expect(roots.map(item => item.node)).to.deep.equal(roots.map(() => undefined));
        });

        it(`should find every item where it's shown when items are arranged by ${mode}`, () => {
            const getPath = (item?: IHierarchyItem): string => item ? `${getPath(item.parent)}/${item.node?.name ?? item.type}` : "";
            const shownKeys = new Map<string, string>();
            const hierarchy = new GraphHierarchy(site, mode);
            const queue = hierarchy.getRoots();
            for (const item of queue) {
                shownKeys.set(getPath(item), item.key);
                queue.push(...hierarchy.getChildren(item));
            }

            for (const node of site.nodes) {
                const item = new GraphHierarchy(site, mode).findItem(node.id);
                expect(item?.node?.name).to.equal(node.name);
                expect(shownKeys.get(getPath(item))).to.equal(item?.key);
            }
            expect(hierarchy.findItem("unknown")).to.equal(undefined);
        });
    });

    it("should keep items in place when filters hide other items, unless what's above them is hidden", () => {
        const nodes = site.nodes.filter(node => node.id !== "layout" && node.id !== "standard");
        const ids = new Set(nodes.map(node => node.id));
        const visible = { nodes, edges: site.edges.filter(({ source, target }) => ids.has(source) && ids.has(target)) };

        // Without the full graph, the snippet would move below the page, because the other item that uses it is hidden.
        expect(describeItems(new GraphHierarchy(visible, "structure", site))).to.include.members(["  [contentSnippet]", "    welcome"]);
        expect(describeItems(new GraphHierarchy(visible, "usage", site))).to.include.members(["  [webPage]", "    home", "    about"]);
    });

    it("should group items of one type only when there are many next to other types", () => {
        const files = Array.from({ length: 21 }, (_, index) => `file${index}`);
        const nodes: Record<string, MetadataNodeType> = { site: "website", home: "webPage", about: "webPage" };
        files.forEach(file => nodes[file] = "webFile");
        const edges: Edge[] = [["home", "site", "websiteid"], ["about", "home", "parentpageid"], ...files.map((file): Edge => [file, "home", "parentpageid"])];
        const getHomeChildren = (hierarchy: GraphHierarchy) =>
            hierarchy.getChildren(hierarchy.findItem("home") as IHierarchyItem).map(item => item.node?.name ?? `[${item.type}] ${item.childIds.length}`);

        expect(getHomeChildren(new GraphHierarchy(createGraph(nodes, edges), "structure"))).to.deep.equal(["about", "[webFile] 21"]);
        delete nodes.about;
        expect(getHomeChildren(new GraphHierarchy(createGraph(nodes, edges.filter(([source]) => source !== "about")), "structure"))).to.deep.equal(files);
    });

    it("should have one group for each type below the website", () => {
        const nodes: Record<string, MetadataNodeType> = { site: "website", header: "webTemplate", orphan: "webPage" };
        const edges: Edge[] = [["site", "header", "headerwebtemplateid"]];
        for (let page = 0; page < 21; page++) {
            nodes[`page${page}`] = "webPage";
            edges.push([`page${page}`, "site", "websiteid"]);
        }
        const hierarchy = new GraphHierarchy(createGraph(nodes, edges), "structure");

        expect(hierarchy.getChildren(hierarchy.getRoots()[0]).map(item => item.node?.name ?? `[${item.type}] ${item.childIds.length}`))
            .to.deep.equal(["header", "[webPage] 22"]);
    });

    it("should first expand the top-level pages, or the pages of each page template", () => {
        const getExpandedNames = (mode: "structure" | "usage") => new GraphHierarchy(site, mode).getInitiallyExpandedKeys()
            .map(key => key.split("\n").pop());

        expect(getExpandedNames("structure")).to.deep.equal(["site", "home"]);
        expect(getExpandedNames("usage")).to.deep.equal(["site", "type:pageTemplate", "standard"]);
    });

    it("should expand the top levels of a site that's too large to expand completely", () => {
        const nodes: Record<string, MetadataNodeType> = {};
        const edges: Edge[] = [];
        for (let template = 0; template < 30; template++) {
            nodes[`template${template}`] = "pageTemplate";
            for (let page = 0; page < 100; page++) {
                nodes[`page${template}-${page}`] = "webPage";
                edges.push([`page${template}-${page}`, `template${template}`, "pagetemplateid"]);
            }
        }
        const hierarchy = new GraphHierarchy(createGraph(nodes, edges), "usage");
        const { keys, isComplete } = hierarchy.getAllExpandableKeys();
        const countItems = (items: IHierarchyItem[]): number => items.length + items
            .filter(item => keys.includes(item.key))
            .reduce((count, item) => count + countItems(hierarchy.getChildren(item).slice(0, HIERARCHY_PAGE_SIZE)), 0);

        expect(isComplete).to.be.false;
        expect(countItems(hierarchy.getRoots())).to.be.within(MAX_EXPANDED_ITEMS / 2, MAX_EXPANDED_ITEMS + hierarchy.getRoots().length);
        expect(keys.map(key => key.split("\n").pop())).to.include.members(["type:pageTemplate", "template0"]);
    });
});
