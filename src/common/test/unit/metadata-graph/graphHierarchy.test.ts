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
    /** Describes positions as indented lines. Repeated items end with an asterisk. */
    const describeItems = (hierarchy: GraphHierarchy, items = hierarchy.getRoots(), indent = ""): string[] =>
        items.flatMap(item => [
            `${indent}${item.node?.name ?? `[${item.type}]`}${item.isRepeated ? "*" : ""}`,
            ...describeItems(hierarchy, hierarchy.getChildren(item), `${indent}  `)
        ]);

    const site = createGraph(
        {
            site: "website", home: "webPage", about: "webPage", standard: "pageTemplate", layout: "webTemplate",
            welcome: "contentSnippet", logo: "webFile", unused: "contentSnippet"
        },
        [
            ["home", "site", "websiteid"], ["about", "home", "parentpageid"], ["logo", "home", "parentpageid"],
            ["home", "standard", "pagetemplateid"], ["about", "standard", "pagetemplateid"],
            ["standard", "layout", "webtemplateid"], ["layout", "welcome", "snippets", "content"]
        ]);

    it("should put pages below their parent, and what they use below them", () => {
        expect(describeItems(new GraphHierarchy(site, "structure"))).to.deep.equal([
            "site",
            "  home",
            "    about",
            "      standard",
            "        layout",
            "          welcome",
            "    standard",
            "      layout",
            "        welcome",
            "    logo",
            "[contentSnippet]",
            "  unused"
        ]);
    });

    it("should put pages below the page template that they use", () => {
        const hierarchy = new GraphHierarchy(site, "usage");
        const [group] = hierarchy.getRoots().filter(item => item.type === "pageTemplate");

        expect(describeItems(hierarchy, [group])).to.deep.equal(["[pageTemplate]", "  standard", "    home", "    about"]);
    });

    it("should show links to a page where it's used, but not as part of the site structure", () => {
        const graph = createGraph(
            { site: "website", home: "webPage", about: "webPage" },
            [["home", "site", "websiteid"], ["about", "home", "parentpageid"], ["about", "home", "url", "content"]]);

        expect(describeItems(new GraphHierarchy(graph, "structure"))).to.deep.equal(["site", "  home", "    about"]);
        expect(describeItems(new GraphHierarchy(graph, "usage"))).to.include.members(["  home", "    about"]);
    });

    it("should end loops at the first repeated item", () => {
        const hierarchy = new GraphHierarchy(createGraph(
            { site: "website", header: "webTemplate", menu: "webTemplate", first: "webTemplate", second: "webTemplate" },
            [
                ["site", "header", "headerwebtemplateid"], ["header", "menu", "include", "content"], ["menu", "header", "include", "content"],
                ["first", "second", "include", "content"], ["second", "first", "include", "content"]
            ]), "structure");

        expect(describeItems(hierarchy)).to.deep.equal([
            "site", "  header", "    menu", "      header*", "[webTemplate]", "  first", "    second", "      first*"
        ]);
        expect(hierarchy.getAllExpandableKeys().keys).to.have.lengthOf(6);
    });

    it("should tell an item's container apart from a form that a page uses", () => {
        const hierarchy = new GraphHierarchy(createGraph(
            { page: "webPage", form: "advancedForm", step: "advancedFormStep" },
            [["page", "form", "webform"], ["step", "form", "webform"]]), "structure");

        expect(describeItems(hierarchy)).to.deep.equal(["[webPage]", "  page", "    form", "      step"]);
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

    it("should find the position closest to the top, with the same key each time", () => {
        const getPath = (item?: IHierarchyItem): string[] => item ? [...getPath(item.parent), item.node?.name ?? item.type] : [];
        const item = new GraphHierarchy(site, "structure").findItem("layout");

        expect(getPath(item)).to.deep.equal(["site", "home", "standard", "layout"]);
        expect(new GraphHierarchy(site, "structure").findItem("layout")?.key).to.equal(item?.key);
        expect(new GraphHierarchy(site, "structure").findItem("unknown")).to.equal(undefined);
    });

    it("should first expand the top-level pages, or the pages of each page template", () => {
        const getExpandedNames = (mode: "structure" | "usage") => new GraphHierarchy(site, mode).getInitiallyExpandedKeys()
            .map(key => key.split("\n").pop());

        expect(getExpandedNames("structure")).to.deep.equal(["site", "home"]);
        expect(getExpandedNames("usage")).to.deep.equal(["type:pageTemplate", "standard"]);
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
        expect(keys.map(key => key.split("\n").pop())).to.include.members(["type:pageTemplate", "type:webPage", "template0"]);
    });
});
