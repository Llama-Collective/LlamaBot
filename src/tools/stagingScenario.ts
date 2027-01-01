/**
 * A scripted end-to-end run on the STAGING bot's test guild (Llama Collective), through the bot's real code paths
 * with real Discord and the test guild's archive repository:
 *
 *   create a submission thread with an image and a litematic -> start the submission -> set authors, channel, tags,
 *   images and attachments (downloads, analysis) -> first draft (AI extraction or its fallback) -> endorse ->
 *   publish (repository commit and push, archive post) -> retract -> delete the thread.
 *
 * People's own actions (clicking menus as a user, other users' messages) cannot be scripted: the bot ignores its own
 * messages. Those stay in the manual scenario list. Run with the staging bot stopped (one gateway session per token):
 *
 *     npx tsx src/tools/stagingScenario.ts <image.png> <device.litematic> [--baseline|--release]
 *
 * With --baseline, temporarily disable the test guild's feature lists for this example, then restore them.
 * With --release, publish the baseline, restore the guild's features and republish with a different image.
 *
 * It refuses to run unless the whitelist names exactly the test guild, so it can never touch a real archive.
 */
import fs from 'fs/promises';
import path from 'path';
import { ThreadChannel } from 'discord.js';
import { RevisionType } from "../submissions/Revision.js";
import { saveDraft } from "../submissions/RevisionPosting.js";
import { Bot } from '../Bot.js';
import { GuildConfigs } from '../config/GuildConfigs.js';
import { SubmissionConfigs } from '../submissions/SubmissionConfigs.js';
import { SubmissionStatus } from '../submissions/SubmissionStatus.js';
import { checkImagePublication, prepareImageExample } from './imageScenario.js';
import { assertTestGuildOnly, check, checkRetiredExample, cleanupExample, endorseAsBot, finish, openSubmission, testGuild, waitFor } from './scenarioKit.js';

async function main(): Promise<void> {
    const [imagePath, litematicPath, mode] = process.argv.slice(2);
    if (!imagePath || !litematicPath || (mode && !["--baseline", "--release"].includes(mode))) {
        throw new Error('usage: stagingScenario.ts <image.png> <device.litematic> [--baseline|--release]');
    }
    await assertTestGuildOnly();

    const bot = new Bot();
    await bot.start();
    const holder = await testGuild(bot);
    const guild = holder.getConfigManager();
    const release = mode === "--release";
    const baseline = mode === "--baseline" || release;
    const previous = [GuildConfigs.BOT_FEATURES, GuildConfigs.CREA_FEATURES].map(key => ({ key, value: guild.getConfig(key) }));
    // Set as soon as the thread exists, so the cleanup below deletes it whatever fails after.
    const made: { thread: ThreadChannel | null } = { thread: null };
    try {
        if (baseline) for (const { key } of previous) guild.setConfig(key, []);
        const opened = await openSubmission(holder, imagePath, litematicPath, created => { made.thread = created; });
        const submission = opened.submission, config = submission.getConfigManager();
        const images = release ? await prepareImageExample(submission, opened.thread) : null;
        if (baseline) {
            const manager = submission.getRevisionsManager();
            const first = await manager.getDraft();
            if (!first) throw new Error("Missing draft in baseline");
            const updated = await submission.run(() => saveDraft(submission, {
                ...first, type: RevisionType.Manual, parentRevision: first.id, timestamp: Date.now(),
                records: { ...first.records, ...(images && { description: images.description }), notes: "Updated baseline example." },
            }, { by: bot.client.user!.id, source: "manual" }));
            check("flags off also keep one live draft", JSON.stringify(updated.messageIds) === JSON.stringify(first.messageIds) &&
                !await manager.getRevisionById(first.id) && config.getConfig(SubmissionConfigs.REVISIONS).length === 1 &&
                (await fs.readdir(path.join(submission.getFolderPath(), "revisions"))).length === 1);
            const panel = await opened.thread.messages.fetch({ message: config.getConfig(SubmissionConfigs.STATUS_MESSAGE_ID), force: true });
            const components = JSON.stringify(panel.components);
            check('flags off hide the optional panel actions', !/review-editor|fb-list|health-alt|p-since|p-history|pr-show|test-with-crea-button/.test(components));
            check('flags off leave assignment history untouched', !config.getConfig(SubmissionConfigs.EDITOR_HISTORY).length);
        }
        await endorseAsBot(bot, holder, submission);

        await submission.run(() => submission.publish(true));
        const post = config.getConfig(SubmissionConfigs.POST);
        check('published: accepted with an archive post', config.getConfig(SubmissionConfigs.STATUS) === SubmissionStatus.ACCEPTED && !!post?.threadId, post?.threadId ?? '');
        const repository = holder.getRepositoryManager();
        const found = await repository.findEntryBySubmissionId(submission.getId());
        check('entry in the archive repository', !!found, found?.entry.getData().code ?? '');
        if (baseline) {
            const data = found?.entry.getData();
            check("the published post uses the latest edit", data?.records.notes === "Updated baseline example.");
            check('flags off add no health metadata to a new entry', !!data && !data.relations && !data.versionRange);
        }
        check('pushed to the remote', !repository.getLastPushError());
        const repoConfig = await fs.readFile(path.join(holder.getGuildFolder(), 'archive', '.git', 'config'), 'utf-8');
        check('no token stored in the repository config', !/x-access-token|ghs_/.test(repoConfig));

        if (images) {
            for (const { key, value } of previous) guild.setConfig(key, value);
            await checkImagePublication(submission, images);
        }

        await submission.run(async () => {
            config.setConfig(SubmissionConfigs.RETRACTION_REASON, 'Automated staging scenario');
            await submission.retract();
        });
        check('retracted', config.getConfig(SubmissionConfigs.STATUS) === SubmissionStatus.RETRACTED && !(await repository.findEntryBySubmissionId(submission.getId())));
        check('retraction pushed to the remote', !repository.getLastPushError());
        await checkRetiredExample(holder, post?.threadId);

        const folder = submission.getFolderPath();
        await cleanupExample(holder, opened.thread);
        made.thread = null;
        const gone = await waitFor('the submission folder to be removed', async () => !(await fs.access(folder).then(() => true, () => false)), 30_000);
        check('submission folder removed after the thread was deleted', !!gone);

        const strays = (await fs.readdir(path.join(holder.getGuildFolder()), { recursive: true })).filter(name => /\.tmp-|\.part$|\.unreadable-/.test(String(name)));
        check('no stray temporary files', strays.length === 0, strays.join(', '));
        check('guild config readable', holder.getConfigManager().getUnreadableReason() === null && !!holder.getConfigManager().getConfig(GuildConfigs.GUILD_ID));
    } catch (error) {
        check('scenario completed', false, error instanceof Error ? `${error.message}\n${error.stack}` : String(error));
    } finally {
        if (baseline) for (const { key, value } of previous) guild.setConfig(key, value);
        if (made.thread) await cleanupExample(holder, made.thread).catch(error => console.error("Scenario cleanup failed:", error));
        await bot.flushAll();
        if (baseline) {
            const restored = JSON.parse(await fs.readFile(path.join(holder.getGuildFolder(), "config.json"), "utf8"));
            check('original feature lists restored', previous.every(({ key, value }) => JSON.stringify(restored[key.id] ?? []) === JSON.stringify(value)));
        }
        await bot.client.destroy();
    }
    finish();
}

await main();
