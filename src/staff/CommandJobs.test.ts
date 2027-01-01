import "../testing/nativeStubs.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { ChannelType, Collection, type ChatInputCommandInteraction } from "discord.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { commandJob, runCommand } from "./CommandJobs.js";
import { currentJob, listJobs } from "./Jobs.js";

const { ArchiveChannel } = await import("../archive/ArchiveChannel.js");
const { ArchiveEntry } = await import("../archive/ArchiveEntry.js");
const { republishAllEntries } = await import("../archive/Tasks.js");
const { closeArchivePosts } = await import("../guild/ArchiveMaintenance.js");

function command(name: string, verb: string) {
    const messages: string[] = [];
    const interaction = {
        channel: { type: ChannelType.GuildText, send: async () => ({}) },
        channelId: "staff", commandName: name, options: { getSubcommand: () => verb },
        user: { id: "reviewer" }, replied: true, editReply: async (reply: { content: string }) => messages.push(reply.content),
    } as unknown as ChatInputCommandInteraction;
    return { messages, interaction };
}

test("admin maintenance stays scoped and a cancellation during a bulk republish commits just the completed entry", async t => {
    const holder = fakeGuild();
    const { interaction, messages } = command("mwa", "republisheverything");
    const stages: string[] = [];
    t.mock.method(ArchiveChannel, "requireFromFolder", async () => ({ getData: () => ({
        entries: [{ path: "one" }, { path: "two" }],
    }) }));
    t.mock.method(ArchiveEntry, "fromFolder", async (folder: string) => ({ getData: () => ({
        id: folder, code: "X", post: { forumId: "some-channel" },
    }) }));
    const repo = {
        isReady: () => true, folderPath: process.cwd(),
        withRepoLock: async (work: () => Promise<void>) => { stages.push("lock"); await work(); stages.push("unlock"); },
        getChannelReferences: async () => [{ path: "fixtures" }],
        addOrUpdateEntryFromData: async (entry: { id: string }) => {
            const job = currentJob(holder)!;
            assert.equal(job.info.owner, "reviewer");
            assert.equal(job.info.admin, true);
            assert.equal(job.cancelMode, "after");
            assert.equal(listJobs(holder).length, 1);
            stages.push(entry.id.split("/").at(-1)!);
            job.stop();
            return { newEntryData: { post: { threadURL: "local" } } };
        },
        buildPersistentIndexAndEmbeddings: async () => stages.push("index"),
        commitAndPush: async (text: string) => { assert.match(text, /before cancellation/); stages.push("commit"); },
    };
    Object.assign(holder, {
        getRepositoryManager: () => repo,
        getSubmissionsManager: () => ({ getSubmission: async () => null }),
    });
    await runCommand(holder, interaction, () => republishAllEntries(holder, null, false, true, false, false, interaction));
    assert.deepEqual(stages, ["lock","one","index","commit","unlock"]);
    assert.match(messages[0], /completed work was kept/);
    assert.equal(listJobs(holder).length, 0);
    assert.equal(listJobs(holder, true)[0].status, "cancelled");
});

test("batch thread closing stops after the current thread and keeps pinned discussions untouched", async () => {
    const holder = fakeGuild();
    holder.getConfigManager().setConfig(GuildConfigs.ARCHIVE_CATEGORY_IDS, ["archive"]);
    const { interaction, messages } = command("editorpowers", "closeposts");
    const archived: number[] = [];
    const channels = new Collection([["forum", {
        type: ChannelType.GuildForum, parentId: "archive", threads: { fetchActive: async () => ({
            threads: [0, 1, 2].map(index => ({
                flags: { has: () => index === 0 },
                setArchived: async () => { archived.push(index); currentJob(holder)!.stop(); },
            })),
        }) },
    }]]);
    Object.assign(holder, { getGuild: () => ({ channels: { fetch: async () => channels } }) });
    await runCommand(holder, interaction, () => closeArchivePosts(holder));
    assert.deepEqual(archived, [1]);
    assert.match(messages[0], /Stopped/);
    assert.equal(commandJob("editorpowers","publish")?.atomic, true);
    assert.equal(commandJob("token", "show"), undefined);
    assert.equal(commandJob("debug", "importaca")?.admin, true);
});
