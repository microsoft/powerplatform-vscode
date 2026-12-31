/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as fs from "fs";
import * as path from "path";
import { glob } from "glob";
import { parse } from "yaml";
import { getContentLanguage } from "../../../../../common/metadata-graph/contentComments";
import { createMetadataRecord, IMetadataContent, IMetadataRecord } from "../../../../../common/metadata-graph/metadataRecord";
import { getTypeForFileSuffix, MetadataRecordType } from "../../../../../common/metadata-graph/metadataTypes";
import { UTF8_ENCODING } from "../../../../../common/constants";

export interface ISiteMetadata {
    records: IMetadataRecord[];
    /** Absolute paths of the files that belong to each record. */
    filesByRecordId: Map<string, string[]>;
    /** Paths of metadata files that couldn't be read, relative to the site folder. */
    unreadableFiles: string[];
    /** Types of the metadata files that couldn't be read. */
    unreadableTypes: Set<MetadataRecordType>;
    /** True when a script or style sheet is too large to look for references in it. */
    hasLargeWebFiles: boolean;
}

const METADATA_EXTENSION = ".yml";
const WEB_FILE_METADATA_EXTENSION = ".webfile.yml";
const SERVER_LOGIC_METADATA_EXTENSION = ".serverlogic.yml";
const MANIFEST_SUFFIX = "-manifest.yml";
/** Single-page application sites have one of these for each file of the app's source code, which isn't site metadata. */
const SOURCE_FILE_METADATA_EXTENSION = ".sourcefile.yml";
const IGNORED_METADATA_SUFFIXES = [MANIFEST_SUFFIX, SOURCE_FILE_METADATA_EXTENSION];
const CONTENT_EXTENSIONS = new Set([".html", ".css", ".js", ".liquid", ".txt"]);
const READ_BATCH_SIZE = 64;
/** Web files that can refer to other web files. */
const WEB_FILE_CODE_EXTENSIONS = new Set([".html", ".htm", ".css", ".js", ".mjs", ".json"]);
/** Larger than most app bundles. Searching much larger files takes too much time and memory. */
const MAX_WEB_FILE_SIZE_IN_BYTES = 5 * 1024 * 1024;

/**
 * Gets the content files that belong to a metadata file. For example, `Home.webpage.copy.html` belongs to
 * `Home.webpage.yml`, `theme.css` belongs to `theme.css.webfile.yml`, and `validate.js` belongs to
 * `validate.serverlogic.yml`. Names of files that belong together can differ in case, such as
 * `search.webpage.summary.html` and `Search.webpage.yml`.
 */
function getContentFiles(metadataFile: string, siblingFiles: readonly string[]): string[] {
    if (metadataFile.endsWith(WEB_FILE_METADATA_EXTENSION)) {
        const webFile = metadataFile.slice(0, -WEB_FILE_METADATA_EXTENSION.length);
        return siblingFiles.filter(file => file === webFile);
    }
    const prefix = metadataFile.slice(0, -METADATA_EXTENSION.length + 1).toLowerCase();
    const serverLogicFile = metadataFile.endsWith(SERVER_LOGIC_METADATA_EXTENSION)
        ? `${metadataFile.slice(0, -SERVER_LOGIC_METADATA_EXTENSION.length)}.js`
        : undefined;
    return siblingFiles.filter(file => file === serverLogicFile
        || (file.toLowerCase().startsWith(prefix) && CONTENT_EXTENSIONS.has(path.extname(file).toLowerCase())));
}

function getFileType(fileName: string): { type: MetadataRecordType; baseName: string } {
    const segments = fileName.slice(0, -METADATA_EXTENSION.length).split(".");
    return {
        type: getTypeForFileSuffix(segments[segments.length - 1]),
        baseName: segments.slice(0, -1).join(".") || segments[0]
    };
}

