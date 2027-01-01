/**
 * What the staging scenarios share: their checks and waits, the test-guild guard, and the opening of a submission
 * through the bot's real code paths (a forum thread with an image and a litematic, started, its fields set as the
 * menus set them, its first draft made). Every scenario runs with the staging bot stopped and refuses to run
 * unless the whitelist names exactly the test guild.
 */
import fs from 'fs/promises';
import path from 'path';
import { AttachmentBuilder, ChannelType, ForumChannel, Message, MessageFlags, ThreadChannel } from 'discord.js';
import { Bot } from '../Bot.js';
import { GuildHolder } from '../GuildHolder.js';
import { GuildConfigs } from '../config/GuildConfigs.js';
import { SubmissionConfigs } from '../submissions/SubmissionConfigs.js';
import { getAttachmentsFromMessage } from '../utils/AttachmentUtils.js';
import { Attachment } from '../submissions/Attachment.js';
import { Image } from '../submissions/Image.js';
import { AuthorType } from '../submissions/Author.js';
import type { Submission } from '../submissions/Submission.js';

export const TEST_GUILD = '1468691604553597062';

interface Check { readonly step: string; readonly ok: boolean; readonly detail: string }
const checks: Check[] = [];

export function check(step: string, ok: boolean, detail = ''): void {
    checks.push({ step, ok, detail });
    console.log(`${ok ? 'PASS' : 'FAIL'} ${step}${detail ? `: ${detail}` : ''}`);
}

/** Always attempt cleanup, preserving both failures if the scenario and its cleanup fail together. */
export async function withScenarioCleanup(run: () => Promise<void>, cleanup: () => Promise<void>): Promise<void> {
    try {
        await run();
    } catch (error) {
        try {
            await cleanup();
        } catch (cleanupError) {
            throw new AggregateError([error, cleanupError], "Scenario and cleanup both failed.");
        }
        throw error;
    }
    await cleanup();
}

/** Prints the totals and exits: 0 when every check passed. */
export function finish(): never {
    const failed = checks.filter(entry => !entry.ok);
    console.log(JSON.stringify({ passed: checks.length - failed.length, failed: failed.length }));
    process.exit(failed.length === 0 ? 0 : 1);
}

export async function waitFor<T>(what: string, probe: () => Promise<T | null | undefined | false>, timeoutMs: number): Promise<T | null> {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
        const value = await probe();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 1000));
    }
    console.log(`timed out waiting for ${what}`);
    return null;
}

/** Refuses unless the whitelist names exactly the test guild, so a scenario can never touch a real archive. */
export async function assertTestGuildOnly(): Promise<void> {
    const whitelist = JSON.parse(await fs.readFile(path.join(process.cwd(), 'config/global/guild_whitelist.json'), 'utf-8')) as { guildIds?: string[] };
    if (JSON.stringify(whitelist.guildIds) !== JSON.stringify([TEST_GUILD])) {
        throw new Error('Refusing to run: the whitelist must name exactly the staging test guild.');
    }
    const guild = JSON.parse(await fs.readFile(path.join(process.cwd(), 'config', TEST_GUILD, 'config.json'), 'utf8'));
    assertDemoArchive(guild.guildId, guild.githubRepoUrl);
}

/** The test bot shares a GitHub App with other archives. Check the configured target before login. */
export function assertDemoArchive(guild: string, url: string) {
    if (guild !== TEST_GUILD || !/^https:\/\/github\.com\/Llama-Collective\/demo-archive(?:\.git)?\/?$/i.test(url)) {
        throw new Error("This scenario requires Llama Collective and its demo archive.");
    }
}

/** The test guild's holder, once initialized. */
export async function testGuild(bot: Bot): Promise<GuildHolder> {
    const holder = bot.guilds.get(TEST_GUILD);
    if (!holder) throw new Error('The test guild is not set up');
    await holder.whenInitialized();
    if (holder.getConfigManager().getConfig(GuildConfigs.EDITOR_ROTATION_ENABLED)) {
        throw new Error('Turn off automatic rotation before running synthetic submissions.');
    }
    // This short-lived test bot owns this instance only. Preserve the actual subscription file and let
    // the regular bot use it again on restart. Never mention a volunteer for a synthetic submission.
    holder.getUserSubscriptionManager().getSubscribersForChannel = async () => [];
    check('guild initialized', true);
    return holder;
}

