import { MessageFlags } from "discord.js";
import { editExactMessage } from "../ui/Outbound.js";
import { isFeatureOn } from "../features/Features.js";
import { routeNotice } from "../notify/NoticePolicy.js";
import { Notifier } from "../notify/Notifier.js";
import { isThreadQuiet } from "../notify/ThreadQuiet.js";
import type { Image } from "../submissions/Image.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import type { ReviewChange } from "../submissions/SubmissionState.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import { count, silent } from "../ui/Design.js";
import { getAuthorKey } from "../utils/AuthorUtils.js";
import { displayAttachmentLink } from "../utils/attachments/AttachmentKinds.js";
import { MAX_CONTENT } from "./MessagePacking.js";
import { truncateFileName } from "../utils/StringUtils.js";

type Subject = ReviewChange["subject"];
type Config = ReturnType<Submission["getConfigManager"]>;
export const CHANGE_LINE_LIMIT = 210;
const clean = (text: string) =>
    text
        .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\x60]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
export function quoteReviewName(value: string, limit = 96) {
    const name = clean(value).replace(/https?:\/\/\S+/gi, "[link]");
    return "`" + truncateFileName(name || "unnamed", limit) + "`";
}
const quote = (value: string) => quoteReviewName(value);

type Media = Pick<Image, "id" | "name" | "url" | "description" | "alt">;
type EditText = { summary: string; thread?: string };

function media(files: Image[] | null): Media[] {
    return (files ?? []).map(({ id, name, url, description, alt }) => ({
        id,
        name,
        url,
        description: description || "",
        alt: alt || "",
    }));
}

/** Compare saved upload identities. An alias or renewed Discord URL is not a replacement. */
export function mediaDelta(before: readonly Media[], after: readonly Media[]) {
    const removed = before.filter((file) => !after.some((other) => file.id === other.id));
    const added = after.filter((file) => !before.some((other) => file.id === other.id));
    const kept = after.flatMap(file => {
        const old = before.find(item => item.id === file.id);
        return old ? [{ old, file }] : [];
    });
    const renamed = kept.filter(({ old, file }) => old.name !== file.name);
    const described = kept.filter(({ old, file }) => (old.description || "") !== (file.description || "")).map(({ file }) => file);
    const alt = kept.filter(({ old, file }) => (old.alt || "") !== (file.alt || "")).map(({ file }) => file);
    const reordered = before.filter(file => !removed.includes(file)).some((file, index) => file.id !== kept[index]?.file.id);
    return { removed, added, renamed, described, alt, reordered };
}

/** Fit whole raw upload URLs, prioritising the new files. Keep only the short, link-free summary on disk. */
function mediaEdit(before: Media[], after: Media[], noun: string, by: string): EditText {
    const { removed, added, renamed, described, alt, reordered } = mediaDelta(before, after);
    const links = new Map<string, string>();
    const label = (file: Media) => links.get(file.id) ?? quote(file.name);
    const list = (files: Media[]) => {
        if (files.length === 1) return label(files[0]);
        const shown = files.filter((file) => links.has(file.id));
        if (!shown.length) return count(files.length, noun);
        const more = files.length - shown.length;
        return shown.map(label).join(" · ") + (more ? ` and ${more} more` : "");
    };

    function describe() {
        if (removed.length === 1 && added.length === 1) {
            return removed[0].name === added[0].name
                ? `uploaded a new copy of ${label(added[0])}`
                : `replaced ${label(removed[0])} with ${label(added[0])}`;
        }
        if (added.length || removed.length)
            return [added.length && "added " + list(added), removed.length && "removed " + list(removed)]
                .filter(Boolean)
                .join(" and ");
        const changes: string[] = [];
        if (renamed.length) {
            const { old, file } = renamed[0];
            changes.push(`renamed ${label(old)} to ${quote(file.name)}`);
        }
        if (described.length) {
            changes.push(
                described.length === 1 && renamed[0]?.file.id === described[0].id
                    ? "updated its description"
                    : `updated ${described.length === 1 ? "the description" : "descriptions"} for ${list(described)}`
            );
        }
        if (alt.length) changes.push(`updated alt text for ${list(alt)}`);
        if (reordered) changes.push(changes.length || !links.size ? `reordered the ${noun}s` : `reordered ${list(after)}`);
        return changes.join(" and ");
    }

    const summary = describe();
    if (!summary) return { summary };
    const budget = MAX_CONTENT - `<@${by}> `.length;
    // For a rename, the chip shows the old name and the sentence supplies the new name.
    for (const file of added.length || removed.length ? [...added, ...removed] : before) {
        const direct = displayAttachmentLink(file.url, file.name);
        if (!direct) continue;
        links.set(file.id, direct);
        if (describe().length > budget) links.delete(file.id);
    }
    const thread = describe();
    return { summary, thread: thread === summary ? undefined : thread };
}

