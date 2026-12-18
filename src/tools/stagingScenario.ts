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
import { ThreadChannel } from 'discord.js';
import { Bot } from '../Bot.js';
import { GuildConfigs } from '../config/GuildConfigs.js';
import { SubmissionConfigs } from '../submissions/SubmissionConfigs.js';
import { SubmissionStatus } from '../submissions/SubmissionStatus.js';
import { assertTestGuildOnly, check, endorseAsBot, finish, openSubmission, testGuild, waitFor } from './scenarioKit.js';

async function main(): Promise<void> {
    const [imagePath, litematicPath] = process.argv.slice(2);
    if (!imagePath || !litematicPath) throw new Error('usage: stagingScenario.ts <image.png> <device.litematic>');
    await assertTestGuildOnly();

    const bot = new Bot();
    await bot.start();
    // Set as soon as the thread exists, so the cleanup below deletes it whatever fails after.
    const made: { thread: ThreadChannel | null } = { thread: null };
    try {
        const holder = await testGuild(bot);
        const opened = await openSubmission(holder, imagePath, litematicPath, created => { made.thread = created; });
        const submission = opened.submission, config = submission.getConfigManager();
        await endorseAsBot(bot, holder, submission);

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
        await opened.thread.delete('Automated staging scenario finished');
        made.thread = null;
        const gone = await waitFor('the submission folder to be removed', async () => !(await fs.access(folder).then(() => true, () => false)), 30_000);
        check('submission folder removed after the thread was deleted', !!gone);

        const strays = (await fs.readdir(path.join(holder.getGuildFolder()), { recursive: true })).filter(name => /\.tmp-|\.part$|\.unreadable-/.test(String(name)));
        check('no stray temporary files', strays.length === 0, strays.join(', '));
        check('guild config readable', holder.getConfigManager().getUnreadableReason() === null && !!holder.getConfigManager().getConfig(GuildConfigs.GUILD_ID));
    } catch (error) {
        check('scenario completed', false, error instanceof Error ? `${error.message}\n${error.stack}` : String(error));
    } finally {
        if (made.thread) await made.thread.delete('Automated staging scenario cleanup').catch(() => { });
        await bot.flushAll();
        await bot.client.destroy();
    }
    finish();
}

await main();
