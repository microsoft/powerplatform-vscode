/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { isMap, isPair, isScalar, isSeq, parseDocument, visit } from 'yaml';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface MetadataHint {
    offset: number;
    id?: string;
    scope?: number;
}

export interface MetadataDefinition {
    id: string;
    name: string;
    offset: number;
}

// PAC's display-oriented file types do not always match Dataverse logical names.
const entityNames: Readonly<Record<string, string>> = {
    tablepermission: 'entitypermission',
    basicform: 'entityform',
    basicformmetadata: 'entityformmetadata',
    advancedform: 'webform',
    advancedformstep: 'webformstep',
    multistepform: 'webform',
    multistepformstep: 'webformstep',
    list: 'entitylist',
    webpagerule: 'webpageaccesscontrolrule'
};

/**
 * Reads named records from aggregate or individual PAC metadata files.
 * @param source YAML contents of a metadata file.
 * @param filename File path identifying the legacy record's primary ID column.
 * @returns Named record definitions and their source offsets.
 */
export function readMetadataDefinitions(source: string, filename: string): MetadataDefinition[] {
    const document = parseDocument(source);
    if (document.errors.length) {
        return [];
    }
    const stem = filename.replace(/\\/g, '/').split('/').pop()?.replace(/\.ya?ml$/i, '').split('.').pop()?.toLowerCase() ?? '';
    const entity = entityNames[stem] ?? stem;
    const records = isSeq(document.contents) ? document.contents.items : [document.contents];
    const definitions: MetadataDefinition[] = [];
    for (const record of records) {
        if (!isMap(record)) {
            continue;
        }
        // Only a record's own primary ID defines its name. Treating every *id
        // column as a definition would incorrectly give a parent the child's name.
        const idNode = record.get('id', true) ?? record.get(`adx_${entity}id`, true) ?? record.get(`mspp_${entity}id`, true);
        const nameNode = record.get('adx_name', true) ?? record.get('mspp_name', true) ?? record.get('name', true) ??
            record.get('adx_entityname', true) ?? record.get('mspp_entityname', true) ?? record.get('entityname', true);
        const id: unknown = isScalar(idNode) ? idNode.value : undefined;
        const name: unknown = isScalar(nameNode) ? nameNode.value : undefined;
        if (typeof id !== 'string' || !GUID.test(id) || typeof name !== 'string' ||
            !isScalar(nameNode) || !nameNode.range) {
            continue;
        }
        // Names are file content, not markup. Strip directional/control characters
        // and line breaks so a definition cannot disguise adjacent metadata.
        const label = name.replace(/[\s\u202a-\u202e\u2066-\u2069]+/g, ' ')
            .split('').filter(character => {
                const code = character.charCodeAt(0);
                return code >= 32 && (code < 127 || code > 159);
            }).join('').trim();
        if (label) {
            definitions.push({ id: id.toLowerCase(), name: label, offset: nameNode.range[0] });
        }
    }
    return definitions;
}

/**
 * Finds scalar ranges without matching comments or GUIDs inside multiline content.
 * @param source Current editor contents.
 * @param tablePermission Whether this is a table-permission metadata file.
 * @returns Non-editing hint locations and values to resolve within the current site.
 */
export function getMetadataHints(source: string, tablePermission: boolean): MetadataHint[] {
    const document = parseDocument(source);
    // Partially typed or ambiguous YAML must not produce authoritative-looking hints.
    if (document.errors.length) {
        return [];
    }
    const hints: MetadataHint[] = [];
    visit(document, {
        Scalar: (_key, node, ancestors) => {
            if (!node.range || !['PLAIN', 'QUOTE_SINGLE', 'QUOTE_DOUBLE'].includes(node.type ?? '')) {
                return;
            }
            const parent = ancestors[ancestors.length - 1];
            if (isPair(parent) && parent.key === node) {
                return;
            }
            if (typeof node.value === 'string' && GUID.test(node.value)) {
                hints.push({ offset: node.range[1], id: node.value.toLowerCase() });
            }
            if (tablePermission && isPair(parent) && isScalar(parent.key) &&
                /^(?:(?:adx|mspp)_)?scope$/.test(String(parent.key.value)) &&
                typeof node.value === 'number' && Number.isInteger(node.value) &&
                node.value >= 756150000 && node.value <= 756150005) {
                hints.push({ offset: node.range[1], scope: node.value });
            }
        }
    });
    return hints;
}
