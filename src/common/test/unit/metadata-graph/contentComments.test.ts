/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { expect } from "chai";
import { ContentLanguage, findComments } from "../../../metadata-graph/contentComments";
import { finish } from "./finish";

describe("findComments", () => {
    const find = (text: string, language: ContentLanguage) =>
        finish(findComments(text, language)).map(({ start, end }) => text.slice(start, end));

    const cases: [description: string, language: ContentLanguage, text: string, expected: string[]][] = [
        ["comments in scripts", "javascript", "a(); // one\n/* two\n */ b(); /**/", ["// one", "/* two\n */", "/**/"]],
        ["comments in files whose lines end with a carriage return", "javascript", "// one\ra('x.png');\r// two\r\nb();", ["// one", "// two"]],
        ["nothing in strings", "javascript", "a('// x', \"/* x */\", 'it\\'s // x', `// ${b('// x')} /* x */`); 'a\\\r\n// x'", []],
        ["comments in the values of template literals", "javascript", "`${{ a: `${b /* one */}` }} // x` // two", ["/* one */", "// two"]],
        ["comments after regular expressions and divisions", "javascript",
            "a = /[/*\"]/ // one\nreturn /'/ // two\nb = c / d // three\nx++ / 2 // four\ny /* five */ / z // six",
            ["// one", "// two", "// three", "// four", "/* five */", "// six"]],
        ["nothing in addresses and wildcards after a quote that isn't closed", "javascript", "x\" + \"https://a.b/c.js\" + \"image/*\" + '*/*'", []],
        ["nothing that browsers read", "javascript", "a();\n//# sourceMappingURL=a.js.map", []],
        ["nothing without an end", "javascript", "a('/*'); /* b('x.png');", []],
        ["comments in styles, but not addresses", "css", "/* one */ a { background: url(//cdn/x.png) } b { content: '/* x */' } /*# sourceMappingURL=a */",
            ["/* one */"]],
        ["comments in markup, scripts, and styles", "html",
            "<!-- one <script>// x</script> --><a href=//b>// x /* x */</a><style>/* two */</style><script type='module'>// three\n</script><!--><p>",
            ["<!-- one <script>// x</script> -->", "/* two */", "// three", "<!-->"]],
        ["nothing in scripts that browsers don't run", "html", "<script type=\"text/template\"><!-- x --> // x\n</script><!-- x", []],
        ["nothing in data", "other", "{ \"a\": 1 } // x /* x */ <!-- x -->", []]
    ];

    cases.forEach(([description, language, text, expected]) => {
        it(`should find ${description}`, () => {
            expect(find(text, language)).to.deep.equal(expected);
        });
    });

    it("should read malformed content quickly", function () {
        this.timeout(5000);

        const texts = ["=/", "=/[", "/*", "`${", "'", "\\", "{", "//", "<!--", "<script>", "<script>/*", "x /* */ /"];
        for (const language of ["javascript", "css", "html"] as const) {
            texts.forEach(text => finish(findComments(text.repeat(100000), language)));
        }
    });
});