function tags(cfg: Config) {
    return (cfg.getConfig(C.TAGS) ?? []).map((tag) => tag.name);
}

export function tagSummary(before: string[], after: string[]) {
    const added = after.filter((name) => !before.includes(name));
    const removed = before.filter((name) => !after.includes(name));
    const named = (names: string[]) =>
        names.length > 2
            ? count(names.length, "tag")
            : "the " + names.map(quote).join(" and ") + (names.length === 1 ? " tag" : " tags");
    return [added.length && "added " + named(added), removed.length && "removed " + named(removed)].filter(Boolean).join(" and ");
}

/** Only deliberate content edits reach this function. A status refresh, an upload or a visit never does. */
function compare(cfg: Config, subject: Exclude<Subject, "Draft" | "Title">, by: string): () => string | EditText {
    switch (subject) {
        case "Files":
        case "Images": {
            const key = subject === "Images" ? C.IMAGES : C.ATTACHMENTS;
            const before = media(cfg.getConfig(key));
            return () => mediaEdit(before, media(cfg.getConfig(key)), subject === "Images" ? "image" : "file", by);
        }
        case "Credits": {
            // A profile lookup or avatar refresh is not an edit. Never reveal hidden authors or private notes.
            const credits = () =>
                JSON.stringify(
                    (cfg.getConfig(C.AUTHORS) ?? []).map((person) => [
                        getAuthorKey(person),
                        !!person.dontDisplay,
                        person.reason || "",
                        person.url || "",
                    ])
                );
            const before = credits();
            return () => (before === credits() ? "" : "updated the author credits");
        }
        case "Channel":
        case "Tags": {
            const channel = cfg.getConfig(C.ARCHIVE_CHANNEL_ID);
            const previous = tags(cfg);
            return () => {
                const next = cfg.getConfig(C.ARCHIVE_CHANNEL_ID);
                const moved =
                    subject === "Channel" && channel !== next
                        ? `changed the archive channel from <#${channel}> to <#${next}>`
                        : "";
                return [moved, tagSummary(previous, tags(cfg))].filter(Boolean).join(" and ");
            };
        }
        case "Relations": {
            const before = JSON.stringify(cfg.getConfig(C.RELATIONS));
            return () => (before === JSON.stringify(cfg.getConfig(C.RELATIONS)) ? "" : "updated the links to related posts");
        }
        case "Timelines": {
            const excluded = () => JSON.stringify(cfg.getConfig(C.CREA_PUBLISH)?.leaveOut.slice().sort() ?? null);
            const before = excluded();
            return () => (before === excluded() ? "" : "updated which Crea timelines will be published");
        }
    }
}

export function reviewStarted(submission: Submission): boolean {
    const status = submission.getConfigManager().getConfig(C.STATUS);
    return (
        (status === SubmissionStatus.NEED_ENDORSEMENT ||
            status === SubmissionStatus.WAITING ||
            status === SubmissionStatus.ACCEPTED) &&
        isFeatureOn(submission.getGuildHolder(), "panel")
    );
}

/** Take a short-lived snapshot before mutating. Call the returned save only after validation and processing succeed. */
export function prepareReviewEdit(submission: Submission, by: string, subject: Exclude<Subject, "Draft" | "Title">) {
    const describe = reviewStarted(submission) ? compare(submission.getConfigManager(), subject, by) : null;
    return async () => {
        const edit = describe?.();
        const { summary, thread } = typeof edit === "string" ? { summary: edit, thread: undefined } : (edit ?? {});
        if (!summary) return submission.save();
        await saveReviewChange(submission, { by, subject, summary }, thread);
    };
}

/** Only section labels from the structural diff may be public. Do not relay an agent's private edit instructions. */
export function draftChange(delta: string) {
    const summary = clean(delta).replaceAll("; ", " and ");
    if (!/^[\p{L}\p{N} ,]{1,140}$/u.test(summary)) return "updated the draft";
    if (/^edited [\p{L}\p{N} ]+$/u.test(summary) && !summary.includes(" and ")) return "edited the draft’s " + summary.slice(7);
    return summary + " in the draft";
}

