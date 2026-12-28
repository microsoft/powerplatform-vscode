/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { expect } from "chai";
import { isNonEmptyString, isNonNegativeInteger, isSafeHttpsUrl } from "../../lib/PanelValidation";

describe("PanelValidation", () => {
    describe("isNonEmptyString", () => {
        it("accepts non-empty strings", () => {
            expect(isNonEmptyString("alice@contoso.com")).to.be.true;
            expect(isNonEmptyString("1.0.0.0")).to.be.true;
        });

        it("rejects empty strings and non-string values", () => {
            expect(isNonEmptyString("")).to.be.false;
            expect(isNonEmptyString(undefined)).to.be.false;
            expect(isNonEmptyString(null)).to.be.false;
            expect(isNonEmptyString(42)).to.be.false;
            expect(isNonEmptyString(BigInt(123))).to.be.false;
            expect(isNonEmptyString({ toString: () => "x" })).to.be.false;
        });
    });

    describe("isNonNegativeInteger", () => {
        it("accepts zero and positive safe integers", () => {
            expect(isNonNegativeInteger(0)).to.be.true;
            expect(isNonNegativeInteger(1)).to.be.true;
            expect(isNonNegativeInteger(Number.MAX_SAFE_INTEGER)).to.be.true;
        });

        it("rejects negative, fractional, unsafe, and non-numeric values", () => {
            expect(isNonNegativeInteger(-1)).to.be.false;
            expect(isNonNegativeInteger(1.5)).to.be.false;
            expect(isNonNegativeInteger(Number.NaN)).to.be.false;
            expect(isNonNegativeInteger(Number.POSITIVE_INFINITY)).to.be.false;
            expect(isNonNegativeInteger(Number.MAX_SAFE_INTEGER + 1)).to.be.false;
            expect(isNonNegativeInteger("1")).to.be.false;
            expect(isNonNegativeInteger(undefined)).to.be.false;
            expect(isNonNegativeInteger(null)).to.be.false;
        });
    });

    describe("isSafeHttpsUrl", () => {
        it("accepts valid HTTPS environment URLs", () => {
            expect(isSafeHttpsUrl("https://contoso.crm.dynamics.com")).to.be.true;
            expect(isSafeHttpsUrl("https://contoso.crm.dynamics.com/")).to.be.true;
            expect(isSafeHttpsUrl("https://org.crm.microsoftdynamics.us/main.aspx")).to.be.true;
        });

        it("rejects non-HTTPS schemes", () => {
            expect(isSafeHttpsUrl("http://contoso.crm.dynamics.com")).to.be.false;
            expect(isSafeHttpsUrl("file:///etc/passwd")).to.be.false;
            expect(isSafeHttpsUrl("javascript:alert(1)")).to.be.false;
            expect(isSafeHttpsUrl("command:workbench.action.terminal.new")).to.be.false;
            expect(isSafeHttpsUrl("ms-msdt:/id")).to.be.false;
        });

        it("rejects URLs with embedded credentials, control characters, surrounding whitespace, or invalid syntax", () => {
            expect(isSafeHttpsUrl("https://user:pass@contoso.crm.dynamics.com")).to.be.false;
            expect(isSafeHttpsUrl("https://user@contoso.crm.dynamics.com")).to.be.false;
            expect(isSafeHttpsUrl("https://contoso.crm.dynamics.com/\ninjected")).to.be.false;
            expect(isSafeHttpsUrl("https://contoso.crm.dynamics.com/\x00")).to.be.false;
            expect(isSafeHttpsUrl(" https://contoso.crm.dynamics.com")).to.be.false;
            expect(isSafeHttpsUrl("https://contoso.crm.dynamics.com ")).to.be.false;
            expect(isSafeHttpsUrl("not-a-url")).to.be.false;
            expect(isSafeHttpsUrl("")).to.be.false;
            expect(isSafeHttpsUrl(undefined)).to.be.false;
            expect(isSafeHttpsUrl(null)).to.be.false;
        });
    });
});
