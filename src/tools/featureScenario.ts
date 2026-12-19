/**
 * The staging scenario for the bot's own features (plan §16.7): on the test guild only, with the staging bot stopped,
 * it turns the features on, opens a submission through the real code paths and checks each milestone. Checks marked
 * "(model)" depend on a model call answering well; they verify that the call is made and its result lands.
 *
 *   npx tsx src/tools/featureScenario.ts <image.png> <device.litematic> [synthetic-session.zip]
 *
 * Leaves the features on in the test guild (it is the owner's place to try them), and cleans up its submission.
 */
import fs from 'fs/promises';
import path from 'path';
import { AttachmentBuilder, ChannelType, SnowflakeUtil, type Message, type TextChannel, type ThreadChannel } from 'discord.js';
import { Bot } from '../Bot.js';
import { GuildConfigs } from '../config/GuildConfigs.js';
import { BotStateConfigs } from '../features/BotState.js';
import { featureOn, type BotFeature } from '../features/Features.js';
import { confirmAltText, imageFields, imageVersion } from '../health/AltText.js';
import { cdnLinks } from '../health/Figures.js';
import { reportProblem } from '../health/ProblemReport.js';
import { scanHealth } from '../health/ArchiveHealth.js';
import { draftGuideItems } from '../guides/GuideAgent.js';
import { guideRecord, mineGuideRecord } from '../guides/GuideEvidence.js';
import { guideReviewMessage } from '../guides/GuideDigest.js';
import { readGuides } from '../guides/GuideStore.js';
import type { GuideItem } from '../guides/GuideTypes.js';
import { SubmissionConfigs } from '../submissions/SubmissionConfigs.js';
import { renderPanelSections } from "../submissions/PanelSections.js";
import { reviewDetails } from "../submissions/sections/ReviewDetails.js";
import { DraftChanged } from '../submissions/RevisionManager.js';
import { saveDraft } from '../submissions/RevisionPosting.js';
import { runMessageHooks } from '../submissions/SubmissionHooks.js';
import { captureMessage } from '../candidates/CandidateCapture.js';
import { tellPerson } from '../notify/DirectNotice.js';
import { runFeedbackBatch } from '../agent/FeedbackList.js';
import { runPreReview } from '../agent/PreReview.js';
import { getPost, getSubmission, getTestingRecord, getThread, searchArchive } from '../agent/ReadTools.js';
import { guideContext, VERSION_QUESTION_ID } from '../agent/PreReviewRules.js';
import { addSuggestion, decideSuggestion } from '../review/Suggestions.js';
import { refreshBoard } from '../review/BoardMessage.js';
import { collectRows } from '../review/BoardRows.js';
import { ReviewCommand } from '../commands/ReviewCommand.js';
import { digestText } from '../review/StaffDigest.js';
import { RevisionType } from '../submissions/Revision.js';
import { changeFacts, draftAnnouncement } from '../announce/AnnouncementDraft.js';
import { checkDraft } from '../announce/AnnouncementCheck.js';
import { checkConversation } from './conversationScenario.js';
import { checkArchivedSession, checkSessionPreview, sessionFixture } from './sessionAttachmentScenario.js';
import { assertTestGuildOnly, check, checkRetiredExample, cleanupExample, endorseAsBot, fillSubmission, finish, startSubmission, testGuild, waitFor } from './scenarioKit.js';

const FEATURES: BotFeature[] = ['quietBot', 'panel', 'fileCandidates', 'messageMenu', 'submissionAgent', 'aiAnnouncements', 'reviewBoard', 'editorAssignments', 'archiveHealth', 'testingGuides', 'conversationSubmissions', 'staffAssistant'];

async function botMessages(thread: ThreadChannel, botId: string): Promise<Message[]> {
    const fetched = await thread.messages.fetch({ limit: 100 });
    return [...fetched.values()].filter(message => message.author.id === botId).sort((a, b) => a.createdTimestamp - b.createdTimestamp);
}

