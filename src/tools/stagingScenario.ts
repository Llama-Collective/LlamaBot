/**
 * A scripted end-to-end run on the STAGING bot's test guild (Llama Collective), through the bot's real code paths
 * with real Discord and the test guild's archive repository:
 *
 *   create a submission thread with an image and a litematic -> start the submission -> set authors, channel, tags,
 *   images and attachments (downloads, analysis) -> first revision (AI extraction or its fallback) -> endorse ->
 *   publish (repository commit and push, archive post) -> retract -> delete the thread.
 *
 * People's own actions (clicking menus as a user, other users' messages) cannot be scripted: the bot ignores its own
 * messages. Those stay in the manual scenario list. Run with the staging bot stopped (one gateway session per token):
 *
 *     npx tsx src/tools/stagingScenario.ts <image.png> <device.litematic>
 *
 * It refuses to run unless the whitelist names exactly the test guild, so it can never touch a real archive.
 */
import fs from 'fs/promises';
import path from 'path';
import { AttachmentBuilder, ChannelType, ForumChannel, Message, ThreadChannel } from 'discord.js';
import { Bot } from '../Bot.js';
import { GuildConfigs } from '../config/GuildConfigs.js';
import { SubmissionConfigs } from '../submissions/SubmissionConfigs.js';
import { SubmissionStatus } from '../submissions/SubmissionStatus.js';
import { getAttachmentsFromMessage } from '../utils/AttachmentUtils.js';
import { Attachment } from '../submissions/Attachment.js';
import { Image } from '../submissions/Image.js';
import { AuthorType } from '../submissions/Author.js';

const TEST_GUILD = '1468691604553597062';

interface Check { readonly step: string; readonly ok: boolean; readonly detail: string }
const checks: Check[] = [];
function check(step: string, ok: boolean, detail = ''): void {
    checks.push({ step, ok, detail });
    console.log(`${ok ? 'PASS' : 'FAIL'} ${step}${detail ? `: ${detail}` : ''}`);
}

async function waitFor<T>(what: string, probe: () => Promise<T | null | undefined | false>, timeoutMs: number): Promise<T | null> {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
        const value = await probe();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 1000));
    }
    console.log(`timed out waiting for ${what}`);
    return null;
}

