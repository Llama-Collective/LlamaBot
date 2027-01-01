import fs from "node:fs/promises";
import path from "node:path";
import type { ThreadChannel } from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { ArchiveEntry } from "../archive/ArchiveEntry.js";
import { SetAttachmentsMenu } from "../components/menus/SetAttachmentsMenu.js";
import { zipPreviews } from "../candidates/ZipPreview.js";
import { getAttachmentsFromMessage } from "../utils/attachments/AttachmentSources.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { inspectAttachmentZip } from "../utils/WDLUtils.js";
import { check, waitFor } from "./scenarioKit.js";

/** Use Crea's tiny synthetic validArchive() from app/flux2/tests/fixtures/craftedArchives.ts. */
export async function sessionFixture(filename: string) {
    const input = await fs.readFile(filename);
    const { sessions, worlds } = await inspectAttachmentZip(input);
    const session = sessions[0];
    if (input.length > 64 * 1024 || worlds.length || sessions.length !== 1 || session.shape !== "Light" ||
        session.timelines !== 1 || session.maxTick !== 3 || session.scriptFiles || session.schematics || session.tests) {
        throw new Error("Expected Crea's synthetic Light session with one three-tick timeline.");
    }
    return input;
}

export async function checkSessionPreview(submission: Submission, thread: ThreadChannel) {
    const config = submission.getConfigManager();
    const preview = await waitFor("the automatic session preview", async () =>
        Object.values(config.getConfig(SubmissionConfigs.STARTER_ZIPS)).find(file => file.name === "example.crea.zip"), 60_000);
    await submission.run(() => submission.save());
    const panel = await thread.messages.fetch({ message: config.getConfig(SubmissionConfigs.STATUS_MESSAGE_ID), force: true });
    check("automatic Crea metadata on the panel before the user chooses attachments",
        !!preview && preview.summary.includes("1 timeline") && preview.summary.includes("up to tick 3") &&
        panel.embeds[0]?.description?.includes(preview.summary) === true && config.getConfig(SubmissionConfigs.ATTACHMENTS) === null);
    const picker = new SetAttachmentsMenu();
    const own = await picker.getBuilderOrNull(submission);
    check("the picker omits uploads the bot posted on its own behalf", !own?.toJSON().options.some(option => option.label.includes("example")));
    // This ordinary starter was authored by our bot. Supply its real files as a member's selection.
    // The conversation scenario exercises getBuilderOrNull for an attributed bot upload.
    const starter = await thread.fetchStarterMessage({ force: true });
    if (!starter || starter.author.id !== thread.client.user.id) throw new Error("Expected a bot-owned synthetic starter.");
    const menu = picker.getBuilder(getAttachmentsFromMessage(starter), [], zipPreviews(submission));
    check("the picker labels a member's plain ZIP as a Crea session", menu.toJSON().options.some(option =>
        option.label.includes("example.crea.zip") && option.description?.includes("Crea") && option.description.includes("Light")));
}

export async function checkArchivedSession(holder: GuildHolder, entry: ArchiveEntry, original: Buffer) {
    const data = entry.getData();
    const file = data.attachments.find(row => row.creaSessions?.length);
    check("archived session metadata and original ZIP bytes are preserved",
        !!file?.path?.endsWith("example.crea.zip") && file.name.endsWith("example.crea.zip") && !file.wdl && file.creaSessions?.[0].maxTick === 3 &&
        (await fs.readFile(path.join(entry.getFolderPath(), file.path))).equals(original));
    const readme = await fs.readFile(path.join(entry.getFolderPath(), "README.md"), "utf-8");
    check("the repository README shows the Crea session metadata", readme.includes("1 timeline") && readme.includes("up to tick 3"));
    const post = data.post && await holder.getGuild().channels.fetch(data.post.threadId);
    const messages = post?.isThread() && await post.messages.fetch({ limit: 20 });
    const files = messages && messages.find(message => message.content.includes("### Crea sessions"));
    check("the Discord post shows a Crea section, session details and a direct viewer link",
        !!files && files.content.includes("1 timeline") && files.content.includes("Open in Crea") &&
        files.content.includes("https://crea.llamamc.org/?url=") && !files.content.includes("### WDLs"));
}