/** Test runner only. No application command can clean up threads. Reject human activity in a fixture. */
async function disposeFixture(holder: GuildHolder, thread: ThreadChannel) {
    const bot = holder.getBot().client.user?.id;
    if (!bot || holder.getGuildId() !== TEST_GUILD || thread.guildId !== TEST_GUILD ||
        thread.ownerId !== bot || !thread.createdTimestamp || Date.now() - thread.createdTimestamp > 2 * 60 * 60_000) {
        throw new Error("Refusing to clean up an unrelated fixture.");
    }
    const messages = await thread.messages.fetch({ limit: 100, cache: false });
    if (!messages.size || messages.size === 100 || messages.some(message => message.author.id !== bot || !!message.webhookId)) {
        throw new Error("Preserving a scenario thread with unverified activity.");
    }
    await thread.delete("Automated staging scenario cleanup");
}

export async function checkRetiredExample(holder: GuildHolder, id?: string) {
    if (!id) throw new Error("Missing example post id.");
    const thread = await holder.getGuild().channels.fetch(id, { force: true });
    if (!thread?.isThread() || thread.guildId !== TEST_GUILD || thread.parentId === holder.getSubmissionsChannelId()) {
        throw new Error("Missing retired test post.");
    }
    const starter = await thread.fetchStarterMessage({ force: true });
    const retired = thread.archived && thread.locked && !!starter &&
        (starter.content.includes("entry was retracted") ||
            (!starter.flags.has(MessageFlags.SuppressEmbeds) && starter.embeds.some(e => e.title === "Post retracted")));
    check("a retraction retires the bot post without deleting its discussion", !!retired);
    if (retired && thread.name.startsWith("[Retracted] ")) await disposeFixture(holder, thread);
}

/** If a later check throws, remove only this run's published example before deleting its source thread. */
export async function cleanupExample(holder: GuildHolder, thread: ThreadChannel): Promise<void> {
    if (holder.getGuildId() !== TEST_GUILD || thread.guildId !== TEST_GUILD || thread.ownerId !== holder.getBot().client.user?.id ||
        thread.parentId !== holder.getSubmissionsChannelId()) throw new Error("Refusing to clean up an unrelated thread.");
    if (await holder.getRepositoryManager().findEntryBySubmissionId(thread.id)) {
        const submission = await holder.getSubmissionsManager().getSubmission(thread.id);
        if (!submission) throw new Error("The scenario entry has no submission. Leaving the thread for recovery.");
        const post = submission.getConfigManager().getConfig(SubmissionConfigs.POST);
        await submission.run(async () => {
            submission.getConfigManager().setConfig(SubmissionConfigs.RETRACTION_REASON, "Automated staging scenario cleanup");
            await submission.retract();
        });
        await checkRetiredExample(holder, post?.threadId);
    }
    await disposeFixture(holder, thread);
}

/**
 * A new submission thread, started and filled in as a submitter fills it through the menus, up to its first
 * draft. `thread` is set as soon as it exists, so a caller's cleanup can delete it whatever fails after.
 */
export async function openSubmission(holder: GuildHolder, imagePath: string, litematicPath: string, opened: (thread: ThreadChannel) => void): Promise<{ readonly thread: ThreadChannel; readonly submission: Submission }> {
    const started = await startSubmission(holder, imagePath, litematicPath, opened);
    await fillSubmission(holder, started.thread, started.submission);
    return started;
}

