/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { Steps } from "../../../metadata-graph/timeSlicing";

/**
 * Runs every step of some work without pausing.
 */
export function finish<T>(steps: Steps<T>): T {
    for (let step = steps.next(); ; step = steps.next()) {
        if (step.done) {
            return step.value;
        }
    }
}
