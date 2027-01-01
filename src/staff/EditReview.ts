import {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, LabelBuilder, ModalBuilder, StringSelectMenuBuilder,
    TextInputBuilder, TextInputStyle, escapeMarkdown, type ModalSubmitFields,
} from "discord.js";
import { isDeepStrictEqual } from "node:util";
import { sectionsDiff } from "../agent/EditJob.js";
import { one } from "../components/CustomIds.js";
import { VERSION_SECTIONS } from "../health/VersionRange.js";
import { packBySize, splitText } from "../review/MessagePacking.js";
import { selectionLimit } from "../submissions/Attachment.js";
import type { Author } from "../submissions/Author.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import { button, card } from "../ui/Design.js";
import { getAuthorKey, getAuthorName } from "../utils/AuthorUtils.js";
import { truncateFileName } from "../utils/StringUtils.js";
import { noPings } from "./Access.js";
import { RequestError, type Task } from "./Actions.js";
import { checkedTitle, type EditPlan, type prepareEdit, type Review } from "./EditPlan.js";
import { chooseFiles, fileChoice, lists, selectedFiles, type FileChoice, type List } from "./EditUploads.js";
import { targetName, type Target } from "./Target.js";

export const amendmentControl = one("staff-amend");
const field = (title: string, lines: string[]) => lines.length ? "**" + title + "**\n" + lines.join("\n") : "";
const quote = (s: string) => "`" + s.replace(/[\r\n\x60]/g, " ") + "`";
const authorLabel = (person: Author) => "id" in person ? "<@" + person.id + ">" : escapeMarkdown(getAuthorName(person)) + " (name only)";

function mediaDiff(list: List, before: FileChoice[], after: FileChoice[]) {
    const removed = before.filter(file => !after.some(current => current.id === file.id));
    const lines = removed.map(file => "− Remove " + quote(file.name));
    for (const [index, file] of after.entries()) {
        const was = before.find(prev => prev.id === file.id);
        const verb = !was ? "+ Add " : was.name !== file.name ? "Rename " + quote(was.name) + " → " :
            was.description !== file.description ? "Edit " : "Keep ";
        const caption = !was || was.description !== file.description
            ? file.description ? " · " + escapeMarkdown(file.description) : was ? " · Clear description" : "" : "";
        lines.push(verb + quote(file.name) + caption + (list === "images" && index === 0 ? " · Cover" : ""));
    }
    return field(list === "images" ? "Images" : "Attachments", lines);
}

/** All changes are shown before Apply. Long edits stay in one paged message. */
export function reviewEdit(target: Target, task: Task, result: Awaited<ReturnType<typeof prepareEdit>>): Review {
    const { plan, current, options } = result;
    const { submission } = target;
    const config = submission.getConfigManager();
    const selected = {
        attachments: selectedFiles(submission, "attachments").map(fileChoice),
        images: selectedFiles(submission, "images").map(fileChoice),
    };
    const parts: string[] = [];
    if (plan.title) parts.push(field("Title", [quote(config.getConfig(C.NAME)) + " → " + quote(plan.title)]));
    if (plan.authors) {
        const was = config.getConfig(C.AUTHORS) ?? [];
        const changes = (a: Author[], b: Author[], label: string) =>
            a.filter(x => !x.dontDisplay && !b.some(y => getAuthorKey(x) === getAuthorKey(y))).map(x => label + authorLabel(x));
        parts.push(field("Credits", [...changes(was, plan.authors, "− Remove "), ...changes(plan.authors, was, "+ Add ")]));
    }
    if (plan.channel) {
        const was = config.getConfig(C.ARCHIVE_CHANNEL_ID);
        parts.push(field("Archive channel", [(was ? "<#" + was + "> → " : "") + "<#" + plan.channel + ">"]));
    }
    if (plan.tags) {
        const show = (tags: typeof plan.tags) => tags.map(t => escapeMarkdown(t.name)).join(", ") || "None";
        parts.push(field("Tags", [show(config.getConfig(C.TAGS) ?? []) + " → " + show(plan.tags)]));
    }
    for (const list of lists) if (plan[list]) parts.push(mediaDiff(list, selected[list], plan[list]));
    if (plan.text && current) {
        const changed = [...new Set([...Object.keys(current.records), ...Object.keys(plan.text.records)])].filter(
            key => !isDeepStrictEqual(current.records[key], plan.text!.records[key]));
        const original = current.records[changed[0]];
        if (task.wording && changed.length === 1 && typeof original === "string" &&
            original.replace(task.wording.before, () => task.wording!.after) === plan.text.records[changed[0]]) {
            parts.push(field("Current", [escapeMarkdown(task.wording.before)]), field("Suggested", [escapeMarkdown(task.wording.after)]));
        } else parts.push(...sectionsDiff(submission, current.records, plan.text.records, plan.text.styles, changed, 2500));
    }
    const blocks = parts.filter(Boolean).flatMap(part => splitText(part, 3160));
    if (!blocks.length) throw new RequestError("I found no changes to apply. The submission is unchanged.");
    const source = task.draftUpdate?.source;
    const header = targetName(target) + (source ? "\n[Source update](<" + target.channel.url + "/" + source.id + ">)" : "");
    const pages = packBySize(blocks.map(block => block.length + 2), 30, 3200)
        .map(indices => [header, ...indices.map(i => blocks[i])].join("\n\n"));
    const changesVersion = !!plan.text && VERSION_SECTIONS.some(key =>
        !isDeepStrictEqual(current?.records[key], plan.text!.records[key]));
    return { plan, options, selected, pages, page: 0, changesVersion,
        title: config.getConfig(C.STATUS) === SubmissionStatus.RETRACTED ? undefined : config.getConfig(C.NAME) };
}

