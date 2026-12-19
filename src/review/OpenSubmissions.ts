import { currentJob } from "../staff/Jobs.js";
import fs from "node:fs/promises";
import path from "node:path";
import type { GuildHolder } from "../GuildHolder.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { isOpenStatus } from "../submissions/SubmissionRules.js";

type OpenSubmission = { id: string; editor: string };
type Summary = { mtime: number; inode: number; open: boolean; editor: string; hasTestPanel: boolean };
const known = new WeakMap<GuildHolder, Map<string, Summary>>();

/** Read just the queue fields. Live edits take precedence over the last saved copy. */
export async function openSubmissions(holder: GuildHolder, options: { withTestPanel?: boolean } = {}): Promise<OpenSubmission[]> {
    const manager = holder.getSubmissionsManager();
    const folder = path.join(holder.getGuildFolder(), "submissions");
    const ids = new Set(await manager.getSubmissionsList());
    const cache = known.get(holder) ?? new Map<string, Summary>();
    known.set(holder, cache);
    const open: OpenSubmission[] = [];
    const job = currentJob(holder);
    for (const id of ids) {
        job?.checkpoint();
        const config = manager.cachedSubmission(id)?.getConfigManager();
        if (config) {
            if (options.withTestPanel && (!config.getConfig(SubmissionConfigs.CREA_RECORD) || !config.getConfig(SubmissionConfigs.STATUS_MESSAGE_ID))) continue;
            if (isOpenStatus(config.getConfig(SubmissionConfigs.STATUS))) {
                open.push({ id, editor: config.getConfig(SubmissionConfigs.ASSIGNED_EDITOR) });
            }
            continue;
        }
        const file = path.join(folder, id, "submission.json");
        const stat = await fs.stat(file).catch(() => null);
        if (!stat) continue;
        let summary = cache.get(id);
        if (!summary || stat.mtimeMs !== summary.mtime || stat.ino !== summary.inode) {
            const data = await fs.readFile(file, "utf-8").then(text => JSON.parse(text)).catch(() => null);
            if (!data || !SubmissionConfigs.STATUS.accepts(data[SubmissionConfigs.STATUS.id])) continue;
            const editor = data[SubmissionConfigs.ASSIGNED_EDITOR.id];
            summary = {
                mtime: stat.mtimeMs, inode: stat.ino, open: isOpenStatus(data[SubmissionConfigs.STATUS.id]),
                editor: typeof editor === "string" ? editor : "",
                hasTestPanel: !!data[SubmissionConfigs.CREA_RECORD.id] && !!data[SubmissionConfigs.STATUS_MESSAGE_ID.id],
            };
            cache.set(id, summary);
        }
        if (summary.open && (!options.withTestPanel || summary.hasTestPanel)) open.push({ id, editor: summary.editor });
    }
    for (const id of cache.keys()) if (!ids.has(id)) cache.delete(id);
    return open;
}