async function readContentFile(file: string): Promise<IMetadataContent> {
    return { text: await fs.promises.readFile(file, UTF8_ENCODING), language: getContentLanguage(file) };
}

/**
 * Reads a web file that can refer to other web files.
 * @returns The content, "tooLarge", or nothing when the file is something else, such as an image.
 */
async function readWebFile(file: string): Promise<IMetadataContent | "tooLarge" | undefined> {
    if (!WEB_FILE_CODE_EXTENSIONS.has(path.extname(file).toLowerCase())) {
        return undefined;
    }
    if ((await fs.promises.stat(file)).size > MAX_WEB_FILE_SIZE_IN_BYTES) {
        return "tooLarge";
    }
    return readContentFile(file);
}

/**
 * Reads the metadata that the Power Platform CLI downloads for a site.
 * @param siteFolder Folder that contains `website.yml`.
 * @returns Metadata records and the files they came from.
 */
export async function readSiteMetadata(siteFolder: string): Promise<ISiteMetadata> {
    const files = await glob("**/*", { cwd: siteFolder, nodir: true, ignore: ["**/node_modules/**"] });
    const filesByFolder = new Map<string, string[]>();
    files.forEach(file => {
        const folder = path.dirname(file);
        const folderFiles = filesByFolder.get(folder);
        if (folderFiles) {
            folderFiles.push(file);
        } else {
            filesByFolder.set(folder, [file]);
        }
    });

    const metadataFiles = files
        .filter(file => file.endsWith(METADATA_EXTENSION) && !IGNORED_METADATA_SUFFIXES.some(suffix => file.endsWith(suffix)))
        .sort((first, second) => first.localeCompare(second));
    const records: IMetadataRecord[] = [];
    const filesByRecordId = new Map<string, string[]>();
    const unreadableFiles: string[] = [];
    const unreadableTypes = new Set<MetadataRecordType>();
    let hasLargeWebFiles = false;

    const readRecords = async (metadataFile: string): Promise<{ records: IMetadataRecord[]; files: string[] }> => {
        const { type, baseName } = getFileType(path.basename(metadataFile));
        const contentFiles = getContentFiles(metadataFile, filesByFolder.get(path.dirname(metadataFile)) ?? []);
        const readContent = async (file: string): Promise<IMetadataContent[]> => {
            if (type !== "webFile") {
                return [await readContentFile(file)];
            }
            const webFile = await readWebFile(file);
            hasLargeWebFiles = hasLargeWebFiles || webFile === "tooLarge";
            return typeof webFile === "object" ? [webFile] : [];
        };
        const [metadata, ...contents] = await Promise.all([
            fs.promises.readFile(path.join(siteFolder, metadataFile), UTF8_ENCODING),
            ...contentFiles.map(file => readContent(path.join(siteFolder, file)))
        ]);
        const parsed: unknown = parse(metadata);
        const items = (Array.isArray(parsed) ? parsed : [parsed])
            .filter((item): item is Record<string, unknown> => item !== null && typeof item === "object");
        return {
            records: items.map((item, index) => createMetadataRecord(
                type, item, { id: `${metadataFile}#${index}`, name: baseName }, contents.flat())),
            files: [...contentFiles, metadataFile].map(file => path.join(siteFolder, file))
        };
    };

    for (let start = 0; start < metadataFiles.length; start += READ_BATCH_SIZE) {
        const batch = metadataFiles.slice(start, start + READ_BATCH_SIZE);
        const results = await Promise.allSettled(batch.map(readRecords));
        results.forEach((result, index) => {
            if (result.status === "rejected") {
                unreadableFiles.push(batch[index]);
                unreadableTypes.add(getFileType(path.basename(batch[index])).type);
                return;
            }
            result.value.records.forEach(record => {
                records.push(record);
                filesByRecordId.set(record.id, result.value.files);
            });
        });
    }

    return { records, filesByRecordId, unreadableFiles, unreadableTypes, hasLargeWebFiles };
}
