import { createHash, randomUUID } from "node:crypto";
import {
    LabelBuilder, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle,
    type AutocompleteInteraction, type ButtonInteraction, type Interaction, type ModalSubmitInteraction,
} from "discord.js";
import type { ArchiveEntryData } from "../archive/ArchiveEntry.js";
import { bare, codec, one } from "../components/CustomIds.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Button } from "../interface/Button.js";
import type { Modal } from "../interface/Modal.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { withSubmission } from "../interaction/SubmissionGuard.js";
import type { ToolInteraction } from "../interaction/ToolInput.js";
import { isAdmin, isAuthor, isEditor } from "../permissions/Permissions.js";
import { markBoardDirty } from "../review/BoardMessage.js";
import { RevisionType, type Revision } from "../submissions/Revision.js";
import { DraftChanged } from "../submissions/RevisionManager.js";
import { saveDraft } from "../submissions/RevisionPosting.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { SubmissionStatus } from "../submissions/SubmissionStatus.js";
import { button, clip } from "../ui/Design.js";
import { editableText } from "../ui/DiscordLimits.js";
import { choiceValue } from "../ui/ModalChoices.js";
import { markdownMatchSchema, submissionRecordToMarkdown } from "../utils/MarkdownUtils.js";
import { tagReferencesInSubmissionRecords } from "../utils/ReferenceUtils.js";
import { HEALTH, healthQueue } from "./ArchiveHealth.js";
import { invalidVersion, readVersionFields, versionFields } from "./VersionForm.js";
import { entryVersionRange, VERSION_SECTIONS, versionLabel, type VersionRange } from "./VersionRange.js";

const unavailable = "Version editing is off for this archive.";
const denied = "Only editors and admins can change a published version filter.";
const stale = "This post or its filter changed. Open /review version again before saving.";
const editor = (holder: GuildHolder, interaction: Interaction) => isEditor(interaction, holder) || isAdmin(interaction);

async function editableDraft(holder: GuildHolder, interaction: ToolInteraction | ModalSubmitInteraction) {
    if (!isFeatureOn(holder, "archiveHealth")) {
        await answerEphemeral(interaction, unavailable);
        return;
    }
    const submission = await withSubmission(holder, interaction, (actor, target) => editor(holder, actor) || isAuthor(actor, target), {
        notFound: "Use this in a submission thread, or choose a published post with /review version post.",
        denied: "Only the authors and editors can change the draft’s Minecraft version.",
    });
    if (!submission) return;
    if (submission.getConfigManager().getConfig(SubmissionConfigs.STATUS) === SubmissionStatus.REJECTED) {
        await answerEphemeral(interaction, "Rejected submissions cannot be edited.");
        return;
    }
    const draft = await submission.getRevisionsManager().getDraft();
    if (draft) return { submission, draft };
    await answerEphemeral(interaction, "Wait for the first draft before editing its Minecraft version.");
}

function fields(holder: GuildHolder, draft: Revision) {
    const existing = VERSION_SECTIONS.filter(key => Object.hasOwn(draft.records, key));
    if (existing.length) return existing;
    const properties = holder.getSchema().properties ?? {};
    return [VERSION_SECTIONS.find(key => Object.hasOwn(properties, key)) ?? "versions"];
}

export class DraftVersionButton implements Button<void> {
    readonly customId = bare("version-draft");
    getID() { return this.customId.id; }
    getBuilder() { return button(this.customId.write(), "Minecraft version"); }
    async execute(holder: GuildHolder, interaction: ToolInteraction) {
        const info = await editableDraft(holder, interaction);
        if (info) await interaction.showModal(new DraftVersionModal().getBuilder(holder, info.draft));
    }
}

