import { StyleInfo } from "./MarkdownUtils.js";

// persistent index file is located at repository root/persistent.idx
export type PersistentIndex = {
    updated_at: number;
    all_tags: string[];
    all_authors: string[];
    all_categories: string[];
    schemaStyles: Record<string, StyleInfo>;
    channels: PersistentIndexChannel[]
}

export type PersistentIndexChannel = {
    code: string;
    name: string;
    description: string;
    category: number; // index into all_categories
    tags: number[]; // indices into all_tags
    path: string;
    entries: PersistentIndexEntry[];
}

export type PersistentIndexEntry = {
    id: string;
    codes: string[] // first code is primary code, others are alternative codes
    name: string;
    authors: number[]; // indices into all_authors
    tags: number[]; // indices into all_tags
    updated_at: number;
    archived_at: number;
    path: string;
    main_image_path: string | null;
}

/**
 * Public persistent.idx v1. Archive Downloader and the archive site both read the header
 * and dates big-endian, lengths and references little-endian, and channels until EOF.
 * Extensions belong in data.json or sidecars. A truncated length misaligns every later entry.
 */
export function serializePersistentIndex(index: PersistentIndex): ArrayBuffer {
    const parts: Uint8Array[] = [];
    const encoder = new TextEncoder();
    function bytes(length: number) {
        const part = new Uint8Array(length);
        parts.push(part);
        return new DataView(part.buffer);
    }
    function length16(n: number) {
        if (!Number.isInteger(n) || n < 0 || n > 0xffff) throw new RangeError(`persistent.idx v1 cannot represent length ${n}`);
        bytes(2).setUint16(0, n, true);
    }
    function text(value: string) {
        const encoded = encoder.encode(value);
        length16(encoded.length);
        parts.push(encoded);
    }
    function references(values: readonly number[], table: readonly string[]) {
        length16(values.length);
        const refs = bytes(2 * values.length);
        for (const [at, value] of values.entries()) {
            if (!Number.isInteger(value) || value < 0 || value >= table.length)
                throw new RangeError(`persistent.idx v1 reference ${value} is outside its table`);
            refs.setUint16(2 * at, value, true);
        }
    }
    function timestamp(value: number) {
        if (!Number.isSafeInteger(value) || value < 0) throw new RangeError("persistent.idx v1 requires epoch milliseconds");
        bytes(8).setBigUint64(0, BigInt(value), false);
    }

    bytes(2).setUint16(0, 1, false);
    timestamp(index.updated_at);
    for (const table of [index.all_tags, index.all_authors, index.all_categories]) {
        length16(table.length);
        for (const item of table) text(item);
    }
    const styles = encoder.encode(JSON.stringify(index.schemaStyles));
    bytes(4).setUint32(0, styles.length, true);
    parts.push(styles);
    for (const channel of index.channels) {
        text(channel.code);
        text(channel.name);
        text(channel.description);
        if (channel.category >= index.all_categories.length) throw new RangeError("persistent.idx v1 category outside its table");
        length16(channel.category);
        references(channel.tags, index.all_tags);
        text(channel.path);
        bytes(4).setUint32(0, channel.entries.length, true);
        for (const entry of channel.entries) {
            text(entry.id);
            text(entry.codes.join(","));
            text(entry.name);
            references(entry.authors, index.all_authors);
            references(entry.tags, index.all_tags);
            timestamp(entry.updated_at);
            timestamp(entry.archived_at);
            text(entry.path);
            text(entry.main_image_path ?? "");
        }
    }

    const result = new Uint8Array(parts.reduce((length, part) => length + part.byteLength, 0));
    let offset = 0;
    for (const part of parts) {
        result.set(part, offset);
        offset += part.byteLength;
    }
    return result.buffer;
}