export function titleChange(old: string, next: string) {
    return `renamed the submission from ${quote(old)} to ${quote(next)}`;
}

export function changeLine(change: ReviewChange) {
    if (!change.by && change.subject === "Title")
        return "The submission was " + change.summary.replace("the submission ", "") + ".";
    return (change.by ? `<@${change.by}> ` : "LlamaBot ") + change.summary + ".";
}

/** Keep one pointer. Discord holds the notices. No copies of drafts, upload links or private prompts are saved here. */
export async function saveReviewChange(submission: Submission, edit: Omit<ReviewChange, "at" | "messageId">, linked?: string) {
    const cfg = submission.getConfigManager();
    const previous = cfg.getConfig(C.REVIEW_CHANGE);
    const change: ReviewChange = { ...edit, at: Date.now() };
    cfg.setConfig(C.REVIEW_CHANGE, change);
    try {
        await submission.save(true);
    } catch (error) {
        if (cfg.getConfig(C.REVIEW_CHANGE) === change) cfg.setConfig(C.REVIEW_CHANGE, previous);
        throw error;
    }
    try {
        const holder = submission.getGuildHolder();
        if (routeNotice(holder, "review-change", submission.getId(), isThreadQuiet(submission)) !== "post") return change;
        const thread = await submission.getSubmissionChannel(true);
        if (!thread || thread.id !== submission.getId() || thread.archived || !thread.isSendable()) return change;
        const sent = await Notifier.send("review-change", thread, {
            // Punctuation touching the end can become part of a signed URL.
            content: linked && change.by ? `<@${change.by}> ${linked}` : changeLine(change),
            allowedMentions: silent,
            flags: [MessageFlags.SuppressEmbeds, MessageFlags.SuppressNotifications],
        });
        const posted = { ...change, messageId: sent.id };
        if (cfg.getConfig(C.REVIEW_CHANGE) === change) {
            cfg.setConfig(C.REVIEW_CHANGE, posted);
            await submission.save();
        }
        return posted;
    } catch {
        // An edit is already durable. Never retry the edit or flood a thread after a Discord failure.
        console.warn(`Could not post the change notice for submission ${submission.getId()}.`);
    }
    return change;
}

/** Enrich the original receipt without another post or bumping the review time. A later file edit keeps its board link. */
export async function refineDraftNotice(submission: Submission, original: ReviewChange, summary: string) {
    if (original.subject !== "Draft" || original.summary === summary) return;
    const cfg = submission.getConfigManager();
    const latest = cfg.getConfig(C.REVIEW_CHANGE);
    const refined = { ...original, summary };
    if (
        latest?.subject === "Draft" &&
        latest.at === original.at &&
        latest.messageId === original.messageId &&
        latest.by === original.by
    ) {
        cfg.setConfig(C.REVIEW_CHANGE, refined);
        await submission.save();
    }
    if (!original.messageId || isThreadQuiet(submission)) return;
    const thread = await submission.getSubmissionChannel(true);
    if (!thread || thread.archived || thread.id !== submission.getId()) return;
    const message = await thread.messages.fetch({ message: original.messageId, force: true, cache: false }).catch(() => null);
    if (
        !message ||
        message.id !== original.messageId ||
        message.author.id !== thread.client.user.id ||
        message.webhookId ||
        message.channelId !== thread.id ||
        message.content !== changeLine(original)
    )
        return;
    await editExactMessage(message, { content: changeLine(refined), allowedMentions: silent });
}

/** Pre-notice submissions already recorded confirmed replacements. Surface them without re-posting on upgrade. */
export function lastReviewChange(submission: Submission): ReviewChange | null {
    const cfg = submission.getConfigManager();
    const saved = cfg.getConfig(C.REVIEW_CHANGE);
    if (saved) return saved;
    let last: ReviewChange | null = null;
    for (const file of cfg.getConfig(C.CANDIDATES) ?? []) {
        if (file.state !== "adopted" || !file.decidedBy || !file.replaced || !file.decidedAt || file.decidedAt <= (last?.at ?? 0))
            continue;
        last = {
            at: file.decidedAt,
            by: file.decidedBy,
            subject: file.kind === "image" ? "Images" : "Files",
            summary:
                file.replaced === file.name
                    ? `uploaded a new copy of ${quote(file.name)}`
                    : `replaced ${quote(file.replaced)} with ${quote(file.name)}`,
        };
    }
    return last;
}
