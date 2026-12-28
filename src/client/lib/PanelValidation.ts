/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

/**
 * Checks whether a string contains ASCII control characters (0x00-0x1F or 0x7F).
 * @param value String to inspect.
 * @returns True if value contains any ASCII control character.
 */
function hasControlCharacters(value: string): boolean {
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code <= 0x1f || code === 0x7f) {
            return true;
        }
    }
    return false;
}

/**
 * Checks whether a value is a non-empty string.
 * @param value Value to validate.
 * @returns True if value is a string with at least one character.
 */
export function isNonEmptyString(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0;
}

/**
 * Checks whether a value is a non-negative safe integer index.
 * @param value Value to validate.
 * @returns True if value is a non-negative safe integer.
 */
export function isNonNegativeInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Checks whether a value is a well-formed HTTPS URL without control characters or embedded credentials.
 * @param value Value to validate.
 * @returns True if value is a safe HTTPS URL string.
 */
export function isSafeHttpsUrl(value: unknown): value is string {
    if (!isNonEmptyString(value) || value !== value.trim() || hasControlCharacters(value)) {
        return false;
    }

    try {
        const parsed = new URL(value);
        return parsed.protocol === 'https:'
            && parsed.hostname.length > 0
            && parsed.username === ''
            && parsed.password === '';
    } catch {
        return false;
    }
}
