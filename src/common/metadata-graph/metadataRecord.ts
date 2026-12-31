/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { ContentLanguage } from "./contentComments";
import { getIdColumn, MetadataRecordType } from "./metadataTypes";

/** Source of a page, template, snippet, or file. */
export interface IMetadataContent {
    text: string;
    language: ContentLanguage;
}

/**
 * A site metadata record in a form that doesn't depend on where it was read from.
 */
export interface IMetadataRecord {
    id: string;
    type: MetadataRecordType;
    name: string;
    /** Column values, keyed by column name without a publisher prefix. */
    fields: Record<string, unknown>;
    /** Content files that belong to the record. */
    contents: IMetadataContent[];
}

const LOOKUP_VALUE_PATTERN = /^_(.+)_value$/;
const PUBLISHER_PREFIX_PATTERN = /^(?:adx|mspp)_/;
const NAME_COLUMNS = ["name", "entityname", "display_name", "displayname", "title"];

/**
 * Removes differences between the standard data model, the enhanced data model, Git-integrated sites,
 * and Dataverse Web API responses. For example, `adx_pagetemplateid`, `pagetemplateid`, and
 * `_adx_pagetemplateid_value` all become `pagetemplateid`.
 */
function normalizeFields(rawFields: Record<string, unknown>): Record<string, unknown> {
    const fields: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(rawFields)) {
        if (value === null || value === undefined || key.includes("@")) {
            continue;
        }
        fields[key.toLowerCase().replace(LOOKUP_VALUE_PATTERN, "$1").replace(PUBLISHER_PREFIX_PATTERN, "")] = value;
    }
    return fields;
}

function getText(value: unknown): string | undefined {
    const text = typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
    return text || undefined;
}

/**
 * Creates a metadata record from raw column values.
 * @param type Metadata type.
 * @param rawFields Column values from a YAML file or a Dataverse response.
 * @param defaults Values to use when the columns don't contain an ID or a name.
 * @param contents Content files that belong to the record.
 * @returns The normalized record.
 */
export function createMetadataRecord(
    type: MetadataRecordType,
    rawFields: Record<string, unknown>,
    defaults: { id: string; name: string },
    contents: IMetadataContent[] = []
): IMetadataRecord {
    const fields = normalizeFields(rawFields);
    const idColumn = getIdColumn(type);
    const id = getText(idColumn && fields[idColumn]) ?? getText(fields.id) ?? defaults.id;
    const name = NAME_COLUMNS.map(column => getText(fields[column])).find(value => value !== undefined) ?? defaults.name;
    return { id: id.toLowerCase(), type, name, fields, contents };
}
