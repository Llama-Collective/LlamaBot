import type { ArchiveEntry, ArchiveEntryData } from "../archive/ArchiveEntry.js";
import type { GuildHolder } from "../GuildHolder.js";
import { ReferenceType } from "../utils/ReferenceUtils.js";
import type { DesignerRoles } from "./DesignerRoles.js";

/** What the guild does when the repository adds, updates or removes an archive entry. */
export class ArchiveHooks {
    constructor(private readonly guildHolder: GuildHolder, private readonly designerRoles: DesignerRoles) { }

    public async onPostAdd(entryData: ArchiveEntryData) {
        this.guildHolder.getDictionaryManager().invalidateArchiveIndex();
        this.guildHolder.requestRetagging();
        await this.designerRoles.updateDesignerRoles(entryData.id, [], entryData.authors).catch(e => {
            console.error(`Error adding designers for entry ${entryData.id}:`, e);
        });
    }

    public async onPostUpdate(oldEntryData: ArchiveEntryData, newEntryData: ArchiveEntryData) {
        await this.designerRoles.updateDesignerRoles(newEntryData.id, oldEntryData.authors, newEntryData.authors).catch(e => {
            console.error(`Error updating designers for entry ${newEntryData.id}:`, e);
        });
    }

    /**
     * Runs after an entry left the archive. Must be called without the repository lock held: it takes the lock to
     * remove the references to the entry, and commits and pushes that change.
     */
    public async onPostDelete(entryData: ArchiveEntryData) {
        const repositoryManager = this.guildHolder.getRepositoryManager();
        const dictionaryManager = this.guildHolder.getDictionaryManager();

        dictionaryManager.invalidateArchiveIndex();
        await this.designerRoles.updateDesignerRoles(entryData.id, entryData.authors, []).catch(e => {
            console.error(`Error removing designers for entry ${entryData.id}:`, e);
        });

        await repositoryManager.withRepoLock(async () => {
            await repositoryManager.iterateAllEntries(async (entry: ArchiveEntry) => {
                if (entry.getData().id === entryData.id) {
                    return;
                }

                // check references
                const otherData = entry.getData();
                const references = otherData.references;
                const authorReferences = otherData.author_references;

                const newReferences = references.filter(r => !(r.type === ReferenceType.ARCHIVED_POST && r.id === entryData.id));
                const newAuthorReferences = authorReferences.filter(r => !(r.type === ReferenceType.ARCHIVED_POST && r.id === entryData.id));
                const updated = newReferences.length !== references.length || newAuthorReferences.length !== authorReferences.length;
                otherData.references = newReferences;
                otherData.author_references = newAuthorReferences;

                if (updated && otherData.post) {
                    await repositoryManager.addOrUpdateEntryFromData(otherData, otherData.post.forumId, {}, async () => {
                        // do nothing
                    }).catch(e => {
                        console.error("Error updating entry for URL update:", e);
                    });
                }
            }).catch(e => {
                console.error("Error iterating all entries:", e);
            });

            // update definitions (referencedBy holds entry codes)
            await dictionaryManager.iterateEntries(async (definition) => {

                const newReferences = definition.references.filter(r => !(r.type === ReferenceType.ARCHIVED_POST && r.id === entryData.id));
                let updated = newReferences.length !== definition.references.length;
                const newReferencedBy = definition.referencedBy.filter(code => code !== entryData.code);
                if (newReferencedBy.length !== definition.referencedBy.length) {
                    updated = true;
                }

                definition.references = newReferences;
                definition.referencedBy = newReferencedBy;

                if (updated) {
                    await dictionaryManager.saveEntry(definition);
                    await dictionaryManager.updateStatusMessage(definition).catch(e => {
                        console.error("Error updating definition status message:", e);
                    });
                }
            }).catch(e => {
                console.error("Error removing references from definitions:", e);
            });

            await repositoryManager.commitAndPush(`Removed references to ${entryData.name} (${entryData.code})`);
        });
    }
}
