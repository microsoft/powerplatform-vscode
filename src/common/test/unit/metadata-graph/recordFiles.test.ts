/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { expect } from "chai";
import { findLocation } from "../../../metadata-graph/contentLocation";
import { findRecordOffset, isMainFile, orderFiles } from "../../../metadata-graph/recordFiles";

describe("orderFiles", () => {
    const cases: [description: string, files: string[], expectedFirst: string][] = [
        ["the copy that visitors see for a web page", [
            "/site/web-pages/home/Home.webpage.copy.html", "/site/web-pages/home/Home.webpage.yml",
            "/site/web-pages/home/content-pages/Home.en-US.webpage.custom_javascript.js",
            "/site/web-pages/home/content-pages/Home.en-US.webpage.summary.html",
            "/site/web-pages/home/content-pages/Home.en-US.webpage.copy.html"
        ], "/site/web-pages/home/content-pages/Home.en-US.webpage.copy.html"],
        ["the metadata of a form instead of its script", ["/f/Contact.basicform.custom_javascript.js", "/f/Contact.basicform.yml"], "/f/Contact.basicform.yml"],
        ["the content of a web file", ["/w/theme.css.webfile.yml", "/w/theme.css"], "/w/theme.css"],
        ["the script of server logic", ["/s/validate.serverlogic.yml", "/s/validate.js"], "/s/validate.js"],
        ["the copy of a page in VS Code for the Web", ["/p/Home.en-US.customcss.css", "/p/Home.en-US.customjs.js", "/p/Home.en-US.webpage.copy.html"], "/p/Home.en-US.webpage.copy.html"]
    ];

    cases.forEach(([description, files, expectedFirst]) => {
        it(`should offer ${description} first`, () => {
            expect(orderFiles(files, file => file)[0]).to.equal(expectedFirst);
        });
    });
});

describe("findRecordOffset", () => {
    const list = "# Settings\n- adx_name: One\n  adx_sitesettingid: AAA\n- adx_name: Two\n  adx_sitesettingid: BBB\n";

    it("should find a record in a list by its ID", () => {
        expect(findRecordOffset(list, ["bbb"])).to.equal(list.indexOf("- adx_name: Two"));
    });

    it("should find a record without an ID column by its position", () => {
        expect(findRecordOffset("- adx_name: Draft\r\n- adx_name: Published\r\n", ["publishingstate.yml#1"])).to.equal(19);
    });

    it("should not slow down when a file starts with blank lines", () => {
        const blankLines = "\n".repeat(30);

        expect(findRecordOffset(`${blankLines}adx_name: One`, ["one"])).to.equal(undefined);
        expect(findRecordOffset(`${blankLines}${list}`, ["aaa"])).to.equal(blankLines.length + list.indexOf("- adx_name: One"));
    });

    it("should open a single record at the top, even when it contains a list", () => {
        const permission = "adx_entityname: Read\nadx_entitypermission_webrole:\n- aaa\n- bbb\nadx_entitypermissionid: ccc\n";

        expect(findRecordOffset(permission, ["ccc"])).to.equal(undefined);
        expect(findRecordOffset(list, ["unknown"])).to.equal(undefined);
    });
});

describe("isMainFile", () => {
    it("should accept every language of the content, but not its styles or metadata", () => {
        const files = ["Home.en-US.webpage.copy.html", "Home.fr-FR.webpage.copy.html", "Home.en-US.webpage.custom_css.css", "Home.webpage.yml"];

        expect(files.filter(file => isMainFile(file, files, path => path))).to.deep.equal(files.slice(0, 2));
    });
});

describe("findLocation", () => {
    it("should find the code that's closest to where it was", () => {
        const text = "{% include 'Card' %}";
        const content = [text, "", "<p>", `  ${text}`, "</p>", "", "", text].join("\n");

        expect(findLocation(content, { text, line: 4 })).to.deep.equal({ offset: content.indexOf(`  ${text}`) + 2, distance: 1 });
        expect(findLocation("<p>", { text, line: 4 })).to.be.undefined;
    });
});
