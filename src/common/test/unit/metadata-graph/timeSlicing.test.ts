/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { expect } from "chai";
import { runInSlices, Steps } from "../../../metadata-graph/timeSlicing";

describe("runInSlices", () => {
    /** Keeps the thread busy for about 5 ms in each step. */
    function* work(stepCount: number, onStep: () => void = () => undefined): Steps<string> {
        for (let step = 0; step < stepCount; step++) {
            onStep();
            const end = Date.now() + 5;
            while (Date.now() < end) {
                // Busy
            }
            yield;
        }
        return "done";
    }

    it("should let other work run before long work is done", async () => {
        const events: string[] = [];
        setTimeout(() => events.push("other work"));

        events.push(await runInSlices(work(30)) ?? "stopped");

        expect(events).to.deep.equal(["other work", "done"]);
    });

    it("should stop when the result isn't needed anymore", async () => {
        let stepCount = 0;

        const result = await runInSlices(work(1000, () => stepCount++), () => false);

        expect(result).to.equal(undefined);
        expect(stepCount).to.be.lessThan(1000);
    });

    it("should report errors from later slices", async () => {
        let stepCount = 0;
        const error = await runInSlices(work(1000, () => {
            if (++stepCount === 20) {
                throw new Error("invalid");
            }
        })).catch((reason: Error) => reason);

        expect(error).to.be.instanceOf(Error).with.property("message", "invalid");
    });
});
