/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { expect } from "chai";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { readSiteMetadata } from "../../power-pages/actions-hub/handlers/metadata-graph/readSiteMetadata";

describe("readSiteMetadata", () => {
    let siteFolder: string;

    const writeFiles = (files: Record<string, string>) => Object.entries(files).forEach(([file, content]) => {
        const filePath = path.join(siteFolder, file);
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, content);
    });

    beforeEach(() => {
        siteFolder = fs.mkdtempSync(path.join(os.tmpdir(), "site-metadata-"));
    });

    afterEach(() => {
        fs.rmSync(siteFolder, { recursive: true, force: true });
    });

    it("should read records with the content files that belong to them", async () => {
        writeFiles({
            "web-pages/home/Home.webpage.yml": "adx_webpageid: root\nadx_name: Home",
            "web-pages/home/Home.webpage.copy.html": "root copy",
            "web-pages/home/Home.en-US.webpage.yml": "adx_webpageid: localized\nadx_name: Home",
            "web-pages/home/Home.en-US.webpage.copy.html": "localized copy",
            "web-pages/home/home.en-US.webpage.summary.html": "localized summary",
            "web-files/theme.css": "body {}",
            "web-files/theme.css.webfile.yml": "adx_webfileid: file\nadx_name: theme.css",
            "server-logics/validate/validate.js": "function get() {}",
            "server-logics/validate/validate.serverlogic.yml": "adx_serverlogicid: logic\nadx_name: validate",
            "sitemarker.yml": "- adx_sitemarkerid: one\n  adx_name: One\n- adx_sitemarkerid: two\n  adx_name: Two",
            "webpagerule.yml": "- adx_name: Members only",
            ".portalconfig/contoso-manifest.yml": "- RecordId: ignored"
        });

        const { records, filesByRecordId, unreadableFiles } = await readSiteMetadata(siteFolder);

        expect(records.map(({ type, name, contents }) => ({ type, name, contents: contents.map(({ text, language }) => `${language}: ${text}`).sort() }))).to.have.deep.members([
            { type: "webPage", name: "Home", contents: ["html: root copy"] },
            { type: "webPage", name: "Home", contents: ["html: localized copy", "html: localized summary"] },
            { type: "webFile", name: "theme.css", contents: ["css: body {}"] },
            { type: "serverLogic", name: "validate", contents: ["javascript: function get() {}"] },
            { type: "siteMarker", name: "One", contents: [] },
            { type: "siteMarker", name: "Two", contents: [] },
            { type: "other", name: "Members only", contents: [] }
        ]);
        expect(filesByRecordId.get("file")).to.deep.equal(
            ["theme.css", "theme.css.webfile.yml"].map(file => path.join(siteFolder, "web-files", file)));
        expect(unreadableFiles).to.deep.equal([]);
    });

    it("should not read web files that are images or very large", async () => {
        writeFiles({
            "web-files/logo.png": "image",
            "web-files/logo.png.webfile.yml": "adx_webfileid: image\nadx_name: logo.png",
            "web-files/app.js": "x".repeat(5 * 1024 * 1024 + 1),
            "web-files/app.js.webfile.yml": "adx_webfileid: app\nadx_name: app.js"
        });

        const { records, unreadableFiles, hasLargeWebFiles } = await readSiteMetadata(siteFolder);

        expect(records.map(({ contents }) => contents)).to.deep.equal([[], []]);
        expect(unreadableFiles).to.deep.equal([]);
        expect(hasLargeWebFiles).to.be.true;
    });

    it("should leave out the source code of single-page application sites", async () => {
        writeFiles({
            "website.yml": "id: site\nname: Contoso",
            "web-files/index.html/index.html": "<div id=root></div>",
            "web-files/index.html/index.html.webfile.yml": "id: file\nname: index.html",
            "source-files/App.tsx.sourcefile.yml": "id: source\nname: App.tsx\npartialurl: src/App.tsx"
        });

        const { records } = await readSiteMetadata(siteFolder);

        expect(records.map(({ name }) => name)).to.have.members(["Contoso", "index.html"]);
    });

    it("should report files that aren't valid YAML and read the rest", async () => {
        writeFiles({
            "webrole.yml": "- adx_webroleid: role\n  adx_name: Members",
            "lists/Broken.list.yml": "adx_name: \"not closed\n  : ["
        });

        const { records, unreadableFiles, unreadableTypes } = await readSiteMetadata(siteFolder);

        expect([...unreadableTypes]).to.deep.equal(["list"]);
        expect(records.map(({ name }) => name)).to.deep.equal(["Members"]);
        expect(unreadableFiles).to.deep.equal([path.join("lists", "Broken.list.yml")]);
    });
});
