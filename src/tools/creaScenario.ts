/**
 * THE CREA × LLAMABOT END-TO-END RUN on the staging bot's test guild (Llama Collective), in two phases around a
 * driver that plays two people in Crea (`app/sessions/liveSharedSession.optional.test.ts` in the Crea repository):
 *
 *   open:    a submission thread up to its first revision -> two Test with Crea grants, as the button signs them, for
 *            two people with the thread's messages sent to Crea -> the grants written to a file (mode 600) for the
 *            driver, which has 15 minutes to use them.
 *   publish: (after the driver) Crea drafts what of the session to leave out -> the choice is confirmed as an editor
 *            confirms it in /crea publish -> the public record is read without signing in (both people, their
 *            work, the fold) -> the submission is published -> the copy lands as <entry>/crea/ in the
 *            archive repository, committed and pushed -> retract and delete the thread.
 *
 * Run with the staging bot stopped (one gateway session per token):
 *
 *     npx tsx src/tools/creaScenario.ts open <image.png> <device.litematic> <grants.json>
 *     npx tsx src/tools/creaScenario.ts publish <grants.json> <driver-out.json>
 *
 * Never prints a grant.
 */
import { execFile } from 'child_process';
import fs from 'fs/promises';
import path from 'path';
import { promisify } from 'util';
import type { AnyThreadChannel } from 'discord.js';
import { Bot } from '../Bot.js';
import { TestWithCreaButton } from '../components/buttons/TestWithCreaButton.js';
import { signGrant, type GrantRole } from '../crea/CreaGrant.js';
import { sendThreadSnapshot } from '../crea/CreaClient.js';
import { fetchCreaRecord } from '../crea/CreaRecord.js';
import { CREA_FOLDER, CREA_INDEX_FILE, CREA_SESSION_FILE, CREA_TRANSPORT, draftPrune, requestExport, type CreaPublishChoice } from '../crea/CreaPublish.js';
import { copyRepositoryOf, publishesToCrea } from '../crea/CreaPublishing.js';
import { SubmissionConfigs } from '../submissions/SubmissionConfigs.js';
import { SubmissionStatus } from '../submissions/SubmissionStatus.js';
import { safeJoinPath } from '../utils/SafePath.js';
import { assertTestGuildOnly, check, checkRetiredExample, cleanupExample, endorseAsBot, finish, openSubmission, testGuild, waitFor } from './scenarioKit.js';

/** The public API the driver reaches from outside the server. */
const PUBLIC_API = 'https://capi.llamamc.org';

/** Two people with the shared budget: snowflakes no Discord account holds, named as the record shows them. */
const PEOPLE: readonly { readonly user: string; readonly name: string; readonly role: GrantRole }[] = [
    { user: '100000000000000001', name: 'Scenario Tester A', role: 'author' },
    { user: '100000000000000002', name: 'Scenario Tester B', role: 'endorser' },
];

interface Grants {
    readonly api: string;
    readonly archive: string;
    readonly submission: string;
    readonly revision: string;
    readonly thread: string;
    readonly grants: readonly { readonly user: string; readonly name: string; readonly role: GrantRole; readonly token: string }[];
}

async function open(bot: Bot, imagePath: string, litematicPath: string, out: string): Promise<void> {
    const holder = await testGuild(bot);
    const key = bot.getCreaGrantKey();
    check('Test with Crea and publishing are on', TestWithCreaButton.shown(holder) && publishesToCrea(holder) && key !== null);
    if (key === null) return;
    const { thread, submission } = await openSubmission(holder, imagePath, litematicPath, () => undefined);
    const revision = submission.getRevisionsManager().getCurrentRevision();
    if (!revision) { check('a revision to test', false); return; }
    const cutoff = Date.now();
    const grants = PEOPLE.map(person => {
        const { token, jti } = signGrant({ archive: holder.getGuild().id, submission: submission.getId(), revision: revision.id, user: person.user, name: person.name, role: person.role }, key);
        // The button sends the thread it was pressed in; a forum post is a public thread.
        sendThreadSnapshot(thread as AnyThreadChannel, holder.getGuild().id, submission.getId(), jti, cutoff, key);
        return { user: person.user, name: person.name, role: person.role, token };
    });
    const written: Grants = { api: PUBLIC_API, archive: holder.getGuild().id, submission: submission.getId(), revision: revision.id, thread: thread.id, grants };
    await fs.writeFile(out, `${JSON.stringify(written, null, 2)}\n`, { mode: 0o600 });
    check('two grants signed and written', grants.length === 2, out);
    // The thread snapshots go out in the background: give them time before the client closes.
    await new Promise(resolve => setTimeout(resolve, 15_000));
}

