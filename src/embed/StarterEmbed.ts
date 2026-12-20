import { ActionRowBuilder, ButtonBuilder, EmbedBuilder, escapeMarkdown } from "discord.js";
import { PublishButton } from "../components/buttons/PublishButton.js";
import { TestWithCreaButton } from "../components/buttons/TestWithCreaButton.js";
import { cachedFinding, type CreaFinding } from "../crea/CreaRecord.js";
import { testingField } from "../crea/TestingField.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { countedEndorsers } from "../submissions/SubmissionRules.js";
import { AuthorType, type Author } from "../submissions/Author.js";
import { submissionContact } from "../submissions/SubmissionContact.js";
import { fileSummary, submissionFilesButton } from "../submissions/sections/SubmissionFiles.js";
import { isFeatureOn } from "../features/Features.js";
import { renderPanelSections, type PanelExtras } from "../submissions/PanelSections.js";
import { PanelIds } from "../submissions/sections/PanelIds.js";
import { panelPart, ReviewDetailsButton, setupButtons } from "../submissions/sections/ReviewDetails.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import { SubmissionStatus as Status } from "../submissions/SubmissionStatus.js";
import { card, clip, count, illustrate, type Tone } from "../ui/Design.js";
import { MAX_EMBED_CHARS_PER_MESSAGE } from "../review/MessagePacking.js";
import { llamaFilename, type Pose } from "../ui/Llama.js";
import { pinnedPose, type LlamaTheme } from "../ui/LlamaChoice.js";
import { getAuthorName, getAuthorsString } from "../utils/AuthorUtils.js";
import "../features/featureModules.js";

type Appearance = { label: string; tone: Tone; pose: LlamaTheme };
export function submissionAppearance(status: Status, hold: boolean, locked: boolean): Appearance {
    if (status === Status.REJECTED) return { label: "Submission rejected", tone: "warning", pose: "rejected" };
    if (status === Status.RETRACTED) return { label: "Post retracted", tone: "muted", pose: "retracted" };
    if (hold) return { label: "On hold", tone: "waiting", pose: "hold" };
    if (locked) return { label: "Republishing locked", tone: "waiting", pose: "locked" };
    if (status === Status.ACCEPTED) return { label: "Published", tone: "ready", pose: "done" };
    if (status === Status.WAITING) return { label: "Ready to publish", tone: "ready", pose: "ready" };
    if (status === Status.NEED_ENDORSEMENT) return { label: "In review", tone: "blue", pose: "review" };
    return { label: "Submission", tone: "sand", pose: "draft" };
}

type Row = ActionRowBuilder<ButtonBuilder>;
function row(items: ButtonBuilder[]): Row {
    return new ActionRowBuilder<ButtonBuilder>().addComponents(...items);
}
function step(label: string, done: boolean, active: boolean, detail?: string) {
    const mark = done ? "✓" : active ? "→" : "○";
    return `${mark}  ${active ? `**${label}**` : label}${detail ? `   ·   ${detail}` : ""}`;
}

function compactCredits(people: Author[]) {
    return people
        .map((person) => (person.type === AuthorType.DiscordInGuild ? `<@${person.id}>` : getAuthorsString([person])))
        .join(", ");
}

/** The pinned panel stays an embed so older messages can be redrawn in place. */
export class StarterEmbed {
    constructor(
        private readonly embed: EmbedBuilder,
        private readonly rows: Row[],
        private readonly pose?: Pose
    ) {}
    getEmbed() {
        return this.embed;
    }
    getRow() {
        return this.rows[0];
    }
    getRows() {
        return this.rows;
    }
    getIconName() {
        return this.pose && llamaFilename(this.pose);
    }
    async payload(art: boolean) {
        const view = await illustrate(EmbedBuilder.from(this.embed), this.pose, art);
        return { ...view, components: this.rows };
    }

