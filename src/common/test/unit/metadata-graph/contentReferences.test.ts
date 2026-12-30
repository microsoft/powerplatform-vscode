/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { expect } from "chai";
import { findContentReferences, findWebFileReferences } from "../../../metadata-graph/contentReferences";
import { finish } from "./finish";

describe("findContentReferences", () => {
    const getNames = (content: string) =>
        finish(findContentReferences(content, "html")).named.map(({ type, name, certain }) => `${type}:${name}${certain ? "" : "?"}`);

    const cases: [description: string, content: string, expected: string[]][] = [
        ["template tags", "{% extends 'Layout' %}{%- include \"Page Header\" a:1 -%}", ["webTemplate:Layout", "webTemplate:Page Header"]],
        ["Liquid objects in outputs, conditions, and assignments",
            "{{ snippets['Header/Logo'] | default: 'x' }}{% if settings[\"Search/Enabled\"] and sitemarkers['Search'] %}{% endif %}{% assign nav = weblinks['Primary'] %}",
            ["contentSnippet:Header/Logo?", "siteSetting:Search/Enabled", "siteMarker:Search", "webLinkSet:Primary"]],
        ["items with a fallback, as uncertain", "{% editable snippets 'Title' type: 'text', default: resx['Title'] %}{% include 'Card' default: 'x' %}{{ snippets['Text'] }}",
            ["contentSnippet:Title?", "webTemplate:Card", "contentSnippet:Text"]],
        ["lists in the built-in list template", "{% include 'entity_list' key: 'My cases' %}{% include 'Card', key: 'x' %}",
            ["webTemplate:entity_list", "list:My cases", "webTemplate:Card"]],
        ["site settings in server logic", "const id = Server.SiteSetting.Get(\"SharePoint/ClientId\");", ["siteSetting:SharePoint/ClientId?"]],
        ["editable snippets", "{% editable snippets 'Footer' type: 'html' %}", ["contentSnippet:Footer"]],
        ["forms and lists", "{% entityform name: 'Contact' %}{% webform name:'Apply' %}{% entitylist name: \"Courses\", language_code:1033 %}",
            ["basicForm:Contact", "advancedForm:Apply", "list:Courses"]],
        ["built-in template parameters", "{% include 'snippet' snippet_name:'Hours' %}{% include 'weblink_list_group' weblink_set_name:'Footer links' %}",
            ["webTemplate:snippet", "contentSnippet:Hours", "webTemplate:weblink_list_group", "webLinkSet:Footer links"]],
        ["variables that are assigned a string", "{% if a %}{% assign t = 'One' %}{% else %}{% assign t = 'Two' %}{% endif %}{% include t %}{{ snippets[t] }}",
            ["webTemplate:One", "webTemplate:Two", "contentSnippet:One", "contentSnippet:Two"]],
        ["names that filters build", "{% assign a = 'Head' | append: 'er' %}{% assign b = a %}{% include b %}{% assign c = page.x | default: 'Card' %}{% include c %}",
            ["webTemplate:Header", "webTemplate:Card"]],
        ["names in loops and lists", "{% assign names = 'A,B' | split: ',' %}{% for name in names limit:2 %}{{ snippets[name] }}{% endfor %}{% include names[1] %}",
            ["contentSnippet:A", "contentSnippet:B", "webTemplate:B"]],
        ["captured names", "{% assign size = 'Large' %}{% capture name %}Card {{ size }}{% endcapture %}{% include name %}", ["webTemplate:Card Large"]],
        ["nothing for names that depend on data", "{% assign a = 'Card ' | append: page.title %}{% include a %}{% capture b %}{% if x %}A{% endif %}{% endcapture %}{{ snippets[b] }}",
            ["webTemplate:a?"]],
        ["server logic tags, and polls that might not be available", "{% serverlogic name: 'summary', operation: 'get', output: result %}{{ polls['Lunch'].name }}",
            ["serverLogic:summary", "other:Lunch?"]],
        ["names that can't be resolved, as uncertain", "{% entitylist name:My List %}{{ snippets[page.title] }}{{ weblinks.Main }}",
            ["list:My List?", "webLinkSet:Main?"]],
        ["server logic endpoints in scripts", "fetch('/_api/serverlogics/validate-email?x=1')", ["serverLogic:validate-email?"]],
        ["nothing in comments and raw blocks", "{% comment %}{% include 'A' %}{% endcomment %}{% raw %}{{ snippets['B'] }}{% endraw %}", []],
        ["nothing that a comment hides", "<!-- {% include 'A' %}{{ snippets['B'] }}{% editable snippets 'C' %} --><script>/* {{ snippets['D'] }} */</script>{% # snippets['E'] %}", []],
        ["what Liquid does in a comment, because it still runs", "<!-- {% if settings['A'] %}{% assign name = 'B' %} -->{% include name %}<!-- {% endif %} -->",
            ["siteSetting:A", "webTemplate:B"]],
        ["nothing for similar names on other objects", "{{ request.settings['A'] }}{{ my_snippets['B'] }} snippets['C']", []],
        ["references around a tag that isn't closed", "{% include 'Before' %}{{ snippets['Name'] }}<p>{% include 'Broken' </p>", ["webTemplate:Before", "contentSnippet:Name"]],
        ["tags after an output that isn't closed", "{{ snippets['Broken'] <p>{% include 'After' %}{% comment %}{% include 'No' %}{% endcomment %}", ["webTemplate:After"]]
    ];

    cases.forEach(([description, content, expected]) => {
        it(`should find ${description}`, () => {
            expect(getNames(content)).to.deep.equal(expected);
        });
    });

    it("should process large malformed content quickly", function () {
        this.timeout(5000);

        [
            "{% include '", "{{ snippets['", "url(", "src=\"", "{%", "{% entitylist name ", "\"/", "srcset='", "{% capture a %}", "{% include 'A' a:",
            "{% assign a = a | append: 'x' %}", "{% for a in b %}{{ a }}/", "src=\"{{ 'a' }}"
        ].forEach(text => {
            finish(findContentReferences(text.repeat(20000), "html"));
        });
    });

    it("should find site-relative URLs in attributes and CSS", () => {
        const { urls } = finish(findContentReferences(
            "<img src='~/logo.svg'><a href=\"/files/guide.pdf?v=2\">x</a><i style=\"background:url(/bg.png)\"></i>"
            + "<img src=\"https://contoso.com/a.png\"><img src='//cdn/b.png'><a href='#top'>y</a>", "html"));

        expect([...urls.keys()]).to.deep.equal(["~/logo.svg", "/files/guide.pdf?v=2", "/bg.png"]);
    });

    const urlCases: [description: string, content: string, expected: string[]][] = [
        ["outputs", "<img src=\"{{ '~/a.svg' }}\">{% assign b = '/b' | append: '.svg' %}<img src='{{ b | escape }}'>", ["~/a.svg", "/b.svg"]],
        ["the address of the site", "<img src='{{ website.url }}/a.svg'><img src='{{ request.url | base }}/b.svg'>", ["/a.svg", "/b.svg"]],
        ["conditions inside attributes", "<img src=\"{% if x %}/a.svg{% else %}/b.svg{% endif %}\">", ["/a.svg", "/b.svg"]],
        ["loops over paths", "{% assign files = 'a|b' | split: '|' %}{% for f in files %}<img src='/{{ f }}.svg'>{% endfor %}", ["/a.svg", "/b.svg"]],
        ["the site map, scripts, imports, and image sets",
            "{% assign p = sitemap['/about/'] %}<script>fetch(`/a.json`)</script><style>@import '/b.css';</style><img srcset='/c.png 1x, /d.png 2x'>",
            ["/about/", "/c.png", "/d.png", "/a.json", "/b.css"]],
        ["relative URLs in attributes, and unquoted attributes", "<img src='a.svg'><a href=/b>x</a>", ["a.svg", "/b"]],
        ["quoted URLs with spaces or character references in CSS",
            "<i style=\"background:url('/a b.png')\"></i><i style=\"background:url(&quot;/c.png&quot;)\"></i>", ["/a b.png", "/c.png"]],
        ["content that's only a path", " ~/logo.svg\n", ["~/logo.svg"]],
        ["nothing in comments", "<!-- <img src='/a.png'>{{ '/b.png' }} --><style>/* url(/c.png) */</style><script>// '/d.png'\n'/e.png'</script>", ["/e.png"]],
        ["nothing for parts that aren't known, other sites, and separators",
            "<img src='{{ page.image }}/a.svg'><a href='mailto:a@b.c'>x</a><img src='https://{{ x }}/b.svg'>{% assign p = 'a/b' | split: '/' %}", []]
    ];

    urlCases.forEach(([description, content, expected]) => {
        it(`should find URLs from ${description}`, () => {
            expect([...finish(findContentReferences(content, "html")).urls.keys()]).to.deep.equal(expected);
        });
    });

    it("should locate references in the original content", () => {
        const { named, urls, ids, locate } = finish(findContentReferences([
            "{% comment %} {% include 'Old' %} {% endcomment %}",
            "{% assign logo = '/logo.svg' %}",
            "<img alt='{{ page.title }}' src='{{ logo }}'>",
            `<p>${"x".repeat(500)}</p>{% include 'Card' %}${"y".repeat(500)}`,
            "<script>load('AAAAAAAA-0000-0000-0000-000000000001')</script>"
        ].join("\r\n"), "html"));

        expect(locate(named[0].position)).to.deep.equal({
            line: 3, text: `${"x".repeat(16)}</p>{% include 'Card' %}${"y".repeat(80)}`
        });
        expect([...urls].map(([url, position]) => [url, locate(position)])).to.deep.equal(
            [["/logo.svg", { line: 1, text: "{% assign logo = '/logo.svg' %}" }]]);
        expect([...ids].map(([id, position]) => [id, locate(position).line])).to.deep.equal([["aaaaaaaa-0000-0000-0000-000000000001", 4]]);
    });

    it("should find files that a web file names in any way, but not Liquid", () => {
        const { urls } = finish(findWebFileReferences(
            "@import 'base.css'; a { background: url(../img/bg.png) } const x = ['chunk-1.js', `/data.json`, 'https://a.b/c.js']; '{{ y }}';"
            + "t(\"Hello world\",\"logo.png\")", "javascript"));

        expect([...urls.keys()]).to.deep.equal(["../img/bg.png", "/data.json", "base.css", "chunk-1.js", "logo.png"]);
    });

    it("should not find files in the comments of a web file", () => {
        const { urls, locate } = finish(findWebFileReferences("/* load('old.js') */\n// '/old.png'\nload('new.js'); // {{ 'old.css' }}", "javascript"));

        expect([...urls].map(([url, position]) => [url, locate(position).line])).to.deep.equal([["new.js", 2]]);
    });
});
