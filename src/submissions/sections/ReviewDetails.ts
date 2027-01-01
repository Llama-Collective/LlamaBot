import { ButtonBuilder, MessageFlags, type ButtonInteraction } from "discord.js";
import { dismissOldBotRequests } from "../../agent/FeedbackAccess.js";
import { editorCatchUp } from "../../review/EditorCatchUp.js";
import { markBoardDirty } from "../../review/BoardMessage.js";
import { bare } from "../../components/CustomIds.js";
import { PanelTextButton } from "../../components/buttons/PanelEditButton.js";
import { isFeatureOn } from "../../features/Features.js";
import { DraftVersionButton, VersionFilterButton } from "../../health/VersionEditor.js";
import { SetArchiveChannelButton } from "../../components/buttons/SetArchiveChannelButton.js";
import { SetAttachmentsButton } from "../../components/buttons/SetAttachmentsButton.js";
import { SetAuthorsButton } from "../../components/buttons/SetAuthorsButton.js";
import { SetImagesButton } from "../../components/buttons/SetImagesButton.js";
import { SetTagsButton } from "../../components/buttons/SetTagsButton.js";
import { RenameButton } from "../../components/buttons/RenameButton.js";
import { PublishButton } from "../../components/buttons/PublishButton.js";
import { TestWithCreaButton } from "../../components/buttons/TestWithCreaButton.js";
import { cachedTestingCredits, creditLine, refreshTestingCredits, type TestingCredits } from "../../crea/TestingCredits.js";
import { refreshCreaRecord } from "../../crea/CreaRecord.js";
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

type Access = { edit: boolean; publish: boolean; staff: boolean; author: boolean; editor?: boolean };

/** This private view reuses the original controls. Each click still checks the current role and state. */
export function reviewDetails(submission: Submission, extras: PanelExtras, access: Access, balance?: TestingCredits | null): Page {
    const cfg = submission.getConfigManager();
    const status = cfg.getConfig(C.STATUS);
    const rejected = status === Status.REJECTED;
    const draft = submission.getRevisionsManager().getCurrentRevision();
    const part = (id: string) => panelPart(extras, id)?.buttons ?? [];
    const core = part("panel-actions");
    const tools = (id: string) => core.filter((b) => "custom_id" in b.data && b.data.custom_id === id);
    const sections: Section[] = [];
    function group(label: string, actions: ButtonBuilder[], text = "", action?: ButtonBuilder) {
        if (!actions.length && !action && !text) return;
        sections.push({
            label,
            text,
            action,
            divide: sections.length > 0,
            controls: actions.length ? buttons(...actions) : undefined,
        });
    }

    const editable = !rejected && access.edit;
    const steps = editable ? setupButtons(submission) : [];
    const writing = tools(PanelIds.viewButton.write());
    if (editable && draft && core.length) writing.push(new PanelTextButton().getBuilder());
    const versionTools = isFeatureOn(submission.getGuildHolder(), "archiveHealth");
    if (editable && draft && versionTools && (access.author || access.editor)) writing.push(new DraftVersionButton().getBuilder());
    group("Draft", writing);

    const details = steps.slice(0, 3);
    if (editable && status !== Status.RETRACTED) details.unshift(new RenameButton().getBuilder());
    group("Post details", details);

    const files = steps.slice(3);
    if (files.length === 2) {
        files[0].setLabel("Images");
        files[1].setLabel("Attachments");
    }
    if (access.author && !rejected) files.push(...part("archive-alt"));
    group("Files", files, "", part("candidates")[0]);

    const review = [...tools(PanelIds.sinceButton.write()), ...part("feedback")];
    const reviewers = ["assignment", "reviewers"].flatMap((id) => panelPart(extras, id)?.lines ?? []);
    group("Review", review, reviewers.join("\n"), access.staff ? part("assignment")[0] : undefined);
    group("Suggestions", [...part("prereview"), ...(!rejected ? part("pending") : [])]);
    if (draft && editable && TestWithCreaButton.shown(submission.getGuildHolder())) {
        const line = creditLine(balance);
        group("Optional testing", [], line ? "-# " + line : "", new TestWithCreaButton().getBuilder());
    }
    const filters = versionTools && access.editor && status === Status.ACCEPTED ? [new VersionFilterButton().getBuilder()] : [];
    group("Publication", filters, "", editable && access.publish && submission.isPublishable()
        ? new PublishButton().getBuilder(status === Status.ACCEPTED || status === Status.RETRACTED) : undefined);
    return {
        title: "Post tools",
        icon: "tools",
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
        const edit = canEditSubmission(interaction, submission);
        const refresh = edit ? refreshTestingCredits(submission) : null;
        if (edit && submission.getConfigManager().getConfig(C.CREA_RECORD)) void refreshCreaRecord(holder, submission.getId());
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        if (edit && await dismissOldBotRequests(submission).catch(() => false)) markBoardDirty(holder, Date.now(), "review");
        const extras = await renderPanelSections(submission);
        const access = {
            edit,
            author: isAuthor(interaction, submission),
            editor: isAdmin(interaction) || isEditor(interaction, holder),
            publish: canPublishSubmission(interaction, submission),
            staff: isAdmin(interaction) || isModerator(interaction) || isEditor(interaction, holder),
        };
        const brief = access.staff && editorCatchUp(submission, interaction.user.id);
        const render = (credits?: TestingCredits | null) => {
            const model = reviewDetails(submission, extras, access, credits);
            if (brief) model.description = brief.text;
            return page(model, canIllustrate(interaction.appPermissions));
        };
        const initial = cachedTestingCredits(submission);
        const sent = await interaction.editReply(await render(initial));
        if (brief) await brief.delivered();
        if (refresh) {
            // A slow credit lookup must never replace a menu the user already opened.
            const version = sent.editedTimestamp;
            void refresh.then(async (credits) => {
                if (creditLine(initial) === creditLine(credits)) return;
                if ((await interaction.fetchReply()).editedTimestamp === version)
                    await interaction.editReply(await render(credits));
            }).catch(() => console.warn("Could not update testing credits in Post tools."));
        }
        if (edit)
            await refreshViewedPanel(submission, interaction.message, extras).catch(() =>
                console.warn("The checklist could not be refreshed while opening More.")
            );
    }
}