    static async create(submission: Submission, sections?: PanelExtras, finding?: CreaFinding): Promise<StarterEmbed> {
        const cfg = submission.getConfigManager();
        const channel = await submission.getSubmissionChannel();
        if (!channel) throw new Error("Submission channel not found");
        const holder = submission.getGuildHolder();
        const authors = cfg.getConfig(C.AUTHORS);
        const archive = cfg.getConfig(C.ARCHIVE_CHANNEL_ID);
        const tags = cfg.getConfig(C.TAGS);
        const images = cfg.getConfig(C.IMAGES);
        const files = cfg.getConfig(C.ATTACHMENTS);
        const status = cfg.getConfig(C.STATUS);
        const held = cfg.getConfig(C.ON_HOLD),
            locked = cfg.getConfig(C.IS_LOCKED);
        const source = cfg.getConfig(C.CONVERSATION);
        const extras = sections ?? (await renderPanelSections(submission));
        const draft = submission.getRevisionsManager().getCurrentRevision();
        const complete = [authors !== null, !!archive, tags !== null, images !== null, files !== null];
        const next = complete.indexOf(false);
        const appearance = submissionAppearance(status, held, locked);
        const closed = status === Status.REJECTED || status === Status.RETRACTED;
        const published = status === Status.ACCEPTED;
        const setup = next !== -1 && !closed && !published;
        const paused = held || locked;
        const prompts = [
            { title: "Who designed this?", pose: "curious" },
            { title: "Where should it go?", pose: "channel" },
            { title: "Which tags fit?", pose: "tags" },
            { title: "Which images should appear?", pose: "images" },
            { title: "Which files go with it?", pose: "attachments" },
        ] as const;
        const required = submission.areEndorsersRequired() ? submission.getRequiredEndorsementsCount() : 0;
        const endorsers = countedEndorsers(
            cfg.getConfig(C.ENDORSERS),
            authors,
            holder.getConfigManager().getConfig(GuildConfigs.SELF_ENDORSEMENT_DISALLOWED)
        );
        const remaining = Math.max(0, required - endorsers.length);
        const reviewing = !closed && !published && !setup && !paused && !!draft;
        const waitingOnAuthor = reviewing && extras.headline?.startsWith("Waiting for the author:");
        const openFeedback = !closed && panelPart(extras, "feedback")?.lines;
        const focus = openFeedback && openFeedback.length
            ? [...openFeedback, "More → Review → Feedback"].join("\n") : "";
        const title =
            closed || paused || published
                ? appearance.label
                : setup
                  ? prompts[next].title
                  : !draft
                    ? "Preparing the draft"
                    : waitingOnAuthor
                      ? "Waiting for the author"
                      : remaining
                        ? `Needs ${count(remaining, "more endorsement")}`
                        : "Ready to publish";
        const embed = card(title, appearance.tone);
        const lines: string[] = [];
        const reason =
            status === Status.REJECTED
                ? cfg.getConfig(C.REJECTION_REASON)
                : status === Status.RETRACTED
                  ? cfg.getConfig(C.RETRACTION_REASON)
                  : held
                    ? cfg.getConfig(C.HOLD_REASON)
                    : locked
                      ? cfg.getConfig(C.LOCK_REASON)
                      : "";
        if (reason) lines.push(escapeMarkdown(clip(reason, 300)), "");
        if (waitingOnAuthor && !focus)
            lines.push(clip(extras.headline!.replace(/^Waiting for the author: /, "").replace(" · since ", " · "), 160), "");

        const active = (index: number) => !paused && setup && next === index;
        const thanks = authors?.filter((author) => author.dontDisplay);
        const credits = authors && compactCredits(authors.filter((author) => !author.dontDisplay));
        const tagNames = tags?.map((tag) => escapeMarkdown(tag.name)).join(", ");
        lines.push(step("Authors", authors !== null, active(0), authors ? clip(credits || "Uncredited", 220) : undefined));
        if (thanks?.length) lines.push(`     With help from ${clip(compactCredits(thanks), 150)}`);
        lines.push(step("Channel", !!archive, active(1), archive ? `<#${archive}>` : undefined));
        lines.push(step("Tags", tags !== null, active(2), tags ? clip(tagNames || "None", 170) : undefined));
        lines.push(step("Images", images !== null, active(3), images ? fileSummary(images, 540, 2) : undefined));
        if (files?.length && (files.length > 1 || files[0].creaSessions?.length)) {
            lines.push(step("Files", true, false), `\u2003${fileSummary(files, 920, 3)}`);
        } else {
            lines.push(step("Files", files !== null, active(4), files ? fileSummary(files, 920, 3) : undefined));
        }
        if (images?.length || files?.length) lines.push("");
        if (required || endorsers.length) {
            const names = endorsers.length
                ? `  ·  ${clip(endorsers.map((person) => escapeMarkdown(getAuthorName(person))).join(", "), 160)}`
                : "";
            const value = required ? `${endorsers.length}/${required}` : String(endorsers.length);
            lines.push(step("Endorsements", remaining === 0, reviewing && remaining > 0 && !waitingOnAuthor, value + names));
        }
        const publishNow = reviewing && !remaining && !waitingOnAuthor;
        const post = cfg.getConfig(C.POST);
        const owner = submissionContact(submission, channel.ownerId);
        if (published) lines.push(step("Published", true, false, post?.threadURL ? `[Open post](${post.threadURL})` : undefined));
        else if (status === Status.RETRACTED) lines.push(step("Republish after fixing the issue", false, !paused));
        else if (!closed) lines.push(step("Publish", false, publishNow, publishNow && owner ? `<@${owner}>` : undefined));

        const links = [];
        if (draft) {
            const current = await submission
                .getRevisionsManager()
                .getRevisionById(draft.id)
                .catch(() => null);
            const first = current?.messageIds[0];
            if (first) links.push(`[Current draft](https://discord.com/channels/${channel.guildId}/${channel.id}/${first})`);
        }
        if (source)
            links.push(
                `[Original conversation](https://discord.com/channels/${channel.guildId}/${source.channelId}/${source.messages[0]}) · <@${source.requestedBy}>`
            );
        const previews =
            files === null && isFeatureOn(holder, "fileCandidates") ? Object.values(cfg.getConfig(C.STARTER_ZIPS)) : [];
        if (previews.length)
            links.push(`[Original uploads](https://discord.com/channels/${channel.guildId}/${channel.id}/${channel.id})`);
        if (links.length) lines.push("", links.join("  ·  "));
        // Keep the checklist and links ahead of the extra file previews when the description is full.
        for (const file of previews.slice(0, 2)) {
            const preview = `${escapeMarkdown(clip(file.name, 48))}  ·  ${clip(file.summary, 190)}`;
            if (lines.join("\n").length + preview.length < 3800) lines.push(preview);
        }
        const pendingPart = panelPart(extras, "pending");
        const pending = pendingPart?.buttons?.[0];
        const showSuggestion = !!(setup && pending && !files?.length && !images?.length);
        if (showSuggestion && pendingPart?.lines?.length) lines.push("", clip(pendingPart.lines[0], 140));
        embed.setDescription(clip(lines.join("\n"), 4096));

        const testing = TestWithCreaButton.shown(holder);
        const record = testing && cfg.getConfig(C.CREA_RECORD);
        const activity = (
            closed ? [] : [showSuggestion ? "" : "pending", cfg.getConfig(C.ASSIGNED_EDITOR) ? "assignment" : "", "archive-alt"]
        )
            .flatMap((id) => panelPart(extras, id)?.lines?.slice(0, 1) ?? [])
            .map((value) => clip(value, 140));
        const feedback = focus && { name: "Open feedback", value: clip(focus, 1024) };
        let room = MAX_EMBED_CHARS_PER_MESSAGE - embed.length - (feedback ? feedback.name.length + feedback.value.length : 0);
        if (activity.length) {
            const value = clip(activity.join("\n"), Math.min(780, room - "Review".length));
            embed.addFields({ name: "Review", value });
            room -= value.length + "Review".length;
        }
        if (record) {
            const field = testingField(record, finding ?? cachedFinding(submission, record), draft?.id, room, files);
            if (field) embed.addFields(field);
        }
        if (feedback) embed.addFields(feedback);

        // One compact public row. Detailed controls are rebuilt for the person who asks for More.
        const actions: ButtonBuilder[] = [];
        const primary = setup ? setupButtons(submission).at(-1) : undefined;
        if (status === Status.REJECTED) {
            const view = panelPart(extras, "panel-actions")?.buttons?.find(
                (b) => "custom_id" in b.data && b.data.custom_id === PanelIds.viewButton.write()
            );
            if (view) actions.push(view);
        } else if (primary) actions.push(primary);
        else if (pending) actions.push(pending);
        else if (publishNow && submission.isPublishable()) actions.push(new PublishButton().getBuilder(false));
        if (primary && showSuggestion && pending) actions.push(pending);
        if (files?.length || images?.length) actions.push(submissionFilesButton());
        if (status !== Status.REJECTED) actions.push(new ReviewDetailsButton().getBuilder());
        // Pick once for this step. Reading the panel and reusing its uploaded
        // thumbnail must agree even across restarts and background updates.
        const theme = setup && !paused ? prompts[next].pose
            : reviewing && (focus || waitingOnAuthor) ? "feedback" : appearance.pose;
        return new StarterEmbed(
            embed,
            actions.length ? [row(actions)] : [],
            pinnedPose(theme, submission.getId(), theme === "review" ? endorsers.length : 0)
        );
    }
}
