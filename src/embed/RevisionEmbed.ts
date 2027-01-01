import { color } from "../ui/Colors.js";
import { ActionRowBuilder, ButtonBuilder, EmbedBuilder } from "discord.js";
import { EditSubmissionButton } from "../components/buttons/EditSubmissionButton.js";
import { previewChecks, submissionPreview } from "../crea/PreviewImage.js";
import type { Revision } from "../submissions/Revision.js";
import type { Submission } from "../submissions/Submission.js";
import type { Author } from "../submissions/Author.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { postToMarkdown } from "../utils/MarkdownUtils.js";
import { transformOutputWithReferencesForDiscord } from "../utils/ReferenceUtils.js";
import { getAuthorsString, splitIntoChunks } from "../utils/Util.js";

/** The one draft, split across as many Discord messages as its text needs. */
export class RevisionEmbed {
    public static async render(submission: Submission, draft: Revision, reviewed?: { title?: string; authors?: Author[] }) {
        const channel = await submission.getSubmissionChannel(true);
        if (!channel) throw new Error("Submission channel not found");
        const config = submission.getConfigManager();
        if (!reviewed) config.setConfig(SubmissionConfigs.NAME, channel.name);
        const authors = reviewed?.authors ?? config.getConfig(SubmissionConfigs.AUTHORS) ?? [];
        const authorRefs = config.getConfig(SubmissionConfigs.AUTHORS_REFERENCES);
        const post = postToMarkdown(draft.records, draft.styles, submission.getGuildHolder().getSchemaStyles());
        let description = `## ${reviewed?.title ?? channel.name}\n**Authors:** ${getAuthorsString(authors.filter(a => !a.dontDisplay))}\n\n`;
        description += transformOutputWithReferencesForDiscord(post, draft.references);
        const acknowledgements = authors.filter(author => author.reason);
        if (acknowledgements.length) {
            description += "\n## Acknowledgements\n";
            for (const author of acknowledgements) {
                description += `- ${getAuthorsString([author])}: ${transformOutputWithReferencesForDiscord(author.reason ?? "", authorRefs)}\n`;
            }
        }
        const embeds = splitIntoChunks(description, 4096).map((chunk, index) => new EmbedBuilder()
            .setColor(color.blue)
            .setTitle(index === 0 ? "Submission Draft" : `Submission Draft (Part ${index + 1})`)
            .setDescription(chunk));
        const thumbnail = await previewChecks.image(submissionPreview(submission));
        if (thumbnail) embeds[0].setThumbnail(thumbnail);
        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(new EditSubmissionButton().getBuilder());
        return { embeds, row };
    }
}
