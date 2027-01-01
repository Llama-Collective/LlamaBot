import fs from "node:fs/promises";
import path from "node:path";
import { AttachmentBuilder, MessageFlags, type ThreadChannel } from "discord.js";
import { getCommentsFilePath, readCommentsFile } from "../archive/ArchiveComments.js";
import { ArchiveEntry } from "../archive/ArchiveEntry.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs } from "../submissions/SubmissionConfigs.js";
import { iconPng } from "../ui/Icons.js";
import { getAttachmentsFromMessage } from "../utils/attachments/AttachmentSources.js";
import { deserializePersistentIndex } from "../utils/PersistentIndexUtils.js";
import { safeJoinPath } from "../utils/SafePath.js";
import { check, TEST_GUILD } from "./scenarioKit.js";

const quiet = { flags: MessageFlags.SuppressNotifications as const, allowedMentions: { parse: [] } };

/** Keep the second upload out of the initial selection. The same two links stay in the draft throughout. */
export async function prepareImageExample(submission: Submission, thread: ThreadChannel) {
    const first = submission.getConfigManager().getConfig(SubmissionConfigs.IMAGES)?.[0];
    if (!first || thread.guildId !== TEST_GUILD || thread.ownerId !== thread.client.user.id || thread.id !== submission.getId()) {
        throw new Error("Expected the scenario's own submission and one selected image.");
    }
    const alternate = await thread.send({
        ...quiet, files: [new AttachmentBuilder(await iconPng("feedback"), { name: "side.png" })],
    });
    const second = getAttachmentsFromMessage(alternate)[0];
    if (!second) throw new Error("Missing second upload.");
    const description = `Compare the [preview](${first.url}) and the [side view](${second.url}).`;
    return { first, second, description };
}

export async function checkImagePublication(submission: Submission, example: Awaited<ReturnType<typeof prepareImageExample>>) {
    const holder = submission.getGuildHolder();
    const repository = holder.getRepositoryManager();
    const found = await repository.findEntryBySubmissionId(submission.getId());
    const id = found?.entry.getData().post?.threadId;
    const thread = id && await holder.getGuild().channels.fetch(id);
    if (!found || !thread || !thread.isThread() || thread.guildId !== TEST_GUILD || thread.ownerId !== thread.client.user.id) {
        throw new Error("Expected the scenario's own archive thread.");
    }
    const folder = found.entry.getFolderPath();
    const { first, second, description } = example;
    const readme = () => fs.readFile(path.join(folder, "README.md"), "utf8");
    const registered = await holder.getGuild().commands.fetch();
    const health = registered.find(command => command.name === "review")?.options.find(option => option.name === "health");
    const choices = JSON.stringify(health ?? {});
    check("Discord has the current health filters and no retired token command",
        choices.includes("Broken links") && !choices.includes('"cdn"') && !registered.some(command => command.name === "token"));
    const verify = async (republished: boolean) => {
        const phase = republished ? "republish" : "publish";
        const selected = republished ? second : first;
        const unselected = republished ? first : second;
        const data = (await ArchiveEntry.fromFolder(folder))?.getData();
        if (!data || data.post?.threadId !== thread.id) throw new Error("The archive post changed unexpectedly.");
        const image = data.images[0];
        const files = await fs.readdir(path.join(folder, "images"));
        const relative = "images/" + selected.name;
        check(phase + " saves exactly the selected image", data.images.length === 1 && image.id === selected.id &&
            image.path === relative && files.length === 1 && files[0] === selected.name);
        check(phase + " preserves both source links without extra copies", data.records.description === description &&
            !Object.hasOwn(data, "figures") && !(await fs.readdir(folder)).includes("figures"));
        const body = (await readme()).split("## Comments")[0];
        check(phase + " resolves only the chosen image in the README", body.includes(`](${relative})`) &&
            body.includes(unselected.url) && !body.includes(selected.url) && !body.includes("comments_attachments/"));
        const starter = await thread.fetchStarterMessage({ force: true });
        check(phase + " updates the Discord gallery and description", !!starter && starter.attachments.size === 1 &&
            starter.attachments.first()?.name === selected.name && starter.content.includes("/" + relative) &&
            starter.content.includes(new URL(unselected.url).pathname) && starter.flags.has(MessageFlags.SuppressEmbeds));
        const chunks = await Promise.all(data.post.continuingMessageIds.map(message =>
            thread.messages.fetch({ message, force: true })));
        check(phase + " offers a Discord download and a Crea viewer backed by the demo archive", chunks.some(chunk =>
            chunk.content.includes("discordapp.com/attachments/") && chunk.content.includes("https://crea.llamamc.org/?url=") &&
            chunk.content.includes("demo-archive") && !chunk.content.includes("botapi.")));
        const index = await fs.readFile(path.join(holder.getGuildFolder(), "archive", "persistent.idx"));
        const entries = deserializePersistentIndex(Uint8Array.from(index).buffer).channels.flatMap(channel => channel.entries);
        check(phase + " updates the public archive index", entries.find(entry => entry.id === data.id)?.main_image_path === relative);
        check(phase + " pushes the demo archive", !repository.getLastPushError());
    };
    await verify(false);

    // The Discord listener ignores bot authors. Feed this real message to the normal comment handler.
    const reply = await thread.send({
        ...quiet, content: `See the [side view](${second.url}).`,
        files: [new AttachmentBuilder(await iconPng("images"), { name: "reply.png" })],
    });
    await repository.handlePostOrUpdateMessage(reply);
    const file = getCommentsFilePath(folder);
    const comments = await readCommentsFile(file);
    const comment = comments?.find(item => item.id === reply.id);
    if (!comment || comment.attachments.length !== 2) throw new Error("Missing comment upload or linked image.");
    const paths = comment.attachments.map(item => item.path);
    const bytes = await Promise.all(paths.map(async name => {
        if (!name?.startsWith("comments_attachments/")) throw new Error("Unexpected comment path.");
        return fs.readFile(safeJoinPath(folder, name));
    }));
    check("the comment stores its upload and pasted image separately", new Set(paths).size === 2 &&
        bytes.every(data => data.length > 0) && !repository.getLastPushError());

    await submission.run(async () => {
        submission.setLock(false);
        await submission.processImages([second]);
        await submission.publish(true);
    });
    await verify(true);
    const replies = (await readme()).split("## Comments")[1] ?? "";
    const intact = await Promise.all(paths.map(async (name, i) =>
        !!name && replies.includes(name) && (await fs.readFile(safeJoinPath(folder, name))).equals(bytes[i])));
    check("republishing keeps the comment, its two files and its README links", intact.every(Boolean) &&
        JSON.stringify(await readCommentsFile(file)) === JSON.stringify(comments) && !!await thread.messages.fetch(reply.id));
}