async function publish(bot: Bot, grantsFile: string, driverFile: string): Promise<void> {
    const grants = JSON.parse(await fs.readFile(grantsFile, 'utf-8')) as Grants;
    const driver = JSON.parse(await fs.readFile(driverFile, 'utf-8')) as { readonly folded?: readonly number[]; readonly participants?: readonly { readonly user: string; readonly branches: readonly number[] }[] };
    const holder = await testGuild(bot);
    const key = bot.getCreaGrantKey();
    const submission = await holder.getSubmissionsManager().getSubmission(grants.thread);
    if (key === null || !submission) { check('the scenario submission is still open', false); return; }
    const config = submission.getConfigManager();
    try {
        const target = { archive: grants.archive, submission: grants.submission, key };
        const editor = { by: bot.client.user!.id, name: 'Scenario Editor', role: 'admin' as const };
        const answer = await draftPrune(CREA_TRANSPORT, target, editor);
        check('Crea drafted what to leave out', answer.state === 'ready', answer.state === 'failed' ? answer.message : answer.state);
        if (answer.state !== 'ready') return;
        // A folded timeline has left the live session, and the published copy is the live session (decision 59).
        const folded = new Set(driver.folded ?? []);
        const live = (driver.participants ?? []).flatMap(participant => participant.branches.filter(branch => !folded.has(branch)).map(branch => ({ user: participant.user, branch })));
        const listed = new Map(answer.draft.timelines.map(timeline => [timeline.branch, timeline.owner]));
        check("the draft lists every live timeline, under its owner", live.length > 0 && live.every(timeline => listed.get(timeline.branch) === timeline.user), live.map(timeline => timeline.branch).join(', '));
        const suggested = new Set(answer.draft.leaveOut.map(row => row.branch));
        check('the draft suggests leaving folded timelines out', Array.from(folded).every(branch => suggested.has(branch)), Array.from(folded).join(', ') || 'none folded');

        const choice: CreaPublishChoice = { by: editor.by, name: editor.name, role: editor.role, leaveOut: answer.draft.leaveOut.map(row => row.branch), at: Date.now() };
        await submission.run(async () => { config.setConfig(SubmissionConfigs.CREA_PUBLISH, choice); });
        const job = await requestExport(CREA_TRANSPORT, target, choice);
        check('the export was asked for', job.state !== 'failed', `${job.state}, leaving out ${choice.leaveOut.join(', ') || 'nothing'}`);

        // M4: the public record, read as anyone with its link reads it (no sign-in), names both people and what they did.
        const record = await fetchCreaRecord(grants.archive, grants.submission, key);
        const response = await fetch(`${PUBLIC_API}/records?r=${encodeURIComponent(record.id)}`);
        const view = await response.json() as { readonly staff?: boolean; readonly people?: readonly { readonly user: string }[]; readonly events?: readonly { readonly kind: string; readonly user: string; readonly branch?: number }[] };
        check('the public record opens without signing in', response.ok && view.staff === false, `${response.status}, ${record.people} people`);
        const people = new Set((view.people ?? []).map(person => person.user));
        check('the record names both people', PEOPLE.every(person => people.has(person.user)));
        const events = view.events ?? [];
        const did = (kind: string, user: string): boolean => events.some(event => event.kind === kind && event.user === user);
        check("the record shows each person's work", did('sessionBase', PEOPLE[0]!.user) && did('timeline', PEOPLE[0]!.user) && did('timeline', PEOPLE[1]!.user),
            Array.from(new Set(events.map(event => event.kind))).join(', '));
        check('the record shows the fold', Array.from(folded).every(branch => events.some(event => event.kind === 'folded' && event.branch === branch)));

        await endorseAsBot(bot, holder, submission);
        await submission.run(() => submission.publish(true));
        check('published', config.getConfig(SubmissionConfigs.STATUS) === SubmissionStatus.ACCEPTED);

        // The copy follows the publish in the background (copyCreaSessionLater).
        const entry = await copyRepositoryOf(holder).entryOf(submission.getId());
        if (entry === null) { check('the entry exists', false); return; }
        const folder = safeJoinPath(entry.folder, CREA_FOLDER);
        const zip = safeJoinPath(folder, CREA_SESSION_FILE), index = safeJoinPath(folder, CREA_INDEX_FILE);
        const arrived = await waitFor('the Crea copy in the entry', async () => fs.access(index).then(() => true, () => false), 10 * 60_000);
        check('the Crea copy is in the entry', !!arrived, path.relative(holder.getGuildFolder(), folder));
        if (!arrived) return;
        const bytes = await fs.readFile(zip);
        check('the session file is a ZIP', bytes.length > 0 && bytes.subarray(0, 2).toString('latin1') === 'PK', `${bytes.length} bytes`);
        // The index lists every timeline, each marked published or not and why (folded, left out by the editor).
        const indexed = JSON.parse(await fs.readFile(index, 'utf-8')) as { readonly timelines?: readonly { readonly branch: number; readonly owner: string | null; readonly published: boolean; readonly why: string | null }[] };
        const rows = new Map((indexed.timelines ?? []).map(timeline => [timeline.branch, timeline]));
        check('the index marks what was left out as not published', choice.leaveOut.every(branch => rows.get(branch)?.published === false), choice.leaveOut.map(branch => `${branch}: ${rows.get(branch)?.why}`).join(', ') || 'nothing left out');
        check('the index publishes every live timeline, under its owner', live.every(timeline => rows.get(timeline.branch)?.published === true && rows.get(timeline.branch)?.owner === timeline.user), live.map(timeline => timeline.branch).join(', '));
        const repo = path.join(holder.getGuildFolder(), 'archive');
        const { stdout } = await promisify(execFile)('git', ['log', '-1', '--format=%s', '--', path.relative(repo, zip)], { cwd: repo });
        check('the copy is committed', stdout.trim() === `${entry.code}: the tested Crea session`, stdout.trim());
        const pushError = (holder.getRepositoryManager() as unknown as { getLastPushError?: () => unknown }).getLastPushError?.();
        check('pushed to the remote', !pushError, pushError ? JSON.stringify(pushError) : '');
    } finally {
        const post = config.getConfig(SubmissionConfigs.POST);
        await submission.run(async () => {
            config.setConfig(SubmissionConfigs.RETRACTION_REASON, 'Automated Crea scenario');
            if (config.getConfig(SubmissionConfigs.STATUS) === SubmissionStatus.ACCEPTED) await submission.retract();
        });
        const thread = await holder.getGuild().channels.fetch(grants.thread).catch(() => null);
        if (post?.threadId) await checkRetiredExample(holder, post.threadId);
        if (thread?.isThread()) await cleanupExample(holder, thread);
        check('retracted and the thread deleted', config.getConfig(SubmissionConfigs.STATUS) !== SubmissionStatus.ACCEPTED);
    }
}

async function main(): Promise<void> {
    const [phase, ...rest] = process.argv.slice(2);
    const usage = 'usage: creaScenario.ts open <image.png> <device.litematic> <grants.json> | publish <grants.json> <driver-out.json>';
    if (!(phase === 'open' && rest.length === 3) && !(phase === 'publish' && rest.length === 2)) throw new Error(usage);
    await assertTestGuildOnly();
    const bot = new Bot();
    await bot.start();
    try {
        if (phase === 'open') await open(bot, rest[0]!, rest[1]!, rest[2]!);
        else await publish(bot, rest[0]!, rest[1]!);
    } catch (error) {
        check('scenario completed', false, error instanceof Error ? `${error.message}\n${error.stack}` : String(error));
    } finally {
        await bot.flushAll();
        await bot.client.destroy();
    }
    finish();
}

await main();
