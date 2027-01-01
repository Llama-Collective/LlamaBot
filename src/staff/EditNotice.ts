import { MAX_CONTENT } from "../review/MessagePacking.js";
import { CHANGE_LINE_LIMIT, mediaDelta, quoteReviewName, tagSummary, titleChange } from "../review/ReviewChange.js";
import type { Author } from "../submissions/Author.js";
import type { Image } from "../submissions/Image.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import type { ReviewedMedia } from "../submissions/SubmissionMedia.js";
import type { ReviewChange } from "../submissions/SubmissionState.js";
import { count } from "../ui/Design.js";
import { getAuthorKey, getAuthorName } from "../utils/AuthorUtils.js";
import { RequestError } from "./Actions.js";
import type { EditPlan } from "./EditPlan.js";

type Subject = ReviewChange["subject"];
type Settings = Pick<EditPlan, "title" | "authors" | "channel" | "tags"> & ReviewedMedia & { draft?: string };
type Line = { subject: Subject; text: string; short: string };
const list = new Intl.ListFormat("en");
const quote = (name: string) => quoteReviewName(name);
const names = (files: {name: string}[]) => list.format(files.map(file => quote(file.name)));

function fileChanges(before: Image[], after: Image[], images: boolean): Line[] {
    const { removed, added, renamed, described, alt, reordered } = mediaDelta(before, after);
    const subject = images ? "Images" : "Files";
    const noun = images ? "image" : "file";
    const lines: Line[] = [];
    const add = (text: string, short: string) => lines.push({ subject, text, short });
    const replace = (cover: boolean) => {
        const old = removed.shift()!, file = added.shift()!;
        const target = cover ? "the cover " : "";
        if (old.name === file.name)
            add(`uploaded a new copy of ${target}${quote(file.name)}`, cover ? "replaced the cover" : "uploaded a new copy");
        else add(`replaced ${target}${quote(old.name)} with ${quote(file.name)}`, cover ? "replaced the cover" : `replaced 1 ${noun}`);
    };

    // A promoted image can already be in the gallery, and the previous cover can still be selected.
    const coverChanged = images && before[0]?.id !== after[0]?.id;
    if (coverChanged && after.length) {
        if (before.length && removed[0] === before[0] && added[0] === after[0]) replace(true);
        else if (added[0] === after[0]) add("added " + quote(added.shift()!.name) + " as the cover", "added a new cover");
        else add("set " + quote(after[0].name) + " as the cover", "changed the cover");
    }
    if (removed.length === 1 && added.length === 1) replace(false);
    if (added.length) add("added " + names(added), "added " + count(added.length, noun));
    if (removed.length) add("removed " + names(removed), "removed " + count(removed.length, noun));
    for (const { old, file } of renamed)
        add(`renamed ${quote(old.name)} to ${quote(file.name)}`, `renamed 1 ${noun}`);
    if (described.length) add("updated " + (described.length === 1 ? "the description of " : "descriptions of ") + names(described),
        "edited " + count(described.length, noun + " description"));
    if (alt.length) add("updated alt text for " + names(alt), "edited alt text");
    if (reordered && (!coverChanged || after.length > 2))
        add(`reordered the ${noun}s to ` + names(after), `reordered the ${noun}s`);
    return lines;
}

/** Narrow long names before falling back to counts. Keep extensions, quotes and links intact. */
function fit(lines: Line[], format: (values: string[]) => string, limit: number) {
    let text = lines.map(line => line.text);
    for (const width of [64, 40, 24]) {
        if (format(text).length <= limit) return format(text);
        text = lines.map(line => line.text.replace(/`([^`]+)`/g, (_, name: string) => quoteReviewName(name, width)));
    }
    const order = lines.map((line, i) => ({ i, saving: text[i].length - line.short.length }))
        .filter(item => item.saving > 0).sort((a, b) => b.saving - a.saving);
    for (const {i} of order) {
        if (format(text).length <= limit) break;
        text[i] = lines[i].short;
    }
    if (format(text).length <= limit) return format(text);
    while (text.length) {
        text.pop();
        const result = format([...text, count(lines.length - text.length, "other change")]);
        if (result.length <= limit) return result;
    }
    return "updated the submission";
}

/** Use the final selections, after amendments and file processing but before installing them.
 * Only the short summary is saved. The source stays in the submission thread. */
export function editNotice(submission: Submission, by: string, next: Settings, source?: string) {
    const cfg = submission.getConfigManager();
    const changes: Line[] = [];
    const add = (subject: Subject, text: string, short: string) => changes.push({ subject, text, short });
    if (next.draft) add("Draft", next.draft, "edited the draft");
    if (next.title) add("Title", titleChange(cfg.getConfig(C.NAME), next.title), "renamed the submission");
    if (next.authors) {
        const previous = cfg.getConfig(C.AUTHORS) ?? [];
        const difference = (a: Author[], b: Author[]) => a.filter(person => !person.dontDisplay &&
            !b.some(other => getAuthorKey(person) === getAuthorKey(other))).map(person => quote(getAuthorName(person)));
        const added = difference(next.authors, previous), removed = difference(previous, next.authors);
        if (added.length) add("Credits", "credited " + list.format(added), "added " + count(added.length, "credit"));
        if (removed.length) add("Credits", "removed credit for " + list.format(removed), "removed " + count(removed.length, "credit"));
        if (!added.length && !removed.length) add("Credits", "updated the author credits", "edited credits");
    }
    if (next.channel) {
        const previous = cfg.getConfig(C.ARCHIVE_CHANNEL_ID);
        add("Channel", (previous ? `changed the archive channel from <#${previous}> to ` : "set the archive channel to ") +
            `<#${next.channel}>`, `chose <#${next.channel}>`);
    }
    if (next.tags) {
        const tags = tagSummary((cfg.getConfig(C.TAGS) ?? []).map(tag => tag.name), next.tags.map(tag => tag.name));
        if (tags) add("Tags", tags, "changed tags");
        else if (!next.channel) add("Tags", "reordered the tags", "reordered tags");
    }
    if (next.attachments) changes.push(...fileChanges(cfg.getConfig(C.ATTACHMENTS) ?? [], next.attachments, false));
    if (next.images) changes.push(...fileChanges(cfg.getConfig(C.IMAGES) ?? [], next.images, true));
    if (!changes.length) throw new RequestError("There are no changes to apply.");

    const prefix = `<@${by}> `;
    const summary = fit(changes, values => list.format(values), CHANGE_LINE_LIMIT - prefix.length - 1);
    const link = source && /^\d{17,20}$/.test(source)
        ? ` · [Source message](<https://discord.com/channels/${submission.getGuildHolder().getGuildId()}/${submission.getId()}/${source}>)` : "";
    const thread = fit(changes, values => values.length === 1 ? values[0] + "." + link :
        "updated the submission" + link + "\n" + values.map(value => "- " + value[0].toUpperCase() + value.slice(1)).join("\n"),
        MAX_CONTENT - prefix.length);
    return { subject: changes[0].subject, summary, thread };
}