async function main(): Promise<void> {
    const [imagePath, litematicPath, sessionPath] = process.argv.slice(2);
    if (!imagePath || !litematicPath) throw new Error('usage: featureScenario.ts <image.png> <device.litematic> [synthetic-session.zip]');
    await assertTestGuildOnly();
    const example = sessionPath ? await sessionFixture(sessionPath) : undefined;
    const bot = new Bot();
    await bot.start();
    const holder = await testGuild(bot);
    const botId = bot.client.user!.id;
    const config = holder.getConfigManager();
    const made: { thread: ThreadChannel | null } = { thread: null };
    try {
        const initial = config.getConfig(GuildConfigs.BOT_FEATURES);
        config.setConfig(GuildConfigs.BOT_FEATURES, Array.from(new Set([...initial, ...FEATURES])));
        if (FEATURES.some(feature => !initial.includes(feature))) bot.redeployCommands(holder);
        check('features on', FEATURES.every(feature => featureOn(config, feature)), FEATURES.join(', '));

        // L1, L2, L5: a new submission in a quiet archive, the agent's checklist, the first draft in place.
        const { thread, submission } = await startSubmission(holder, imagePath, litematicPath, opened => { made.thread = opened; }, example);
        const sconfig = submission.getConfigManager();
        const checklist = await waitFor('the checklist proposal', async () => (sconfig.getConfig(SubmissionConfigs.PENDING_CHANGES) ?? []).find(change => change.kind === 'checklist'), 120_000);
        check('(model) the agent proposed the checklist for the thread owner', !!checklist && checklist.forUser === thread.ownerId, checklist ? `${checklist.summary}: ${Object.keys(checklist.reasons).join(', ')}` : 'none');
        const quiet = (await botMessages(thread, botId)).filter(message => !message.system && message.id !== thread.id && message.id !== sconfig.getConfig(SubmissionConfigs.STATUS_MESSAGE_ID));
        check('a new submission in a quiet archive gets no welcome messages', quiet.length === 0, quiet.map(message => JSON.stringify({ type: message.type, content: message.content.slice(0, 60), embeds: message.embeds.map(embed => (embed.title ?? embed.description ?? '').slice(0, 60)), files: [...message.attachments.values()].map(file => file.name), components: message.components.length, flags: message.flags.bitfield })).join(' | '));
        if (example) await checkSessionPreview(submission, thread);
        await fillSubmission(holder, thread, submission);
        if (example) {
            const selected = sconfig.getConfig(SubmissionConfigs.ATTACHMENTS)?.find(file => file.name === "example.crea.zip");
            check("the renamed Crea upload was analyzed and excluded from world optimization",
                selected?.creaSessions?.[0]?.shape === "Light" && !!selected.path?.endsWith("example.crea.zip") && !selected.wdl && !submission.shouldOptimizeAttachments());
        }
        const manager = submission.getRevisionsManager();
        const first = await manager.getDraft();
        if (!first) throw new Error("No initial draft.");
        const pathId = sconfig.getConfig(SubmissionConfigs.REVISIONS)[0].id;
        const draftIds = first.messageIds;
        check("the draft token is independent of its Discord messages and file", !draftIds.includes(first.id) && first.id !== pathId);
        const edited = { ...first.records, description: "A compact 2-wide item sorter. It filters one item type per slice into a chest." };
        const second = await submission.run(() => saveDraft(submission, {
            type: RevisionType.Manual, parentRevision: first.id, timestamp: Date.now(), records: edited, styles: first.styles, references: first.references,
        }, { by: botId, source: "manual" }));
        check("a manual edit updates the existing draft in place", JSON.stringify(second.messageIds) === JSON.stringify(draftIds));
        const third = await submission.run(() => saveDraft(submission, {
            type: RevisionType.Manual, parentRevision: second.id, timestamp: Date.now(),
            records: { ...edited, notes: "Works with any item. The throughtput is about 3.3 items per second." },
            styles: second.styles, references: second.references,
        }, { by: botId, source: "manual" }));
        const lookup = await getSubmission(holder, submission.getId());
        check("a lookup sees only the current text", lookup.includes("Works with any item.") && !lookup.includes("Revision ids"));
        check("obsolete edit tokens cannot retrieve the draft", !await manager.getRevisionById(first.id) && !await manager.getRevisionById(second.id));
        const stale = await submission.run(() => saveDraft(submission, { ...second, parentRevision: first.id },
            { by: botId, source: "manual" })).then(() => false, error => error instanceof DraftChanged);
        check("an outdated editor cannot overwrite the latest draft", stale);
        const trivial = await waitFor("a trivial fix", async () => {
            const draft = await manager.getDraft();
            return draft?.source === "trivial" ? draft : null;
        }, 150_000);
        check("(model) the typo was corrected in the same message", !!trivial && trivial.id !== third.id &&
            JSON.stringify(trivial.messageIds) === JSON.stringify(draftIds) && JSON.stringify(trivial.records).includes("throughput"));
        await submission.run(() => submission.save());
        const refs = sconfig.getConfig(SubmissionConfigs.REVISIONS);
        const files = await fs.readdir(path.join(submission.getFolderPath(), "revisions"));
        check("all edits share one current draft file", refs.length === 1 && refs[0].isCurrent && refs[0].id === pathId &&
            refs[0].editId === trivial?.id && files.length === 1 && files[0] === `${pathId}.json`);
        const replies = await botMessages(thread, botId);
        check("edits produce no numbered notices or restore controls", !replies.some(message =>
            /^-# revs? /i.test(message.content) || /make-revision-current|p-history|p-diff|p-restore/.test(JSON.stringify(message.components))));

        // L4: a file posted in the thread is captured silently as a candidate and listed in the panel.
        const before = (await botMessages(thread, botId)).length;
        const posted = await thread.send({ content: 'here is a fixed version', files: [
            new AttachmentBuilder(litematicPath, { name: 'sorter_v2.litematic' }),
            ...(example ? [new AttachmentBuilder(example, { name: 'example_v2.crea.zip' })] : []),
        ] });
        await submission.run(() => runMessageHooks(submission, posted));
        check('a file the bot itself posts is not a candidate', !(sconfig.getConfig(SubmissionConfigs.CANDIDATES) ?? []).some(entry => entry.messageId === posted.id));
        // As if a person had posted it (the scenario can post only as the bot).
        await submission.run(() => captureMessage(submission, posted));
        const candidate = (sconfig.getConfig(SubmissionConfigs.CANDIDATES) ?? []).find(entry => entry.messageId === posted.id && entry.name.endsWith('.litematic'));
        check('the posted file is a candidate', !!candidate && candidate.kind === 'schematic' && candidate.state === 'open', candidate?.name ?? 'none');
        const after = (await botMessages(thread, botId)).length;
        check('capturing posted nothing (only the scenario\'s own message is new)', after === before + 1, `${before} → ${after}`);
        if (example) {
            const preview = await waitFor("the posted session preview", async () => sconfig.getConfig(SubmissionConfigs.CANDIDATES)
                .find(item => item.messageId === posted.id && item.kind === "crea"), 60_000);
            check("a separately posted .crea.zip becomes a session candidate without being adopted",
                !!preview?.summary?.includes("up to tick 3") && preview.state === "open" &&
                !sconfig.getConfig(SubmissionConfigs.ATTACHMENTS)?.some(file => file.name === preview.name));
        }

        // L6: the feedback list from a batch of the thread, and the pre-review of the current draft.
        const asked = await thread.send({ content: 'Question for the reviewers: should this sorter also handle unstackable items like tools, or is that out of scope for this channel?' });
        await runFeedbackBatch(submission, true);
        const listed = (sconfig.getConfig(SubmissionConfigs.FEEDBACK) ?? []).find(item => item.messageId === asked.id);
        check('(model) the batch put the question on the feedback list for the reviewers', !!listed && listed.kind === 'question' && listed.addressedTo === 'reviewers', listed ? listed.text : 'none');
        check('(model) the batch labelled the message', !!sconfig.getConfig(SubmissionConfigs.MESSAGE_LABELS)[asked.id], JSON.stringify(sconfig.getConfig(SubmissionConfigs.MESSAGE_LABELS)[asked.id] ?? null));
        check('the batch moved its mark past what it read', sconfig.getConfig(SubmissionConfigs.LABELLED_UNTIL) !== '' && BigInt(sconfig.getConfig(SubmissionConfigs.LABELLED_UNTIL)) >= BigInt(asked.id));
        await runPreReview(submission);
        const review = sconfig.getConfig(SubmissionConfigs.AGENT);
        check('(model) the current draft was pre-reviewed', review?.reviewedRevisionId === submission.getRevisionsManager().getCurrentRevision()?.id && Array.isArray(review?.review), (review?.review ?? []).join(' | ').slice(0, 200));
        const versions = (sconfig.getConfig(SubmissionConfigs.FEEDBACK) ?? []).find(item => item.id === VERSION_QUESTION_ID);
        const versionSections = Object.keys(holder.getSchema().properties ?? {}).filter(name => name === 'versions' || name === 'compatibility');
        if (versionSections.length > 0) check('(model) the authors were asked which versions they tested (the post says 1.21+)', !!versions, versions?.text ?? 'none');
        else check('no version question where the schema has no version section', !versions, versions?.text ?? '');

        // L7: the staff review board in its channel, a suggestion decided, and the digest's text.
        let boardChannelId = config.getConfig(GuildConfigs.REVIEW_BOARD_CHANNEL_ID);
        if (!boardChannelId) {
            const channels = await holder.getGuild().channels.fetch();
            const existing = channels.find(channel => channel?.type === ChannelType.GuildText && channel.name === 'review-board') as TextChannel | undefined;
            const made = existing ?? await holder.getGuild().channels.create({ name: 'review-board', type: ChannelType.GuildText, topic: 'The staff review board (LlamaBot staging)' });
            boardChannelId = made.id;
            config.setConfig(GuildConfigs.REVIEW_BOARD_CHANNEL_ID, boardChannelId);
        }
        const proposal = `Move off-topic messages from ${thread.id}`;
        const suggestion = await submission.run(async () => {
            const stored = addSuggestion(submission, { kind: 'move', text: proposal, evidence: 'scenario', payload: { fromMessageId: thread.id, toMessageId: asked.id } });
            await submission.save();
            return stored;
        });
        const { rows } = await collectRows(holder);
        check('the open submission is a board row', rows.some(row => row.id === submission.getId()), rows.map(row => `${row.name}: ${row.turn}`).join(' | ').slice(0, 200));
        check('with rotation off the review is unassigned', rows.find(row => row.id === submission.getId())?.assignment?.id === null);
        const ownRow = rows.find(row => row.id === submission.getId());
        const category = (await holder.getRepositoryManager().getChannelReferences()).find(item => item.id === sconfig.getConfig(SubmissionConfigs.ARCHIVE_CHANNEL_ID));
        check('the queue shows the archive category and offers claims only when staff can act', !!category && ownRow?.category === category.code &&
            !!ownRow.claim === (ownRow.turn === 'reviewers' || ownRow.turn === 'editor'));
        const reviewCommands = new ReviewCommand().getBuilder(holder).toJSON().options ?? [];
        check('the guild offers assignment, capacity, workload and queue commands', ['editor', 'capacity', 'workload', 'queue'].every(name => reviewCommands.some(option => option.name === name)));
        const registered = await holder.getGuild().commands.fetch();
        const commandOptions = (name: string) => registered.find(command => command.name === name)?.options ?? [];
        check("Discord offers draft refresh and no revision commands", commandOptions("debug").some(option => option.name === "updatedrafts") &&
            !commandOptions("debug").some(option => option.name === "updaterevisions"));
        check('Discord registered the assignment and guide controls', ['editor', 'capacity', 'workload', 'queue', 'health', 'tidy']
            .every(name => commandOptions('review').some(option => option.name === name)) && commandOptions('guide').some(option => option.name === 'review'));
        const settings = JSON.stringify(commandOptions('mwa').find(option => option.name === 'setconfig'));
        const features = JSON.stringify(commandOptions("mwa").find(option => option.name === "setfeature"));
        check("Discord exposes the conversation submission and staff switches to admins",
            !!features?.includes("conversationSubmissions") && features.includes("staffAssistant"));
        check("Discord has no bulk import removal command",
            !commandOptions("debug").some(option => option.name === "deleteaca"));
        check('Discord lets admins choose the review board, digest channels and guide role',
            ['reviewboardchannel', 'digestchannel', 'guidedigestchannel', 'guidemaintainerrole'].every(name => settings?.includes(`"${name}"`)));
        await submission.run(() => holder.getEditorRotation().change(submission, { action: 'claim', by: botId, manage: true }));
        check('the bot cannot claim its own review', !sconfig.getConfig(SubmissionConfigs.ASSIGNED_EDITOR));
        await refreshBoard(holder, boardChannelId);
        const boardChannel = await holder.getGuild().channels.fetch(boardChannelId) as TextChannel;
        const readBoard = () => boardChannel.messages.fetch({ message: config.getConfig(GuildConfigs.REVIEW_BOARD_MESSAGE_ID), force: true });
        const board = await readBoard();
        const suggestionValue = `${thread.id}:${suggestion?.id}`;
        const hasSuggestion = (message: Message) => message.components.some(row => 'components' in row && row.components.some(component =>
            'options' in component && component.options.some(option => option.value === suggestionValue)));
        const boardDescription = board.embeds[0]?.description ?? '';
        check('the board lists the suggestion, with a menu to decide it', boardDescription.includes(proposal) && hasSuggestion(board), board.id);
        const problem = suggestion ? await submission.run(() => decideSuggestion(submission, suggestion.id, true, botId)) : 'no suggestion';
        check('accepting the suggestion records the decision', problem === null && sconfig.getConfig(SubmissionConfigs.STAFF_SUGGESTIONS).some(entry => entry.id === suggestion?.id && entry.state === 'accepted'), problem ?? '');
        await refreshBoard(holder, boardChannelId);
        const refreshed = await readBoard();
        check('the board was edited in place', refreshed.id === board.id, `${board.id} → ${refreshed.id}`);
        check('the board removed the decided suggestion from the text and menu', !(refreshed.embeds[0]?.description ?? '').includes(proposal) && !hasSuggestion(refreshed), suggestionValue);
        const digest = await digestText(holder, rows, Date.now());
        check('the digest has its numbers', digest.startsWith('**Weekly staff digest') && digest.includes('Endorsement backlog') && digest.includes('AI this month'), digest.split('\n').slice(0, 2).join(' / '));

        // L3: the panel shows whose turn it is and its actions.
        const panel = await thread.messages.fetch({ message: sconfig.getConfig(SubmissionConfigs.STATUS_MESSAGE_ID)!, force: true });
        const ids = panel.components.flatMap(row => 'components' in row ? row.components.map(component => ('customId' in component ? component.customId : null) ?? '') : []);
        check('the panel has one row of up to three actions', panel.components.length === 1 && ids.length <= 3 && ids.includes("p-more"), ids.join(' '));
        const details = reviewDetails(submission, await renderPanelSections(submission), { edit:true, publish:true, staff:true,author:true });
        const secondary = details.sections?.flatMap(s => [...(s.controls?.components ?? []), ...(s.action ? [s.action] : [])]
            .map(button => button.toJSON()).map(c => 'custom_id' in c ? c.custom_id : "")) ?? [];
        check('More opens text, post details and file controls directly', !secondary.includes('p-edit') && ['p-edit-text','p-view','rename-button','set-authors-button','set-archive-channel-button','set-tags-button','set-images-button','set-attachments-button'].every(id => secondary.some(button => button === id || button.startsWith(id+"|"))));
        check('More opens Since you looked, Feedback and Pre-review', ['p-since', 'fb-list', 'pr-show'].every(id => secondary.includes(id)));
        check('More offers editor assignment and alt text review', secondary.includes('review-editor') && secondary.includes('health-alt'));
        const description = panel.embeds[0]?.description ?? '';
        check('the panel says what happens next and lists the posted file', !!panel.embeds[0]?.title && description.includes('✓  Authors') && ids.includes('p-files|open') && /sorter\\?_v2\.litematic/.test(description), description.split('\n')[0]);

        // L2: ready to publish posts no status message; the owner (the bot: its DM fails) gets one short line instead.
        await endorseAsBot(bot, holder, submission);
        const messages = await botMessages(thread, botId);
        check('no "ready to publish" message in the thread', !messages.some(message => /congratulations|ready to be published/i.test(message.content + JSON.stringify(message.embeds.map(embed => embed.data)))));
        // The thread is the bot's, so nobody is told; tell the bot itself, whose DMs cannot open, for the fallback.
        const how = await submission.run(() => tellPerson(submission, botId, 'can publish it now.', 'ready'));
        const action = sconfig.getConfig(SubmissionConfigs.ACTION_LINE);
        const after2 = await botMessages(thread, botId);
        check('closed DMs: one short line names the person', how === 'thread' && !!action && after2.some(message => message.id === action.messageId), `${how} ${action?.state ?? 'none'}`);

        // L9: review the image, link a Discord figure in the post, and exercise publication with a version span.
        const fields = await waitFor('the image description', async () => imageFields(submission).find(field => field.suggested), 30_000);
        check('(model) the image has a draft and it has not been applied', !!fields?.text && !fields.image.alt);
        const images = sconfig.getConfig(SubmissionConfigs.IMAGES) ?? [];
        const altText = 'An icon for the automated staging example.';
        check('the author can edit and confirm alt text', confirmAltText(submission, imageVersion(images), [altText]));
        const imageUrl = (await thread.fetchStarterMessage())?.attachments.find(file => file.name === 'preview.png')?.url;
        if (!imageUrl) throw new Error('No staging figure URL.');
        const revision = await submission.getRevisionsManager().getRevisionById(submission.getRevisionsManager().getCurrentRevision()!.id);
        if (!revision) throw new Error('No staging draft.');
        await submission.run(() => saveDraft(submission, {
            type: RevisionType.Manual, parentRevision: revision.id, timestamp: Date.now(),
            records: { ...revision.records, versions: '1.21+', notes: `See the [figure](${imageUrl}).` },
            styles: revision.styles, references: revision.references,
        }, { by: botId, source: 'manual', summary: 'linked a figure and specified versions' }));

        // L8: the announcement is drafted from the data and passes its checks; the publish uses it.
        const draft = await draftAnnouncement(submission);
        const { facts } = await changeFacts(submission);
        check('(model) the announcement was drafted', !!draft && draft.title.length > 0 && draft.size !== 'trivial', draft ? `${draft.size}: ${draft.title}` : 'none');
        check('the draft agrees with the data', !!draft && checkDraft({ title: draft.title, body: draft.body, size: draft.size, sectionsMentioned: facts.sections }, facts).filter(problem => !problem.startsWith('names') && !problem.startsWith('leaves')).length === 0);
        await submission.run(() => submission.publish(false, false, false, { message: draft?.title, detailedDescription: draft?.body }));
        const entry = await holder.getRepositoryManager().findEntryBySubmissionId(submission.getId());
        check('published', sconfig.getConfig(SubmissionConfigs.STATUS) === 'accepted' && !!entry, entry?.entry.getData().code ?? '');
        const published = entry?.entry.getData();
        const copy = published?.figures?.find(figure => figure.url === cdnLinks(imageUrl)[0]?.url);
        check('the saved entry contains the confirmed alt text and version range', published?.images[0]?.alt === altText && published.versionRange?.min === '1.21' && published.records.versions === '1.21+');
        check('the saved entry includes a local figure without expiry parameters', !!entry && !!copy && !copy.url.includes('?') && (await fs.stat(path.join(entry.entry.getFolderPath(), copy.path))).size > 0);
        check('the publication push succeeded', !holder.getRepositoryManager().getLastPushError());
        if (example && entry) await checkArchivedSession(holder, entry.entry, example);
        check('the action line is gone once published', sconfig.getConfig(SubmissionConfigs.ACTION_LINE) === null);
        const log = holder.getBotState().getConfig(BotStateConfigs.ANNOUNCEMENT_LOG)[submission.getId()];
        check('the update was announced and remembered for merging', !config.getConfig(GuildConfigs.LOGS_CHANNEL_ID) || !!log, log ? log.title : 'no updates channel');

        // L8: a republish within 30 minutes edits the same announcement.
        if (log) {
            await submission.run(async () => {
                sconfig.setConfig(SubmissionConfigs.IS_LOCKED, false);
                await submission.publish(false, true, false, { message: 'also tidied the notes', detailedDescription: 'Small text changes.' });
            });
            const merged = holder.getBotState().getConfig(BotStateConfigs.ANNOUNCEMENT_LOG)[submission.getId()];
            check('a republish within 30 minutes edited the same announcement', !!merged && merged.messageId === log.messageId);
            const again = await holder.getRepositoryManager().findEntryBySubmissionId(submission.getId());
            check('republishing keeps one copy of the figure', !!again && !!copy && again.entry.getData().figures?.length === 1 && again.entry.getData().figures?.[0]?.path === copy.path);
        }

        // L9: the reader-facing control, a report against this exact post, and the staff views.
        const current = await holder.getRepositoryManager().findEntryBySubmissionId(submission.getId());
        const postId = current?.entry.getData().post?.threadId;
        const archiveThread = postId && await holder.getGuild().channels.fetch(postId);
        const starter = archiveThread && archiveThread.isThread() ? await archiveThread.fetchStarterMessage({ force: true }) : null;
        check('the archived post offers reporting after republish', !!starter?.components.some(row => 'components' in row &&
            row.components.some(component => 'customId' in component && component.customId === 'health-report')));
        const reportId = SnowflakeUtil.generate().toString();
        const descriptionOfTest = 'Tested the sorter with a full output chest. The filter jammed when the output backed up.';
        const recorded = await reportProblem(holder, postId ?? '', botId, reportId, descriptionOfTest);
        check('the archive report reached the submission feedback', sconfig.getConfig(SubmissionConfigs.FEEDBACK)
            .some(item => item.report && item.id === reportId && item.text === descriptionOfTest), recorded);
        const health = await scanHealth(holder);
        check('the archive report reached the health list', !!health?.issues.some(issue => issue.reportId === reportId && issue.id === submission.getId()));
        const code = current?.entry.getData().code ?? '';
        const byAuthor = await searchArchive(holder, 'Scenario Tester');
        check('archive lookup finds the published example by author and code', byAuthor.includes(code) && byAuthor.includes(submission.getId()) &&
            (await searchArchive(holder, code)).includes(submission.getId()));
        const archivedText = await getPost(holder, code);
        check('post lookup returns the confirmed alt text and a checkable citation', archivedText.includes(altText) && archivedText.includes(postId ?? 'no post'));
        check('record lookup shows reported evidence and stops reading the closed thread', (await getTestingRecord(holder, submission.getId())).includes(descriptionOfTest)
            && (await getThread(holder, submission.getId())).startsWith('No pending discussion'));
        await refreshBoard(holder, boardChannelId);
        const healthBoard = await readBoard();
        const hasReports = (text: string) => text.includes('Archive health') && text.includes('reported problem');
        check('the report appears on the same board and in the digest', healthBoard.id === board.id &&
            hasReports(healthBoard.embeds[0]?.description ?? '') && hasReports(await digestText(holder, [], Date.now())));

        // L10: the same two production steps in preview, so a synthetic finding never becomes a real guide or digest.
        const storedGuides = await readGuides(holder);
        const record = current && await guideRecord(holder, submission, current.entry, current.channelRef);
        const observations = record && await mineGuideRecord(holder, record);
        const cited = observations?.find(row => row.cites.some(cite => cite.feedbackId === reportId));
        check('(model) guide evidence quotes the actual reader report', !!cited && descriptionOfTest.includes(cited.text));
        const preview = { charter: storedGuides.charter, observations: observations ?? [], items: [] };
        const items = current && await draftGuideItems(holder, current.channelRef, preview);
        check('(model) proposed guide items cite only real observations and respect the category limit', !!items?.length && items.length <= 3 &&
            items.every(item => item.scope.category === current?.channelRef.code && item.evidence.length > 0 &&
                item.evidence.every(id => preview.observations.some(observation => observation.id === id))));
        if (items?.length) {
            const item: GuideItem = { ...items[0], id: 'preview', status: 'proposed', history: [] };
            const review = guideReviewMessage(preview, item);
            const controls = review.components[0].toJSON().components.map(component => 'custom_id' in component && component.custom_id);
            check('guide review shows the citations and all three decisions', ['gd-a', 'gd-e', 'gd-r'].every(id => controls.includes(`${id}|preview`)) &&
                review.embeds[0].toJSON().description?.includes(submission.getId()) === true);
            check('only a human-accepted item can enter pre-review', guideContext([item], item.scope.category, []).length === 0 &&
                guideContext([{ ...item, status: 'accepted' }], item.scope.category, [])[0]?.id === item.id);
        }
        check('the example did not change the shared guide', JSON.stringify(await readGuides(holder)) === JSON.stringify(storedGuides));

        // Decision 127: the two example messages and their own files become a second disposable submission.
        await checkConversation(holder, thread, posted);

        // Clean up.
        await submission.run(async () => {
            sconfig.setConfig(SubmissionConfigs.RETRACTION_REASON, 'feature scenario cleanup');
            await submission.retract();
        });
        check('retracted', sconfig.getConfig(SubmissionConfigs.STATUS) === 'retracted');
        await checkRetiredExample(holder, postId);
        const afterRetraction = await scanHealth(holder);
        check('the retracted example leaves no health or cleanup items', !!afterRetraction &&
            !afterRetraction.issues.some(issue => issue.id === submission.getId()) &&
            !afterRetraction.pending.some(change => change.entryId === submission.getId()));
        await refreshBoard(holder, boardChannelId);
    } finally {
        if (made.thread) {
            const folder = path.join(holder.getGuildFolder(), 'submissions', made.thread.id);
            await cleanupExample(holder, made.thread).catch(error => console.error('Failed to clean up the scenario:', error));
            const gone = await waitFor('the submission folder to be removed', async () => !(await fs.access(folder).then(() => true, () => false)), 30_000);
            check('submission folder removed after the thread was deleted', !!gone);
        }
        await bot.flushAll().catch(() => { });
        await bot.client.destroy();
    }
    finish();
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