/** The thread posted and the submission started, with its status panel; nothing filled in yet. */
export async function startSubmission(holder: GuildHolder, imagePath: string, litematicPath: string, opened: (thread: ThreadChannel) => void, session?: Buffer): Promise<{ readonly thread: ThreadChannel; readonly submission: Submission }> {
    const forum = await holder.getGuild().channels.fetch(holder.getSubmissionsChannelId());
    if (!forum || forum.type !== ChannelType.GuildForum) throw new Error('The submissions channel is not a forum');
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
    const thread = await (forum as ForumChannel).threads.create({
        name: `Scenario ${stamp}`,
        message: {
            content: 'Automated staging scenario. A compact 2-wide item sorter: it filters one item type per slice into a chest and passes everything else on. Throughput about 3.3 items per second (hopper speed). Works in Java 1.21+.',
            files: [new AttachmentBuilder(imagePath, { name: 'preview.png' }), new AttachmentBuilder(litematicPath, { name: 'sorter.litematic' }),
                ...(session ? [new AttachmentBuilder(session, { name: 'example.zip' })] : [])],
        },
    });
    opened(thread);
    const starter = await thread.fetchStarterMessage() as Message;
    check('submission thread created', !!starter, thread.id);

    await holder.handleSubmissionMessage(starter);
    const submissions = holder.getSubmissionsManager();
    const submission = await waitFor('the submission', async () => submissions.getSubmission(thread.id), 30_000);
    if (!submission) throw new Error('The submission was not created');
    const config = submission.getConfigManager();
    const statusMessage = await waitFor('the status panel', async () => config.getConfig(SubmissionConfigs.STATUS_MESSAGE_ID), 60_000);
    check('submission started with a status panel', !!statusMessage);
    return { thread, submission };
}

/** The fields a submitter sets through the menus, up to the first draft. */
export async function fillSubmission(holder: GuildHolder, thread: ThreadChannel, submission: Submission): Promise<void> {
    const config = submission.getConfigManager();
    const starter = await thread.fetchStarterMessage() as Message;
    const files = getAttachmentsFromMessage(starter);
    const images = files.filter(file => file.name.endsWith('.png')) as Image[];
    const attachments = files.filter(file => file.name.endsWith('.litematic') || file.name === 'example.zip') as Attachment[];
    check('files found in the starter message', images.length === 1 && attachments.some(file => file.name === 'sorter.litematic'), files.map(file => file.name).join(', '));
    const channels = await holder.getRepositoryManager().getChannelReferences();
    const archiveChannel = channels[0];
    if (!archiveChannel) throw new Error('The test guild has no archive channels');
    check('the synthetic submission cannot notify category subscribers',
        (await holder.getUserSubscriptionManager().getSubscribersForChannel(archiveChannel.id)).length === 0);
    await submission.run(async () => {
        config.setConfig(SubmissionConfigs.AUTHORS, [{ type: AuthorType.Unknown, username: 'Scenario Tester' }]);
        config.setConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID, archiveChannel.id);
        config.setConfig(SubmissionConfigs.TAGS, []);
        await submission.processImages(images);
        await submission.processAttachments(attachments);
    });
    const storedImage = config.getConfig(SubmissionConfigs.IMAGES)?.[0];
    const storedAttachment = config.getConfig(SubmissionConfigs.ATTACHMENTS)?.find(file => file.name === 'sorter.litematic');
    check('image downloaded and processed', !!storedImage?.path && !!storedImage.width, `${storedImage?.width}x${storedImage?.height}`);
    check('litematic downloaded and analysed', !!storedAttachment?.path && !!storedAttachment.hash && !!storedAttachment.litematic, JSON.stringify(storedAttachment?.litematic ?? null));

    const revision = await waitFor('the first draft', async () => {
        await submission.run(() => submission.checkReview());
        return submission.getRevisionsManager().getCurrentRevision() !== null;
    }, 180_000);
    check('first draft created', !!revision);
}

/** Endorsed by the bot's own account, so the submission can be published. */
export async function endorseAsBot(bot: Bot, holder: GuildHolder, submission: Submission): Promise<void> {
    const config = submission.getConfigManager();
    await submission.run(async () => {
        const sysAdmin = await bot.client.users.fetch(holder.getBot().client.user!.id);
        config.setConfig(SubmissionConfigs.ENDORSERS, [{ type: AuthorType.DiscordInGuild, id: sysAdmin.id, username: sysAdmin.username, displayName: sysAdmin.displayName, iconURL: sysAdmin.displayAvatarURL() }]);
        await submission.statusUpdated();
    });
    check('publishable', submission.isPublishable(), `status ${config.getConfig(SubmissionConfigs.STATUS)}`);
}