export function deserializePersistentIndex(buffer: ArrayBuffer): PersistentIndex {
    const textDecoder = new TextDecoder();
    const dataView = new DataView(buffer);
    let offset = 0;
    const readU16 = () => {
        const value = dataView.getUint16(offset, true);
        offset += 2;
        return value;
    };
    const readU32 = () => {
        const value = dataView.getUint32(offset, true);
        offset += 4;
        return value;
    };

    // Read version and updated_at
    const version = dataView.getUint16(offset);
    if (version !== 1) {
        throw new Error(`Unsupported persistent index version: ${version}`);
    }
    offset += 2;
    const updated_at = Number(dataView.getBigUint64(offset));
    offset += 8;

    // Read all_tags
    const allTagsCount = readU16();
    const all_tags = [];
    for (let i = 0; i < allTagsCount; i++) {
        const tagLength = readU16();
        const tagBytes = new Uint8Array(buffer, offset, tagLength);
        const tag = textDecoder.decode(tagBytes);
        all_tags.push(tag);
        offset += tagLength;
    }

    // Read all_authors
    const allAuthorsCount = readU16();
    const all_authors = [];
    for (let i = 0; i < allAuthorsCount; i++) {
        const authorLength = readU16();
        const authorBytes = new Uint8Array(buffer, offset, authorLength);
        const author = textDecoder.decode(authorBytes);
        all_authors.push(author);
        offset += authorLength;
    }

    // Read all_categories
    const allCategoriesCount = readU16();
    const all_categories = [];
    for (let i = 0; i < allCategoriesCount; i++) {
        const categoryLength = readU16();
        const categoryBytes = new Uint8Array(buffer, offset, categoryLength);
        const category = textDecoder.decode(categoryBytes);
        all_categories.push(category);
        offset += categoryLength;
    }

    // Read schemaStyles
    const schemaStylesLength = readU32();
    const schemaStylesBytes = new Uint8Array(buffer, offset, schemaStylesLength);
    const schemaStylesJson = textDecoder.decode(schemaStylesBytes);
    const schemaStyles: Record<string, StyleInfo> = JSON.parse(schemaStylesJson);
    offset += schemaStylesLength;

    // Read channels
    const channels = [];
    while (offset < buffer.byteLength) {
        // Code
        const codeLength = readU16();
        const codeBytes = new Uint8Array(buffer, offset, codeLength);
        const code = textDecoder.decode(codeBytes);
        offset += codeLength;

        // Name
        const nameLength = readU16();
        const nameBytes = new Uint8Array(buffer, offset, nameLength);
        const name = textDecoder.decode(nameBytes);
        offset += nameLength;

        // Description
        const descLength = readU16();
        const descBytes = new Uint8Array(buffer, offset, descLength);
        const description = textDecoder.decode(descBytes);
        offset += descLength;

        // Category
        const category = readU16();

        // Tags
        const tagsCount = readU16();
        const tags = [];
        for (let i = 0; i < tagsCount; i++) {
            const tagIndex = readU16();
            tags.push(tagIndex);
        }

        // Path
        const pathLength = readU16();
        const pathBytes = new Uint8Array(buffer, offset, pathLength);
        const path = textDecoder.decode(pathBytes);
        offset += pathLength;

        // Entries
        const entriesCount = readU32();
        const entries = [];
        for (let i = 0; i < entriesCount; i++) {
            // ID
            const idLength = readU16();
            const idBytes = new Uint8Array(buffer, offset, idLength);
            const id = textDecoder.decode(idBytes);
            offset += idLength;

            // Codes
            const entryCodeLength = readU16();
            const entryCodeBytes = new Uint8Array(buffer, offset, entryCodeLength);
            const entryCodes = textDecoder.decode(entryCodeBytes).split(',');
            offset += entryCodeLength;

            // Name
            const entryNameLength = readU16();
            const entryNameBytes = new Uint8Array(buffer, offset, entryNameLength);
            const entryName = textDecoder.decode(entryNameBytes);
            offset += entryNameLength;

            // Authors
            const authorsCount = readU16();
            const authors = [];
            for (let j = 0; j < authorsCount; j++) {
                const authorIndex = readU16();
                authors.push(authorIndex);
            }

            // Tags
            const entryTagsCount = readU16();
            const entryTags = [];
            for (let j = 0; j < entryTagsCount; j++) {
                const tagIndex = readU16();
                entryTags.push(tagIndex);
            }

            // updated_at
            const entryUpdatedAt = Number(dataView.getBigUint64(offset));
            offset += 8;

            // archived_at
            const entryArchivedAt = Number(dataView.getBigUint64(offset));
            offset += 8;

            // Path
            const entryPathLength = readU16();
            const entryPathBytes = new Uint8Array(buffer, offset, entryPathLength);
            const entryPath = textDecoder.decode(entryPathBytes);
            offset += entryPathLength;

            // Main image path
            const mainImagePathLength = readU16();
            let main_image_path: string | null = null;
            if (mainImagePathLength > 0) {
                const mainImagePathBytes = new Uint8Array(buffer, offset, mainImagePathLength);
                main_image_path = textDecoder.decode(mainImagePathBytes);
                offset += mainImagePathLength;
            }

            entries.push({
                id: id,
                codes: entryCodes,
                name: entryName,
                authors: authors,
                tags: entryTags,
                updated_at: entryUpdatedAt,
                archived_at: entryArchivedAt,
                path: entryPath,
                main_image_path: main_image_path
            });
        }

        channels.push({
            code: code,
            name: name,
            description: description,
            category: category,
            tags: tags,
            path: path,
            entries: entries
        });
    }

    return {
        updated_at,
        all_tags,
        all_authors,
        all_categories,
        schemaStyles,
        channels
    };
}