async function main(): Promise<void> {
    const [imagePath, litematicPath] = process.argv.slice(2);
    if (!imagePath || !litematicPath) throw new Error('usage: stagingScenario.ts <image.png> <device.litematic>');

    const whitelist = JSON.parse(await fs.readFile(path.join(process.cwd(), 'config/global/guild_whitelist.json'), 'utf-8')) as { guildIds?: string[] };
    if (JSON.stringify(whitelist.guildIds) !== JSON.stringify([TEST_GUILD])) {
        throw new Error('Refusing to run: the whitelist must name exactly the staging test guild.');
    }

    const bot = new Bot();
    await bot.start();
    let thread: ThreadChannel | null = null;
    try {
        const holder = bot.guilds.get(TEST_GUILD);
        if (!holder) throw new Error('The test guild is not set up');
        await holder.whenInitialized();
        check('guild initialized', true);

        const forum = await holder.getGuild().channels.fetch(holder.getSubmissionsChannelId());
        if (!forum || forum.type !== ChannelType.GuildForum) throw new Error('The submissions channel is not a forum');
        const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
        thread = await (forum as ForumChannel).threads.create({
            name: `Scenario ${stamp}`,
            message: {
                content: 'Automated staging scenario. A compact 2-wide item sorter: it filters one item type per slice into a chest and passes everything else on. Throughput about 3.3 items per second (hopper speed). Works in Java 1.21+.',
                files: [new AttachmentBuilder(imagePath, { name: 'preview.png' }), new AttachmentBuilder(litematicPath, { name: 'sorter.litematic' })],
            },
        });
        const starter = await thread.fetchStarterMessage() as Message;
        check('submission thread created', !!starter, thread.id);

        await holder.handleSubmissionMessage(starter);
        const submissions = holder.getSubmissionsManager();
        const submission = await waitFor('the submission', async () => submissions.getSubmission(thread!.id), 30_000);
        if (!submission) throw new Error('The submission was not created');
        const config = submission.getConfigManager();
        const statusMessage = await waitFor('the status panel', async () => config.getConfig(SubmissionConfigs.STATUS_MESSAGE_ID), 60_000);
        check('submission started with a status panel', !!statusMessage);

        // The fields a submitter sets through the menus.
        const files = getAttachmentsFromMessage(starter);
        const images = files.filter(file => file.name.endsWith('.png')) as Image[];
        const attachments = files.filter(file => file.name.endsWith('.litematic')) as Attachment[];
        check('files found in the starter message', images.length === 1 && attachments.length === 1, files.map(file => file.name).join(', '));
        const channels = await holder.getRepositoryManager().getChannelReferences();
        const archiveChannel = channels[0];
        if (!archiveChannel) throw new Error('The test guild has no archive channels');
        await submission.run(async () => {
            config.setConfig(SubmissionConfigs.AUTHORS, [{ type: AuthorType.Unknown, username: 'Scenario Tester' }]);
            config.setConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID, archiveChannel.id);
            config.setConfig(SubmissionConfigs.TAGS, []);
            config.setConfig(SubmissionConfigs.IMAGES, images);
            await submission.processImages();
            config.setConfig(SubmissionConfigs.ATTACHMENTS, attachments);
            await submission.processAttachments();
        });
        const storedImage = config.getConfig(SubmissionConfigs.IMAGES)?.[0];
        const storedAttachment = config.getConfig(SubmissionConfigs.ATTACHMENTS)?.[0];
        check('image downloaded and processed', !!storedImage?.path && !!storedImage.width, `${storedImage?.width}x${storedImage?.height}`);
        check('litematic downloaded and analysed', !!storedAttachment?.path && !!storedAttachment.hash && !!storedAttachment.litematic, JSON.stringify(storedAttachment?.litematic ?? null));

        const revision = await waitFor('the first revision', async () => {
            await submission.run(() => submission.checkReview());
            return submission.getRevisionsManager().getRevisionsList().length > 0;
        }, 180_000);
        check('first revision created', !!revision);

        await submission.run(async () => {
            const sysAdmin = await bot.client.users.fetch(holder.getBot().client.user!.id);
            config.setConfig(SubmissionConfigs.ENDORSERS, [{ type: AuthorType.DiscordInGuild, id: sysAdmin.id, username: sysAdmin.username, displayName: sysAdmin.displayName, iconURL: sysAdmin.displayAvatarURL() }]);
            await submission.statusUpdated();
        });
        check('publishable', submission.isPublishable(), `status ${config.getConfig(SubmissionConfigs.STATUS)}`);

        await submission.run(() => submission.publish(true));
        const post = config.getConfig(SubmissionConfigs.POST);
        check('published: accepted with an archive post', config.getConfig(SubmissionConfigs.STATUS) === SubmissionStatus.ACCEPTED && !!post?.threadId, post?.threadId ?? '');
        const repository = holder.getRepositoryManager();
        const found = await repository.findEntryBySubmissionId(submission.getId());
        check('entry in the archive repository', !!found, found?.entry.getData().code ?? '');
        const pushError = (repository as unknown as { getLastPushError?: () => unknown }).getLastPushError?.();
        check('pushed to the remote', !pushError, pushError ? JSON.stringify(pushError) : '');
        const repoConfig = await fs.readFile(path.join(holder.getGuildFolder(), 'archive', '.git', 'config'), 'utf-8');
        check('no token stored in the repository config', !/x-access-token|ghs_/.test(repoConfig));

        await submission.run(async () => {
            config.setConfig(SubmissionConfigs.RETRACTION_REASON, 'Automated staging scenario');
            await submission.retract();
        });
        check('retracted', config.getConfig(SubmissionConfigs.STATUS) === SubmissionStatus.RETRACTED && !(await repository.findEntryBySubmissionId(submission.getId())));
        const archivePost = post ? await holder.getGuild().channels.fetch(post.threadId).catch(() => null) : null;
        check('archive post removed', !archivePost);

        const folder = submission.getFolderPath();
        await thread.delete('Automated staging scenario finished');
        thread = null;
        const gone = await waitFor('the submission folder to be removed', async () => !(await fs.access(folder).then(() => true, () => false)), 30_000);
        check('submission folder removed after the thread was deleted', !!gone);

        const strays = (await fs.readdir(path.join(holder.getGuildFolder()), { recursive: true })).filter(name => /\.tmp-|\.part$|\.unreadable-/.test(String(name)));
        check('no stray temporary files', strays.length === 0, strays.join(', '));
        check('guild config readable', holder.getConfigManager().getUnreadableReason() === null && !!holder.getConfigManager().getConfig(GuildConfigs.GUILD_ID));
    } catch (error) {
        check('scenario completed', false, error instanceof Error ? `${error.message}\n${error.stack}` : String(error));
    } finally {
        if (thread) await thread.delete('Automated staging scenario cleanup').catch(() => { });
        await bot.flushAll();
        await bot.client.destroy();
    }
    const failed = checks.filter(entry => !entry.ok);
    console.log(JSON.stringify({ passed: checks.length - failed.length, failed: failed.length }));
    process.exit(failed.length === 0 ? 0 : 1);
}

await main();
