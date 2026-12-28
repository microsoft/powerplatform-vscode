/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

/**
 * Kinds of site metadata shown as nodes, in the order used by the legend and the list view.
 */
export const METADATA_NODE_TYPES = [
    "website",
    "webPage",
    "pageTemplate",
    "webTemplate",
    "contentSnippet",
    "webFile",
    "basicForm",
    "advancedForm",
    "advancedFormStep",
    "list",
    "webLinkSet",
    "siteMarker",
    "siteSetting",
    "tablePermission",
    "webRole",
    "serverLogic",
    "other"
] as const;

export type MetadataNodeType = typeof METADATA_NODE_TYPES[number];

/**
 * Record kinds that are drawn as part of their parent instead of as separate nodes.
 */
export type ChildRecordType = "webLink" | "basicFormMetadata" | "advancedFormMetadata";

export type MetadataRecordType = MetadataNodeType | ChildRecordType;

export const PARENT_TYPE_BY_CHILD_TYPE: Readonly<Record<ChildRecordType, MetadataNodeType>> = {
    webLink: "webLinkSet",
    basicFormMetadata: "basicForm",
    advancedFormMetadata: "advancedFormStep"
};

interface IMetadataTypeDefinition {
    type: MetadataRecordType;
    /** Suffix that the Power Platform CLI gives metadata files, such as `Home.webpage.yml`. */
    fileSuffix: string;
    /** Dataverse logical name without its `adx_` or `mspp_` prefix. */
    logicalName: string;
    /** `powerpagecomponenttype` choice value in the enhanced data model. */
    componentType?: number;
}

const METADATA_TYPE_DEFINITIONS: readonly IMetadataTypeDefinition[] = [
    { type: "website", fileSuffix: "website", logicalName: "website" },
    { type: "webPage", fileSuffix: "webpage", logicalName: "webpage", componentType: 2 },
    { type: "webFile", fileSuffix: "webfile", logicalName: "webfile", componentType: 3 },
    { type: "webLinkSet", fileSuffix: "weblinkset", logicalName: "weblinkset", componentType: 4 },
    { type: "webLink", fileSuffix: "weblink", logicalName: "weblink", componentType: 5 },
    { type: "pageTemplate", fileSuffix: "pagetemplate", logicalName: "pagetemplate", componentType: 6 },
    { type: "contentSnippet", fileSuffix: "contentsnippet", logicalName: "contentsnippet", componentType: 7 },
    { type: "webTemplate", fileSuffix: "webtemplate", logicalName: "webtemplate", componentType: 8 },
    { type: "siteSetting", fileSuffix: "sitesetting", logicalName: "sitesetting", componentType: 9 },
    { type: "webRole", fileSuffix: "webrole", logicalName: "webrole", componentType: 11 },
    { type: "siteMarker", fileSuffix: "sitemarker", logicalName: "sitemarker", componentType: 13 },
    { type: "basicForm", fileSuffix: "basicform", logicalName: "entityform", componentType: 15 },
    { type: "basicFormMetadata", fileSuffix: "basicformmetadata", logicalName: "entityformmetadata", componentType: 16 },
    { type: "list", fileSuffix: "list", logicalName: "entitylist", componentType: 17 },
    { type: "tablePermission", fileSuffix: "tablepermission", logicalName: "entitypermission", componentType: 18 },
    { type: "advancedForm", fileSuffix: "advancedform", logicalName: "webform", componentType: 19 },
    { type: "advancedFormStep", fileSuffix: "advancedformstep", logicalName: "webformstep", componentType: 20 },
    { type: "advancedFormMetadata", fileSuffix: "advancedformmetadata", logicalName: "webformmetadata", componentType: 21 },
    { type: "serverLogic", fileSuffix: "serverlogic", logicalName: "serverlogic", componentType: 35 }
];

/**
 * Finds the metadata type for a file suffix.
 * @param suffix Last dotted segment of a metadata file name, without `.yml`.
 * @returns The matching type, or `other` for metadata without a dedicated type.
 */
export function getTypeForFileSuffix(suffix: string): MetadataRecordType {
    const normalizedSuffix = suffix.toLowerCase();
    return METADATA_TYPE_DEFINITIONS.find(definition =>
        definition.fileSuffix === normalizedSuffix || definition.logicalName === normalizedSuffix)?.type ?? "other";
}

/**
 * Finds the metadata type for an enhanced data model component.
 * @param componentType `powerpagecomponenttype` choice value.
 * @returns The matching type, or `other` for components without a dedicated type.
 */
export function getTypeForComponentType(componentType: number): MetadataRecordType {
    return METADATA_TYPE_DEFINITIONS.find(definition => definition.componentType === componentType)?.type ?? "other";
}

/**
 * Gets the primary key column of a metadata type, without a publisher prefix.
 * @param type Metadata type.
 * @returns The column name, or undefined when the type has no fixed primary key.
 */
export function getIdColumn(type: MetadataRecordType): string | undefined {
    const definition = METADATA_TYPE_DEFINITIONS.find(candidate => candidate.type === type);
    return definition && `${definition.logicalName}id`;
}

/**
 * Checks whether a record is drawn as part of its parent.
 * @param type Metadata type.
 * @returns True when the type doesn't have its own node.
 */
export function isChildRecordType(type: MetadataRecordType): type is ChildRecordType {
    return type in PARENT_TYPE_BY_CHILD_TYPE;
}
