/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

/** Work that's split into short steps. It can pause after each one. */
export type Steps<T> = Generator<void, T, void>;

/** Shorter than the 50 ms after which people notice that a page or an editor doesn't respond. */
const MAX_SLICE_DURATION_IN_MS = 25;

/**
 * Runs long work without blocking everything else on the same thread. The extension host runs every extension on
 * one thread, so a large site would otherwise stop completions, saving, and other extensions until the work is done.
 * @param steps Work to run.
 * @param shouldContinue Checked after each pause. Return false when the result isn't needed anymore.
 * @returns Result of the work, or undefined if it was stopped.
 */
export async function runInSlices<T>(steps: Steps<T>, shouldContinue: () => boolean = () => true): Promise<T | undefined> {
    let sliceEnd = Date.now() + MAX_SLICE_DURATION_IN_MS;
    for (let step = steps.next(); ; step = steps.next()) {
        if (step.done) {
            return step.value;
        }
        if (Date.now() >= sliceEnd) {
            await new Promise(resolve => setTimeout(resolve));
            if (!shouldContinue()) {
                return undefined;
            }
            sliceEnd = Date.now() + MAX_SLICE_DURATION_IN_MS;
        }
    }
}
