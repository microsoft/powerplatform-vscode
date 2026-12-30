/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { expect } from "chai";
import { filterGraph, IGraphElements, IGraphFilter, NodeState } from "../../../metadata-graph/graphFilter";
import { findNodeInDirection, layoutGraph, wrapLabel } from "../../../metadata-graph/graphLayout";
import { ReferenceKind } from "../../../metadata-graph/metadataGraphModel";
import { MetadataNodeType } from "../../../metadata-graph/metadataTypes";
import { finish } from "./finish";

const createGraph = (nodes: [string, MetadataNodeType][], edges: [string, string, ReferenceKind][]): IGraphElements => ({
    nodes: nodes.map(([id, type]) => ({ id, type, name: id, missing: false, canOpen: true })),
    edges: edges.map(([source, target, kind]) => ({ source, target, kind, via: [] }))
});

describe("filterGraph", () => {
    const graph = createGraph(
        [["site", "website"], ["home", "webPage"], ["template", "pageTemplate"], ["snippet", "contentSnippet"], ["about", "webPage"]],
        [["home", "site", "configuration"], ["home", "template", "configuration"], ["home", "snippet", "content"], ["about", "template", "configuration"]]);
    const filter = (options: Partial<IGraphFilter>) => {
        const { nodes, edges } = filterGraph(graph, { hiddenTypes: new Set(), hiddenKinds: new Set(), ...options });
        return { nodes: nodes.map(node => node.id), edgeCount: edges.length };
    };

    it("should hide types together with their references", () => {
        expect(filter({ hiddenTypes: new Set<MetadataNodeType>(["pageTemplate"]) }))
            .to.deep.equal({ nodes: ["site", "home", "snippet", "about"], edgeCount: 2 });
    });

    it("should hide reference kinds but keep the items", () => {
        expect(filter({ hiddenKinds: new Set<ReferenceKind>(["content"]) })).to.deep.equal({
            nodes: ["site", "home", "template", "snippet", "about"], edgeCount: 3
        });
    });

    it("should show the items that are in any of the chosen states", () => {
        const [site, home, template] = graph.nodes;
        const nodes = [site, { ...home, unreferenced: true }, { ...template, missing: true }];
        const getIds = (...states: NodeState[]) => filterGraph({ nodes, edges: graph.edges },
            { hiddenTypes: new Set(), hiddenKinds: new Set(), states: new Set(states) }).nodes.map(node => node.id);

        expect(getIds("unreferenced")).to.deep.equal(["home"]);
        expect(getIds("unreferenced", "missing")).to.deep.equal(["home", "template"]);
        expect(getIds()).to.deep.equal(["site", "home", "template"]);
    });

    it("should follow references in both directions up to the focus depth", () => {
        expect(filter({ focus: { nodeId: "about", depth: 1 } }).nodes).to.deep.equal(["template", "about"]);
        expect(filter({ focus: { nodeId: "about", depth: 2 } }).nodes).to.deep.equal(["home", "template", "about"]);
        expect(filter({ focus: { nodeId: "about", depth: 3 } }).nodes).to.have.lengthOf(5);
    });
});

describe("layoutGraph", () => {
    it("should place every item apart from the others, with unconnected items below the network", () => {
        const pages = Array.from({ length: 30 }, (_, index): [string, MetadataNodeType] => [`page${index}`, "webPage"]);
        const settings = Array.from({ length: 20 }, (_, index): [string, MetadataNodeType] => [`setting${index}`, "siteSetting"]);
        const graph = createGraph(
            [...pages, ["template", "pageTemplate"], ...settings],
            pages.map(([id]) => [id, "template", "configuration"]));

        const positions = finish(layoutGraph(graph));

        expect(positions.size).to.equal(graph.nodes.length);
        const points = [...positions.values()];
        points.forEach((first, index) => points.slice(index + 1).forEach(second =>
            expect(Math.hypot(first.x - second.x, first.y - second.y)).to.be.greaterThan(30)));
        const networkBottom = Math.max(...pages.map(([id]) => positions.get(id)?.y ?? NaN));
        settings.forEach(([id]) => expect(positions.get(id)?.y).to.be.greaterThan(networkBottom));
        expect([...finish(layoutGraph(graph))]).to.deep.equal([...positions]);
    });

    it("should put the last types after the other unconnected items", () => {
        const graph = createGraph(
            [["snippet", "contentSnippet"], ["file", "webFile"], ["setting", "siteSetting"], ["language", "other"]], []);

        const ids = [...finish(layoutGraph(graph, ["siteSetting", "webFile"]))]
            .sort(([, first], [, second]) => first.y - second.y || first.x - second.x)
            .map(([id]) => id);

        expect(ids).to.deep.equal(["snippet", "language", "file", "setting"]);
    });
});

describe("findNodeInDirection", () => {
    const positions = new Map([
        ["center", { x: 0, y: 0 }], ["right", { x: 50, y: 10 }], ["farRight", { x: 90, y: 0 }], ["above", { x: -5, y: -40 }]
    ]);

    it("should move to the closest item in the direction of the arrow", () => {
        expect(findNodeInDirection(positions, "center", "right")).to.equal("right");
        expect(findNodeInDirection(positions, "center", "up")).to.equal("above");
        expect(findNodeInDirection(positions, "farRight", "left")).to.equal("right");
        expect(findNodeInDirection(positions, "center", "down")).to.equal(undefined);
    });
});

describe("wrapLabel", () => {
    it("should split long names into lines without losing text", () => {
        const names = ["Home", "Authentication/OpenIdConnect/AAD/ClientId", "a".repeat(50), "A page with quite a long name"];

        names.forEach(name => {
            const lines = wrapLabel(name);
            expect(lines.join("")).to.equal(name);
            lines.forEach(line => expect(line.trim()).to.have.lengthOf.within(1, 22));
        });
    });
});
