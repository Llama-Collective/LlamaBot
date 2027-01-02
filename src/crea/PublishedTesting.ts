import type { ArchiveEntryData } from "../archive/ArchiveEntry.js";
import { RepositoryConfigs } from "../archive/RepositoryConfigs.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import type { GuildHolder } from "../GuildHolder.js";
import { withOpenThread } from "../guild/ThreadArchive.js";
import { MAX_CONTENT } from "../review/MessagePacking.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import { editExactMessage } from "../ui/Outbound.js";
import { getCreaURL } from "../utils/attachments/AttachmentMessages.js";
import { buildGithubMediaContentURL, buildGithubRawContentURL, getGithubOwnerAndProject } from "../utils/GithubUrls.js";
import { managedFile, safeJoinPath } from "../utils/SafePath.js";
import { CREA_FOLDER, CREA_INDEX_FILE, CREA_SESSION_FILE } from "./CreaPublish.js";
import { evidenceLines, generatedEvidence } from "./PublishedEvidence.js";
import type { CreaRecordSnapshot, CreaRecordState } from "./CreaRecord.js";
import { coverageLine, currentCounts, outcomeLine, recordLink } from "./FindingOverview.js";
import { testingEnabled } from "./TestingCredits.js";

const heading = "## Testing\n**Crea · ";
const emptyStatus = "No current findings**";
type Section = { text: string; compact: string; alternatives: string[]; reserve: number };

/** Conversation activity alone should never fetch or reopen an archive thread. */
export function testingDisplayChanged(before: CreaRecordState | null, after: CreaRecordState) {
    const inputs = (record: CreaRecordState | null) =>
        [record?.id, !!record?.people, !!record?.timelines, record?.counts, record?.files];
    return JSON.stringify(inputs(before)) !== JSON.stringify(inputs(after));
}

/** The durable record only stores totals and file identities. Reuse the signed public record,
 * including after a restart. A missing service must not prevent publishing the design. */
export async function postTestingRecord(holder: GuildHolder, id: string, stored: CreaRecordState | null): Promise<CreaRecordSnapshot | null> {
    if (!stored?.people || !stored.conversations || !stored.counts || !testingEnabled(holder)) return stored;
    const {readCreaRecord} = await import("./CreaRecord.js");
    const live = await readCreaRecord(holder, id);
    return live?.id === stored.id ? live : stored;
}

/** The record is a Discord link only. Only a completed GitHub export can supply a session download. */
export function testingSection(holder: GuildHolder, entry: ArchiveEntryData, entryPath: string, branch: string,
    record: CreaRecordSnapshot | null, exported: boolean): Section | undefined {
    const visible = record && record.people && /^[\w-]{22}$/.test(record.id) ? record : null;
    const counts = visible && currentCounts(visible, entry.attachments);
    const verdict = counts && outcomeLine(counts);
    if (!exported && !visible?.timelines && !verdict) return;
    const status = verdict || (visible?.files?.length && !counts ? "Files changed · retest needed" : "No current verdict");
    const coverage = counts && coverageLine(counts);
    const title = heading + status + "**" + (coverage ? " · " + coverage : "");
    const evidence = visible ? `[Testing record](<${recordLink(visible.id)}>)` : "";
    const download: string[] = [];
    const url = holder.getConfigManager().getConfig(GuildConfigs.GITHUB_REPO_URL);
    if (url) {
        const {owner, project} = getGithubOwnerAndProject(url);
        const extensions = holder.getRepositoryManager().getConfigManager().getConfig(RepositoryConfigs.LFS_EXTENSIONS);
        const build = extensions.includes("zip") ? buildGithubMediaContentURL : buildGithubRawContentURL;
        const path = [entryPath, CREA_FOLDER, CREA_SESSION_FILE].join("/").split("/").map(encodeURIComponent).join("/");
        const file = build(owner, project, branch, path);
        const view = getCreaURL(file, true);
        if (view) download.push(`[Open in Crea](<${view}>)`);
        download.push(`[Download session](<${file}>)`);
    }
    if (!evidence && !download.length) return;
    const checks = visible && counts ? evidenceLines(visible, entry.attachments) : [];
    // Drop whole checks, then the focused link, before giving up the overview or cutting a measurement in half.
    const details = checks.length ? [checks.map(check => check.linked).join("\n"), checks[0].linked, checks[0].text, ""] : [""];
    const render = (detail: string, links: string[]) =>
        [title, detail, [evidence, ...links].filter(Boolean).join(" · ")].filter(Boolean).join("\n");
    const layouts = (links: string[]) => [...new Set([
        ...details.map(detail => render(detail, links)),
        ...details.slice(-2).map(detail => render(detail, links.slice(-1))),
    ])].filter(text => text.length <= MAX_CONTENT);
    // Reserve room for the background export. Never publish its links until both files exist.
    const complete = layouts(download);
    const alternatives = exported ? complete : layouts([]);
    if (!alternatives.length) return;
    const text = alternatives[0], compact = alternatives[alternatives.length - 1];
    return {text, compact, alternatives, reserve: Math.max(text.length, complete[0]?.length ?? 0) + 80};
}

