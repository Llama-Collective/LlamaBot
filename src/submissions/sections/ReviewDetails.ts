import { ButtonBuilder, MessageFlags, type ButtonInteraction } from "discord.js";
import { bare } from "../../components/CustomIds.js";
import { SetArchiveChannelButton } from "../../components/buttons/SetArchiveChannelButton.js";
import { SetAttachmentsButton } from "../../components/buttons/SetAttachmentsButton.js";
import { SetAuthorsButton } from "../../components/buttons/SetAuthorsButton.js";
import { SetImagesButton } from "../../components/buttons/SetImagesButton.js";
import { SetTagsButton } from "../../components/buttons/SetTagsButton.js";
import { RenameButton } from "../../components/buttons/RenameButton.js";
import { PublishButton } from "../../components/buttons/PublishButton.js";
import { TestWithCreaButton } from "../../components/buttons/TestWithCreaButton.js";
import type { GuildHolder } from "../../GuildHolder.js";
import type { Button } from "../../interface/Button.js";
import { withSubmission } from "../../interaction/SubmissionGuard.js";
import {
    canEditSubmission,
    canPublishSubmission,
    isAdmin,
    isAuthor,
    isEditor,
    isModerator,
} from "../../permissions/Permissions.js";
import { button, buttons, canIllustrate, page, type Page, type Section } from "../../ui/Design.js";
import { renderPanelSections, type PanelExtras } from "../PanelSections.js";
import type { Submission } from "../Submission.js";
import { SubmissionConfigs as C } from "../SubmissionConfigs.js";
import { SubmissionStatus as Status } from "../SubmissionStatus.js";
import { PanelIds } from "./PanelIds.js";
import { refreshViewedPanel } from "../SubmissionPanel.js";

const more = bare("p-more");
export function panelPart(extras: PanelExtras, id: string) {
    return extras.parts.find((section) => section.id === id)?.part;
}

/** Also works in archives without the optional panel features. The first image and file choices share a flow. */
export function setupButtons(submission: Submission) {
    const cfg = submission.getConfigManager();
    const authors = cfg.getConfig(C.AUTHORS),
        archive = cfg.getConfig(C.ARCHIVE_CHANNEL_ID);
    const tags = cfg.getConfig(C.TAGS),
        images = cfg.getConfig(C.IMAGES),
        files = cfg.getConfig(C.ATTACHMENTS);
    const steps = [new SetAuthorsButton().getBuilder(authors !== null).setLabel(authors ? "Authors" : "Choose authors")];
    if (authors === null) return steps;
    steps.push(new SetArchiveChannelButton().getBuilder(!!archive).setLabel(archive ? "Channel" : "Choose channel"));
    if (!archive) return steps;
    steps.push(new SetTagsButton().getBuilder(tags !== null).setLabel(tags ? "Tags" : "Choose tags"));
    if (tags !== null) {
        if (files && images) steps.push(new SetImagesButton().getBuilder().setLabel("Change images"));
        steps.push(
            new SetAttachmentsButton()
                .getBuilder(!!files && !!images)
                .setLabel(files && images ? "Change attachments" : images === null ? "Choose images" : "Choose files")
        );
    }
    return steps;
}

type Access = { edit: boolean; publish: boolean; staff: boolean; author: boolean };

/** This private view reuses the original controls. Each click still checks the current role and state. */
export function reviewDetails(submission: Submission, extras: PanelExtras, access: Access): Page {
    const cfg = submission.getConfigManager();
    const status = cfg.getConfig(C.STATUS);
    const rejected = status === Status.REJECTED;
    const draft = submission.getRevisionsManager().getCurrentRevision();
    const part = (id: string) => panelPart(extras, id)?.buttons ?? [];
    const core = part("panel-actions");
    const tools = (id: string) => core.filter((b) => "custom_id" in b.data && b.data.custom_id === id);
    const sections: Section[] = [];
    function group(label: string, actions: ButtonBuilder[], text = "") {
        if (!actions.length && !text) return;
        sections.push({ label, text, divide: true, controls: actions.length ? buttons(...actions.slice(0, 3)) : undefined });
        for (let i = 3; i < actions.length; i += 3) {
            sections.push({ text: "\u200b", controls: buttons(...actions.slice(i, i + 3)), divide: false });
        }
    }
    const read = [...tools(PanelIds.viewButton.write()), ...tools(PanelIds.sinceButton.write())];
    if (draft && !rejected && TestWithCreaButton.shown(submission.getGuildHolder()))
        read.push(new TestWithCreaButton().getBuilder());
    group("Draft", read);
    if (!rejected && access.edit) {
        const steps = setupButtons(submission);
        const edit = core.length ? tools(PanelIds.editButton.write()) : steps.slice(0, 3);
        if (status !== Status.RETRACTED) edit.push(new RenameButton().getBuilder());
        if (access.publish && submission.isPublishable())
            edit.push(new PublishButton().getBuilder(status === Status.ACCEPTED || status === Status.RETRACTED));
        group("Edit", edit);
        group("Files", [...steps.slice(3), ...part("candidates")]);
    } else group("Files", [...part("candidates")]);
    const review = [
        ...(access.staff ? part("assignment") : []),
        ...part("feedback"),
        ...part("prereview"),
        ...(access.author ? part("archive-alt") : []),
        ...(!rejected ? part("pending") : []),
    ];
    const details = ["assignment", "reviewers"].flatMap((id) => panelPart(extras, id)?.lines ?? []);
    group("Review", review, details.join("\n"));
    return {
        title: "Post tools",
        sections,
        description: !sections.length ? "There are no other actions available to you yet." : undefined,
    };
}

export class ReviewDetailsButton implements Button<void> {
    readonly customId = more;
    getID() {
        return more.id;
    }
    getBuilder() {
        return button(more.write(), "More");
    }
    async execute(holder: GuildHolder, interaction: ButtonInteraction) {
        const submission = await withSubmission(holder, interaction, null);
        if (!submission) return;
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const extras = await renderPanelSections(submission);
        const edit = canEditSubmission(interaction, submission);
        const view = reviewDetails(submission, extras, {
            edit,
            author: isAuthor(interaction, submission),
            publish: canPublishSubmission(interaction, submission),
            staff: isAdmin(interaction) || isModerator(interaction) || isEditor(interaction, holder),
        });
        await interaction.editReply(await page(view, canIllustrate(interaction.appPermissions)));
        if (edit)
            await refreshViewedPanel(submission, interaction.message, extras).catch(() =>
                console.warn("The checklist could not be refreshed while opening More.")
            );
    }
}
