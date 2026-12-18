import { ForumChannel, Snowflake } from "discord.js";
import { DictionaryEntryStatus } from "../archive/DictionaryManager.js";
import type { GuildHolder } from "../GuildHolder.js";
import { Notifier } from "../notify/Notifier.js";
import { truncateStringWithEllipsis } from "../utils/StringUtils.js";

/** /debug importdictionary: creating approved dictionary entries (one forum post each) from a JSON list. */

export type DictionaryImportResult = {
    /** One line per entry (created, skipped and why), as the command reports them. */
    results: string[];
    created: number;
    skipped: number;
};

/**
 * Imports entries ({ terms | term | id, definition }) in order, skipping those with no terms, no definition or a
 * term already defined (by earlier entries too), then commits and pushes what was created. Runs under the
 * repository lock.
 */
export async function importDictionaryEntries(guildHolder: GuildHolder, dictionaryChannel: ForumChannel, payload: unknown[]): Promise<DictionaryImportResult> {
    const dictionaryManager = guildHolder.getDictionaryManager();
    const normalizeTerm = (term: string) => term.trim().toLowerCase();

    const existingEntries = await dictionaryManager.listEntries();
    const existingTerms = new Map<string, Snowflake>();
    for (const entry of existingEntries) {
        for (const term of entry.terms || []) {
            const normalized = normalizeTerm(term);
            if (normalized) {
                existingTerms.set(normalized, entry.id);
            }
        }
    }

    const repositoryManager = guildHolder.getRepositoryManager();
    const results: string[] = [];
    let created = 0;
    let skipped = 0;

    await repositoryManager.withRepoLock(async () => {
        for (let i = 0; i < payload.length; i++) {
            const rawEntry = payload[i];
            if (!rawEntry || typeof rawEntry !== 'object') {
                results.push(`Entry #${i + 1}: skipped (not an object).`);
                skipped++;
                continue;
            }
            const fields = rawEntry as Record<string, unknown>;

            const termSource: unknown[] = Array.isArray(fields.terms) ? fields.terms : [];
            if (typeof fields.term === 'string') {
                termSource.push(fields.term);
            }
            if (typeof fields.id === 'string' && termSource.length === 0) {
                termSource.push(fields.id);
            }

            const terms = termSource.map(t => String(t).trim()).filter(Boolean);
            if (terms.length === 0) {
                results.push(`Entry #${i + 1}: skipped (no terms).`);
                skipped++;
                continue;
            }

            const normalizedTerms = terms.map(normalizeTerm).filter(Boolean);
            const duplicateTerm = normalizedTerms.find(t => existingTerms.has(t));
            if (duplicateTerm) {
                results.push(`Entry "${terms[0]}": skipped (term already exists).`);
                skipped++;
                continue;
            }

            const definition = String(fields.definition ?? '').trim();
            if (!definition) {
                results.push(`Entry "${terms[0]}": skipped (no definition).`);
                skipped++;
                continue;
            }

            const threadName = truncateStringWithEllipsis(terms.join(', '), 100);

            try {
                const thread = await Notifier.forumPost('command-output', dictionaryChannel, {
                    name: threadName,
                    message: {
                        content: definition,
                        allowedMentions: { parse: [] },
                    },
                }).catch(() => null);

                if (!thread) {
                    results.push(`Entry "${terms[0]}": failed to create a thread.`);
                    skipped++;
                    continue;
                }

                const entry = await dictionaryManager.ensureEntryForThread(thread).catch(() => null);
                if (!entry) {
                    results.push(`Entry "${terms[0]}": failed to record dictionary entry.`);
                    skipped++;
                    continue;
                }

                entry.terms = terms;
                entry.definition = definition;
                entry.status = DictionaryEntryStatus.APPROVED;
                entry.updatedAt = Date.now();
                entry.references = [];

                await dictionaryManager.saveEntry(entry);
                await dictionaryManager.updateStatusMessage(entry, thread);

                for (const term of normalizedTerms) {
                    existingTerms.set(term, entry.id);
                }

                created++;
                results.push(`Entry "${terms[0]}": created at ${thread.url}`);
            } catch (e: any) {
                results.push(`Entry "${terms[0]}": failed (${e.message || e}).`);
                skipped++;
            }
        }

        if (created > 0) {
            let commitError: string | null = null;
            await repositoryManager.commit(`Imported ${created} dictionary ${created === 1 ? 'entry' : 'entries'}`).catch((e: any) => {
                commitError = e.message || String(e);
            });
            if (commitError) {
                results.push(`Warning: changes were staged but commit failed: ${commitError}`);
            } else {
                await repositoryManager.push().catch((e: any) => {
                    results.push(`Warning: commit succeeded but push failed: ${e.message || e}`);
                });
            }
        }
    });

    return { results, created, skipped };
}