/** Change just the version sections, keeping unrelated records, ordering, styles and references. */
export function editVersionRecords(holder: GuildHolder, draft: Revision, read: (key: string) => string) {
    const records = { ...draft.records };
    const styles = { ...draft.styles };
    const schema = holder.getSchema();
    for (const key of fields(holder, draft)) {
        const text = read(key).trim();
        const current = submissionRecordToMarkdown(draft.records[key] ?? "", draft.styles[key]);
        if (text === current) continue;
        if (!text) {
            if (schema.required?.includes(key)) throw new Error("This field is required.");
            delete records[key];
            delete styles[key];
            continue;
        }
        const property = schema.properties?.[key];
        const list = Array.isArray(draft.records[key]) || (typeof property === "object" && property.type === "array");
        if (/^\s*#{1,6}\s+/m.test(text)) throw new Error("Use Edit text to change section headings.");
        if (list) {
            const value = /^\s*(?:[-*+]|\d+\.)\s+/.test(text) ? text : "- " + text;
            const parsed = markdownMatchSchema(`## ${key}\n${value}`, { properties: { [key]: { type: "array" } } }, {});
            if (!Array.isArray(parsed.records[key]) || Object.keys(parsed.records).length !== 1) throw new Error("Invalid list.");
            records[key] = parsed.records[key];
        } else records[key] = text;
    }
    return { records, styles };
}

export class DraftVersionModal implements Modal<string> {
    readonly customId = one("version-draft-save");
    getID() { return this.customId.id; }
    getBuilder(holder: GuildHolder, draft: Revision) {
        const modal = new ModalBuilder().setCustomId(this.customId.write(draft.id)).setTitle("Edit Minecraft version");
        for (const key of fields(holder, draft)) {
            const text = submissionRecordToMarkdown(draft.records[key] ?? "", draft.styles[key]);
            const field = new TextInputBuilder().setCustomId(key).setStyle(TextInputStyle.Paragraph)
                .setRequired(holder.getSchema().required?.includes(key) ?? false).setMaxLength(4000).setPlaceholder("1.21+ or Tested in 26.4.1");
            if (text) field.setValue(editableText(text, "The current version text"));
            modal.addLabelComponents(new LabelBuilder().setLabel(key === "compatibility" ? "Minecraft compatibility" : "Minecraft versions")
                .setDescription("This edits the draft. Keep any conditions or exceptions that apply.").setTextInputComponent(field));
        }
        return modal;
    }
    async execute(holder: GuildHolder, interaction: ModalSubmitInteraction, id: string) {
        const info = await editableDraft(holder, interaction);
        if (!info) return;
        const { draft, submission } = info;
        if (draft.id !== id) return answerEphemeral(interaction, new DraftChanged().message);
        let next;
        try {
            next = editVersionRecords(holder, draft, key => interaction.fields.getTextInputValue(key));
        } catch {
            return answerEphemeral(interaction, "Keep the existing field format and omit headings. Use Edit text for more complex formatting.");
        }
        if (JSON.stringify(next.records) === JSON.stringify(draft.records)) return answerEphemeral(interaction, "The draft is unchanged.");
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        try {
            const references = await tagReferencesInSubmissionRecords(next.records, draft.references, holder, submission.getId());
            await saveDraft(submission, { ...next, type: RevisionType.Manual, parentRevision: id, timestamp: Date.now(), references },
                { by: interaction.user.id, source: "manual", summary: "updated Minecraft compatibility" });
        } catch (error) {
            if (!(error instanceof DraftChanged)) console.error("Could not edit draft version:", error);
            await interaction.editReply(error instanceof DraftChanged ? error.message : "I couldn’t save the Minecraft version. Check the draft and try again.");
            return;
        }
        await interaction.editReply("Updated the Minecraft version in the draft. The published post changes on the next publish.");
        await submission.statusUpdated();
    }
}

type FilterTarget = { id: string; stamp: string };
export function versionTarget(post: ArchiveEntryData): FilterTarget {
    const body = [post.id, post.code, post.updatedAt, post.post?.threadId, post.versionRange, ...VERSION_SECTIONS.map(key => post.records[key])];
    return { id: post.id, stamp: createHash("sha256").update(JSON.stringify(body)).digest("hex").slice(0, 24) };
}

/** Share lock ordering with tidy. A stale preview must never replace a newer manual correction. */
export async function setPublishedVersion(holder: GuildHolder, target: FilterTarget, filter: VersionRange | "auto") {
    return healthQueue(holder).run(async () => {
        const repo = holder.getRepositoryManager();
        const outcome = await repo.withRepoLock(async () => {
            const found = await repo.findEntryBySubmissionId(target.id);
            const post = found?.entry.getData();
            if (!isFeatureOn(holder, "archiveHealth") || !found || !post?.post?.threadId || post.id !== target.id ||
                versionTarget(post).stamp !== target.stamp) return null;
            const next = filter === "auto" ? entryVersionRange(post.records) ?? undefined : filter;
            if (JSON.stringify(next) !== JSON.stringify(post.versionRange)) {
                if (next) post.versionRange = next;
                else delete post.versionRange;
                await found.entry.savePrivate();
                await repo.commitAndPush(`${post.code}: update Minecraft version filter`, found.entry.getDataPath());
            }
            return `**${post.code}** · ${versionLabel(next)}. The published post text is unchanged.`;
        });
        if (!outcome) return stale;
        const state = holder.getBotState();
        const snapshot = state.getConfig(HEALTH);
        if (snapshot) {
            const pending = snapshot.pending.filter(row => row.kind !== "version" || row.entryId !== target.id);
            if (pending.length !== snapshot.pending.length) {
                state.setConfig(HEALTH, { ...snapshot, scan: randomUUID(), pending });
                await state.saveConfig();
                markBoardDirty(holder);
            }
        }
        return outcome;
    });
}

export class VersionFilterModal implements Modal<FilterTarget> {
    readonly customId = codec<FilterTarget>("version-filter-save", value => [value.id, value.stamp], args =>
        args.length === 2 && /^\d{15,20}$/.test(args[0]) && /^[0-9a-f]{24}$/.test(args[1]) ? { id: args[0], stamp: args[1] } : null);
    getID() { return this.customId.id; }
    getBuilder(post: ArchiveEntryData) {
        return new ModalBuilder().setCustomId(this.customId.write(versionTarget(post)))
            .setTitle(clip(`Version filter · ${post.code}`, 45)).addLabelComponents(...versionFields(post.versionRange, true));
    }
    async execute(holder: GuildHolder, interaction: ModalSubmitInteraction, target: FilterTarget) {
        if (!isFeatureOn(holder, "archiveHealth") || !editor(holder, interaction)) return answerEphemeral(interaction, denied);
        const mode = choiceValue(interaction.fields, "mode");
        const filter = mode === "auto" ? "auto" : readVersionFields(interaction.fields);
        if (!filter) return answerEphemeral(interaction, invalidVersion);
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        await interaction.editReply({ content: await setPublishedVersion(holder, target, filter), allowedMentions: { parse: [] } });
    }
}

export class VersionFilterButton implements Button<void> {
    readonly customId = bare("version-filter");
    getID() { return this.customId.id; }
    getBuilder() { return button(this.customId.write(), "Version filter"); }
    async execute(holder: GuildHolder, interaction: ButtonInteraction) {
        if (!isFeatureOn(holder, "archiveHealth") || !editor(holder, interaction)) return answerEphemeral(interaction, denied);
        const current = await holder.getRepositoryManager().findEntryBySubmissionId(interaction.channelId);
        const post = current?.entry.getData();
        if (!post?.post?.threadId) return answerEphemeral(interaction, "This submission has no published post.");
        await interaction.showModal(new VersionFilterModal().getBuilder(post));
    }
}

export async function openVersion(holder: GuildHolder, interaction: ToolInteraction, code?: string) {
    const repo = holder.getRepositoryManager();
    if (!code && interaction.channel?.isThread() && interaction.channel.parentId === holder.getSubmissionsChannelId()) {
        return new DraftVersionButton().execute(holder, interaction);
    }
    if (!editor(holder, interaction)) return answerEphemeral(interaction, "Use this inside your submission to change the draft. " + denied);
    if (!code && (!interaction.channel?.isThread() || !repo.getIndexManager().getArchiveChannelIds().includes(interaction.channel.parentId ?? ""))) {
        return answerEphemeral(interaction, "Choose a published post with /review version post, or open a draft or archive thread.");
    }
    const id = !code && await repo.getIndexManager().getSubmissionIDByPostID(interaction.channelId);
    const found = code && /^[a-z]+[0-9]+$/i.test(code) ? await repo.getEntryByPostCode(code.toUpperCase())
        : id ? await repo.findEntryBySubmissionId(id) : null;
    const post = found?.entry.getData();
    if (!post?.post?.threadId || (!code && post.post.threadId !== interaction.channelId)) {
        return answerEphemeral(interaction, "Open a submission or archive thread, or choose a published post by code.");
    }
    await interaction.showModal(new VersionFilterModal().getBuilder(post));
}

export async function versionAutocomplete(holder: GuildHolder, interaction: AutocompleteInteraction) {
    if (!isFeatureOn(holder, "archiveHealth") || !editor(holder, interaction)) return interaction.respond([]);
    const query = interaction.options.getFocused().trim().toLowerCase();
    const index = await holder.getDictionaryManager().getArchiveIndex();
    const matches = [...index.idToData.values()].filter(entry => entry.code.toLowerCase().includes(query) || entry.name.toLowerCase().includes(query));
    matches.sort((a, b) => Number(b.code.toLowerCase().startsWith(query)) - Number(a.code.toLowerCase().startsWith(query)));
    await interaction.respond(matches.slice(0, 25).map(entry => ({ value: entry.code, name: clip(`${entry.code} · ${entry.name}`, 100) })));
}