export function editPreview(review: Review, token: string, actor: string, expires: number) {
    const { page, pages } = review;
    const last = page === pages.length - 1;
    const id = (action: string) => "staff-tool|" + action + ":" + token;
    const label = pages.length === 1 ? "Review changes" : "Review changes · " + (page + 1) + " of " + pages.length;
    const extra = last ? "Applies to the submission only. Publishing is separate." : "Review the remaining changes before applying.";
    const embed = card(label, "blue", pages[page] + "\n\n" + extra + "\n<@" + actor + "> can decide until <t:" + Math.floor(expires / 1000) + ":t>.");
    const row = new ActionRowBuilder<ButtonBuilder>();
    if (last) row.addComponents(button(id("confirm"), "Apply changes", ButtonStyle.Success));
    row.addComponents(button(id("amend"), "Amend", ButtonStyle.Primary), button(id("cancel"), "Decline"));
    if (page > 0) row.addComponents(button(id("prev"), "Previous"));
    if (!last) row.addComponents(button(id("next"), "Next", ButtonStyle.Primary));
    return { content: "", embeds: [embed], components: [row], allowedMentions: noPings };
}

const groups = (plan: EditPlan) => [
    ...(plan.text ? [{ value: "text", label: "Draft text" }] : []),
    ...(plan.authors ? [{ value: "authors", label: "Credits" }] : []),
    ...(plan.tags || plan.channel ? [{ value: "destination", label: plan.channel ? "Channel and tags" : "Tags" }] : []),
];

function choices(id: string, label: string, items: { value: string; label: string; description?: string; default: boolean }[], max: number) {
    return new LabelBuilder().setLabel(label).setStringSelectMenuComponent(
        new StringSelectMenuBuilder().setCustomId(id).setRequired(false).setMinValues(0)
            .setMaxValues(Math.min(max, items.length)).setOptions(items)
    );
}

export function amendForm(review: Review, token: string, shared: boolean) {
    const form = new ModalBuilder().setCustomId(amendmentControl.write(token)).setTitle("Amend changes");
    const group = groups(review.plan);
    if (group.length) form.addLabelComponents(choices("keep", "Changes to include", group.map(g => ({...g, default: true})), group.length));
    if (review.title !== undefined) {
        const title = new TextInputBuilder().setCustomId("title").setStyle(TextInputStyle.Short).setMaxLength(100).setRequired(true);
        if (review.plan.title || review.title) title.setValue(review.plan.title ?? review.title);
        form.addLabelComponents(new LabelBuilder().setLabel("Submission title").setTextInputComponent(title));
    }
    for (const list of lists) {
        if (!review.options[list].length) continue;
        const selected = review.plan[list] ?? review.selected[list];
        const options = review.options[list].map((file, index) => ({
            label: truncateFileName(selected.find(f => f.id === file.id)?.name ?? file.name, 100) || "File " + (index + 1),
            description: review.selected[list].some(old => old.id === file.id) ? "Currently on the submission" : "From the source update",
            default: selected.some(item => item.id === file.id), value: String(index),
        }));
        form.addLabelComponents(choices(list, list === "images" ? "Images to keep" : "Attachments to keep", options, selectionLimit(list === "images")));
    }
    form.addLabelComponents(new LabelBuilder().setLabel("Other changes").setDescription(
        shared ? "The updated preview will be visible in this channel." : "You’ll see the revised preview before applying.")
        .setTextInputComponent(new TextInputBuilder().setCustomId("request").setStyle(TextInputStyle.Paragraph)
            .setPlaceholder("For example, credit Alex and keep the original last paragraph.").setMaxLength(1000).setRequired(false)));
    return form;
}

/** Amend a copy. Submitting the form never edits the submission or consumes the previous preview on failure. */
export function amendValues(review: Review, fields: ModalSubmitFields) {
    const plan = structuredClone(review.plan);
    const group = groups(plan);
    if (group.length) {
        const keep = fields.getStringSelectValues("keep");
        if (!keep.includes("text")) delete plan.text;
        if (!keep.includes("authors")) delete plan.authors;
        if (!keep.includes("destination")) { delete plan.channel; delete plan.tags; }
    }
    if (review.title !== undefined) {
        const title = checkedTitle(fields.getTextInputValue("title"));
        if (title === review.title) delete plan.title;
        else plan.title = title;
    }
    for (const list of lists) {
        const options = review.options[list];
        if (!options.length) continue;
        const selected = plan[list] ?? review.selected[list];
        const ids = fields.getStringSelectValues(list).map(value => {
            const option = /^\d{1,2}$/.test(value) ? options[Number(value)] : undefined;
            if (!option) throw new RequestError("Choose an available file.");
            return option.id;
        });
        // Discord returns selected options in menu order. Retain the proposed order for unchanged choices.
        const ordered = [...selected, ...options.filter(file => !selected.some(item => item.id === file.id))];
        const files = chooseFiles(list, ordered, ids);
        const chosen = ordered.filter(file => files.some(item => item.id === file.id));
        if (isDeepStrictEqual(chosen, review.selected[list])) delete plan[list];
        else plan[list] = chosen;
    }
    return { plan, request: fields.getTextInputValue("request").trim() };
}