function generatedSuffix(suffix: string) {
    const [status, ...details] = suffix.split("\n");
    const links = details.pop();
    if (!/^[^\n]+\*\*(?: · [^\n]+)?$/.test(status) || !links) return false;
    let id: string | undefined;
    const known = links.split(" · ").every(link => {
        const match = /^\[(Testing record|Open in Crea|Download session)\]\(<(https?:\/\/[^<> ]+)>\)$/.exec(link);
        if (!match) return false;
        if (match[1] === "Testing record") {
            id = match[2].slice(-22);
            return /^[\w-]{22}$/.test(id) && match[2] === recordLink(id);
        }
        const address = match[1] === "Open in Crea" ? URL.parse(match[2])?.searchParams.get("url") : match[2];
        return !!address && /^https:\/\/(?:raw|media)\.githubusercontent\.com\/.+\/crea\/session\.crea\.zip$/.test(address)
            && (match[1] === "Download session" || match[2] === getCreaURL(address, true));
    });
    return known && generatedEvidence(details, id);
}

/** A later export or verdict updates only our generated suffix, never the poster's own Testing heading. */
export function withTesting(content: string, section: Section | undefined): string | undefined {
    const start = content.lastIndexOf(heading);
    let prefix = content;
    if (start >= 0 && (start === 0 || content.slice(start - 2, start) === "\n\n")) {
        const suffix = content.slice(start + heading.length);
        if (generatedSuffix(suffix) || (start === 0 && suffix === emptyStatus)) prefix = start ? content.slice(0, start - 2) : "";
    }
    // A hidden last finding can leave no record to show. Keep a standalone bot message reusable.
    if (!section) return prefix === content ? undefined : prefix || heading + emptyStatus;
    const lead = prefix ? prefix + "\n\n" : "";
    for (const text of section.alternatives) if (lead.length + text.length <= MAX_CONTENT) return lead + text;
}

export async function publishedTesting(holder: GuildHolder, entry: ArchiveEntryData, folder: string, entryPath: string,
    branch: string, record: CreaRecordSnapshot | null) {
    if (!testingEnabled(holder)) return;
    const exists = async (name: string) => (await managedFile(safeJoinPath(folder, CREA_FOLDER, name)).catch(() => null))?.size;
    const exported = !!(await exists(CREA_INDEX_FILE) && await exists(CREA_SESSION_FILE));
    return testingSection(holder, entry, entryPath, branch, record, exported);
}

/** Serialized with republishing and retraction. Never append a new message after someone's discussion. */
export async function refreshPublishedTesting(submission: Submission, snapshot?: CreaRecordSnapshot) {
    const holder = submission.getGuildHolder();
    const config = submission.getConfigManager();
    if (!testingEnabled(holder) || config.getConfig(C.STATUS) !== SubmissionStatus.ACCEPTED || !config.getConfig(C.POST)) return;
    const saved = config.getConfig(C.CREA_RECORD);
    const record = snapshot ?? await postTestingRecord(holder, submission.getId(), saved);
    if (record?.id !== saved?.id) return;
    const repository = holder.getRepositoryManager();
    return repository.withRepoLock(async () => {
        if (repository.getLastPushError() || config.getConfig(C.STATUS) !== SubmissionStatus.ACCEPTED ||
            !testingEnabled(holder)) return;
        const current = config.getConfig(C.CREA_RECORD);
        if (current !== saved && (!current || testingDisplayChanged(saved, current))) return;
        const found = await repository.findEntryBySubmissionId(submission.getId());
        if (!found) return;
        const entry = found.entry.getData(), post = entry.post;
        if (!post || post.threadId !== config.getConfig(C.POST)?.threadId || entry.id !== submission.getId()) return;
        const section = await publishedTesting(holder, entry, found.entry.getFolderPath(), found.channelRef.path + "/" + found.entryRef.path,
            repository.getBranchName(), record);
        if (!section && !snapshot) return;
        const thread = await holder.getGuild().channels.fetch(post.threadId);
        if (!thread?.isThread() || thread.guildId !== holder.getGuildId() || thread.parentId !== post.forumId ||
            thread.ownerId !== thread.client.user.id || thread.locked) return;
        const id = post.continuingMessageIds.at(-1) || post.threadId;
        const message = await thread.messages.fetch({message: id, force: true, cache: false});
        if (message.id !== id || message.channelId !== thread.id || message.webhookId || message.author.id !== thread.client.user.id) return;
        const content = withTesting(message.content, section);
        if (!content) return;
        if (content !== message.content) await withOpenThread(thread, () =>
            editExactMessage(message, { content, allowedMentions: { parse: [] } }));
        return content.includes("[Download session](");
    });
}
