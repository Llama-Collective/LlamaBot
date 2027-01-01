import { ConfigManager } from "../config/ConfigManager.js";
import { RepositoryConfigs } from "./RepositoryConfigs.js";
import { ArchiveChannel } from "./ArchiveChannel.js";
import { ArchiveEntry, ArchiveEntryData, entryHistory, entryTimes } from "./ArchiveEntry.js";
import { ArchiveRepository } from "./ArchiveRepository.js";
import { ArchiveStore } from "./ArchiveStore.js";
import { EmbeddingIndex, WantedDocument } from "./EmbeddingIndex.js";
import { EmbeddingsSearchResult } from "../llm/EmbeddingUtils.js";
import { PersistentIndex, PersistentIndexChannel, PersistentIndexEntry, serializePersistentIndex } from "../utils/PersistentIndexUtils.js";
import { postToMarkdown } from "../utils/MarkdownUtils.js";
import { transformOutputWithReferencesForEmbeddings } from "../utils/ReferenceUtils.js";
import { getAuthorName, splitCode } from "../utils/Util.js";
import { safeJoinPath } from "../utils/SafePath.js";
import { writeFileAtomic } from "../utils/AtomicFile.js";

/** The archive's search data: persistent.idx (for the website) and the entries' embeddings and vector index. */
export class ArchiveSearchIndex {
    private embeddingIndex: EmbeddingIndex;

    constructor(
        private readonly folderPath: string,
        private readonly repo: ArchiveRepository,
        private readonly store: ArchiveStore,
        private readonly configManager: ConfigManager,
    ) {
        this.embeddingIndex = new EmbeddingIndex({
            embeddingsPath: safeJoinPath(this.folderPath, 'embeddings.json'),
            indexPath: safeJoinPath(this.folderPath, 'hnsw.idx'),
        });
    }

    private getPersistentIndexPath(): string {
        return safeJoinPath(this.folderPath, 'persistent.idx');
    }

    async getClosest(embedding: Int8Array, numNeighbors: number): Promise<EmbeddingsSearchResult[]> {
        return this.embeddingIndex.search(embedding, numNeighbors);
    }

    /** Rebuilds persistent.idx and the embeddings and stages them. Requires the repository lock. */
    async build(): Promise<void> {
        this.repo.assertLockHeld('RepositoryManager.buildPersistentIndexAndEmbeddings');
        const authors = new Map<string, number>();
        const tags = new Map<string, number>();
        const categories = new Map<string, number>();

        const channelReferences = await this.store.getChannelReferences();

        channelReferences.sort((a, b) => a.position - b.position);

        const channels: PersistentIndexChannel[] = [];

        // The entries embedded: identified by current code, read again from their folder when embedded.
        const wanted: WantedDocument<string>[] = [];

        let latestUpdate = 0;

        for (const channelRef of channelReferences) {
            const channelPath = safeJoinPath(this.folderPath, channelRef.path);
            const archiveChannel = await ArchiveChannel.requireFromFolder(channelPath);
            const entryRefs = archiveChannel.getData().entries;


            const entries: PersistentIndexEntry[] = [];

            const channelTags = new Set<number>();

            for (const entryRef of entryRefs) {
                const entryPath = safeJoinPath(channelPath, entryRef.path);
                const archiveEntry = await ArchiveEntry.fromFolder(entryPath);
                if (!archiveEntry) {
                    continue;
                }
                const entryData = archiveEntry.getData();

                // map authors
                const authorIndexes = entryData.authors.map(author => {
                    const name = getAuthorName(author);
                    if (!authors.has(name)) {
                        authors.set(name, authors.size);
                    }
                    return authors.get(name)!;
                });

                // map tags
                const tagIndexes = entryData.tags.map(tag => {
                    if (!tags.has(tag.name)) {
                        tags.set(tag.name, tags.size);
                    }
                    const tagIndex = tags.get(tag.name)!;
                    channelTags.add(tagIndex);
                    return tagIndex;
                });


                const currentCode = entryData.code;
                const pastCodes = entryHistory(entryData).codes.filter(code => code !== currentCode);
                const { archivedAt, updatedAt } = entryTimes(entryData);
                entries.push({
                    id: entryData.id,
                    codes: [currentCode, ...pastCodes],
                    name: entryData.name,
                    authors: authorIndexes,
                    tags: tagIndexes,
                    path: entryRef.path,
                    archived_at: archivedAt,
                    updated_at: updatedAt,
                    main_image_path: entryData.images.length > 0 ? entryData.images[0].path || null : null
                });

                if (updatedAt > latestUpdate) {
                    latestUpdate = updatedAt;
                }

                wanted.push({ identifier: currentCode, updatedAt, source: entryPath });
            }

            // map categories
            if (!categories.has(channelRef.category)) {
                categories.set(channelRef.category, categories.size);
            }
            const categoryIndex = categories.get(channelRef.category)!;

            channels.push({
                code: channelRef.code,
                name: channelRef.name,
                description: channelRef.description,
                category: categoryIndex,
                tags: Array.from(channelTags),
                path: channelRef.path,
                entries: entries
            })
        }

        const persistentIndex: PersistentIndex = {
            schemaStyles: this.configManager.getConfig(RepositoryConfigs.POST_STYLE),
            updated_at: latestUpdate,
            all_authors: Array.from(authors.keys()),
            all_tags: Array.from(tags.keys()),
            all_categories: Array.from(categories.keys()),
            channels: channels
        };

        const serialized = serializePersistentIndex(persistentIndex);

        const indexPath = this.getPersistentIndexPath();
        await writeFileAtomic(indexPath, Buffer.from(serialized));

        await this.repo.getGit()?.add(indexPath);

        // now handle embeddings refresh
        await this.embeddingIndex.refresh(wanted, {
            chunkSize: 60,
            prepare: async (entryPaths) => {
                const entries = (await Promise.all(entryPaths.map(async entryPath => {
                    const archiveEntry = await ArchiveEntry.fromFolder(entryPath);
                    if (!archiveEntry) {
                        return null;
                    }
                    const entryData = archiveEntry.getData();
                    return entryData;
                }))).filter((e): e is ArchiveEntryData => e !== null);

                return entries.map(entryData => {
                    const channelRef = channelReferences.find(c => c.code === splitCode(entryData.code).channelCode);
                    const lines = [];
                    lines.push('Name: ' + entryData.name);
                    if (channelRef) {
                        lines.push('Category: ' + channelRef.category + ' > ' + channelRef.name);
                    }
                    lines.push('Tags: ' + entryData.tags.map(t => t.name).join(', '));
                    lines.push('Authors: ' + entryData.authors.map(a => getAuthorName(a)).join(','));
                    lines.push('')
                    lines.push(transformOutputWithReferencesForEmbeddings(postToMarkdown(entryData.records, entryData.styles, persistentIndex.schemaStyles), entryData.references));
                    return { identifier: entryData.code, updatedAt: entryTimes(entryData).updatedAt, text: lines.join('\n') };
                });
            },
            onEmbedError: (e) => {
                console.error("Error generating document embeddings for archive entries:", e);
            },
            stage: (path) => this.repo.getGit()?.add(path),
        });
    }
}
