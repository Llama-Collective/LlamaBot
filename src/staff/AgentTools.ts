import type { Wording } from "./Wording.js";
import { HISTORY_HELP, historyFields, readHistory } from "./History.js";
import { tool, type ToolSet } from "ai";
import { z } from "zod";
import {
    getGuide,
    getPost,
    getSubmission,
    getTestingRecord,
    getThread,
    lookupDictionary,
    searchArchive,
} from "../agent/ReadTools.js";
import { spendingSummary } from "../agent/AgentBudget.js";
import { ConversationError } from "../conversation/ConversationRules.js";
import { groupingHint, importRange } from "../conversation/ImportRequests.js";
import { scanHistory, unchanged, type ImportRange } from "../conversation/ImportHistory.js";
import { groupPosts, type Grouping, type Scanned } from "../conversation/ImportPlan.js";
import { allFeatures, isFeatureOn } from "../features/Features.js";
import { readHealth } from "../health/ArchiveHealth.js";
import { collectRows } from "../review/BoardRows.js";
import { boardRows } from "../review/ReviewBoard.js";
import { teamLimits, workloads } from "../review/QueueClaims.js";
import { canRead, freshStaff } from "./Access.js";
import { isFindingAction, isSessionAction, RequestError, rule, type Task } from "./Actions.js";
import { AgentContext } from "./AgentContext.js";
import { modelText } from "../guild/ChatText.js";
import { preferenceMember } from "../preferences/Preferences.js";
import { settingsTools } from "../preferences/SettingsTools.js";
import { mayStop, visibleJobs } from "./JobControls.js";
import { JobStopped, type Job } from "./Jobs.js";
import { prepareTarget } from "./Operations.js";
import { basis, targetPage } from "./Target.js";
import { draftUpdate } from "./DraftUpdate.js";
import { destinationRequest, messageLinks } from "./Requests.js";

export type ImportPlan = { scanned: Scanned[]; range: ImportRange; grouping: Grouping };
export type Presentation =
    | { kind: "task"; task: Task; expected?: string; targetId?: string }
    | { kind: "jobs"; filter: string }
    | { kind: "import"; plan: ImportPlan };

const id = z.string().regex(/^\d{17,20}$/);
const target = id.nullable().describe("Linked or queue thread ID. Null for here.");
const page = z.number().int().min(1).max(100_000);
const offset = z.number().int().min(0).max(1_000_000);
const category = z
    .string()
    .regex(/^[A-Za-z][a-zA-Z0-9_-]{0,31}$/)
    .nullable();
const filter = z.enum(["all", "mine", "assigned", "unassigned", "never"]);
const group = z.enum(["auto", "together", "heading", "message", "thread", "device", "gap"]);
const dangerous = new Set(["retract", "reject", "publish", "clear", "freeze", "unfreeze", "pool"]);
const proposed = z.object({
    action: z.enum([
        "claim",
        "assign",
        "handoff",
        "release",
        "hold",
        "unhold",
        "lock",
        "unlock",
        "quiet",
        "unquiet",
        "endorse",
        "unendorse",
        "clear",
        "reject",
        "retract",
        "publish",
        "suggest",
        "retry",
        "freeze",
        "unfreeze",
        "pool",
        "rotation",
        "guideLock",
        "guideUnlock",
        "mineGuides",
    ]),
    target,
    editor: id.nullable().describe("Mentioned editor ID or null for next."),
    note: z.string().max(300).nullable().describe("Exact reason, note, publish text or guide item ID. For a draft update from a discussion, supply the exact source message URL. For a clarified text edit without a link, restate the agreed edit."),
    value: z.number().int().nullable().describe("Crea credit adjustment."),
    enabled: z.boolean().nullable().describe("Server rotation only."),
});

/** The model can prepare one concrete preview. There is no confirm, delete, publish or write tool. */
function proposalTask(ctx: AgentContext, args: z.infer<typeof proposed>, destination?: string): Task {
    const { action, target, editor, note, value, enabled } = args;
    const { body, channel } = ctx.input;
    const task: Task = { action };
    if (rule(action).target) {
        const direct = [...ctx.direct].filter(id => id !== destination);
        if (direct.length > 1) throw new RequestError("Choose a single submission for this change.");
        task.target = (target === destination ? null : target) ?? direct[0] ?? channel;
        if (direct.length && !direct.includes(task.target)) throw new RequestError("The target must match the editor’s link.");
        if (dangerous.has(action) && task.target !== channel && !ctx.direct.has(task.target)) {
            throw new RequestError("Ask for one explicit submission link before proposing that action.");
        }
    }
    if (action === "publish" && !/\b(?:publish|republish|re-publish)\b/i.test(body))
        throw new RequestError("Use suggest for edits. Publishing needs an explicit request.");
    if ((action === "suggest" || action === "publish") &&
        /\b(?:prune|fold|unfold|toss|exclude|discard|restore)\b/i.test(body) &&
        /\b(?:session|timelines?|crea|results?|findings?)\b/i.test(body))
        throw new RequestError("Use review_crea to review a saved test or session. Leave the draft and its uploads alone.");
    if (
        /\b(?:all|every|bulk|both|multiple|these|those|several)\s+(?:the\s+)?(?:old\s+)?(?:submissions?|designs?|posts?|entries|threads?)\b/i.test(
            body
        ) ||
        /\b(?:delete|purge|wipe|ban|kick)\b/i.test(body)
    )
        throw new RequestError("I can only prepare one change to one submission at a time.");
    if (
        ["retract", "reject"].includes(action) &&
        (/\b(?:all|both|everyone|everything|multiple|several|bulk|batch)\b/i.test(body) ||
            !(action === "retract" ? /\b(?:retract|unpublish|take down|withdraw)\b/i : /\b(?:reject|decline)\b/i).test(body))
    ) {
        throw new RequestError("A rejection or retraction needs an explicit request for one submission.");
    }
    if (editor) {
        if (!["assign", "handoff"].includes(action) || !new RegExp(`<@!?${editor}>`).test(body)) {
            throw new RequestError("Ask the editor to mention the person who should take this review.");
        }
        task.user = editor;
    }
    if (
        note &&
        [
            "hold",
            "lock",
            "reject",
            "retract",
            "publish",
            "assign",
            "handoff",
            "release",
            "claim",
            "guideLock",
            "guideUnlock",
        ].includes(action)
    ) {
        if (!body.includes(note)) throw new RequestError("Use the editor’s exact wording or ask for a note.");
        task.text = note;
    }
    if (action === "guideLock" || action === "guideUnlock") {
        if (!task.text || !/^g-[a-z0-9-]{1,40}$/i.test(task.text)) throw new RequestError("Please supply the guide item ID.");
    } else if (action === "pool") {
        const [min, max] = [-1_000_000, 1_000_000];
        if (value === null || value < min || value > max)
            throw new RequestError(`Choose a whole number from ${min} through ${max}.`);
        task.value = value;
    } else if (action === "rotation") {
        if (/\b(?:me|my|myself)\b/i.test(body) || !/\b(?:server|guild|archive|all editors|everyone)\b/i.test(body))
            throw new RequestError(
                "Use propose_my_setting for personal assignments. Changing rotation for everyone needs an explicit server-wide request."
            );
        if (enabled === null) throw new RequestError("Specify whether this setting should be on or off.");
        task.on = enabled;
    } else if (action === "suggest") {
        task.text = body.slice(0, 1500);
    } else if (action === "publish") {
        task.silent = /\b(?:silent|silently)\b/i.test(body) && !/\b(?:don['’]?t|not|never)\b/i.test(body);
    }
    return task;
}

/** All operations get a fresh member check, a cancellation boundary and a small result budget. */
export class AgentTools {
    private calls = 0;
    private remaining = 28_000;
    private board?: ReturnType<typeof collectRows>;
    private chosen?: Promise<Presentation>;
    private filter?: string;
    private plan?: Promise<ImportPlan>;
    readonly steps: string[] = [];
    constructor(
        readonly ctx: AgentContext,
        readonly job: Job
    ) {}

    private async run(stage: string, work: () => Promise<unknown>): Promise<string> {
        const ctx = this.ctx,
            { holder, actor, channel } = ctx.input;
        this.job.checkpoint();
        if (++this.calls > 14 || this.remaining < 200) return "Read limit reached. Summarize what is known or ask one question.";
        this.job.progress(stage);
        this.steps.push(stage);
        try {
            const member = ctx.input.personalOnly
                ? await preferenceMember(holder, actor, channel)
                : await freshStaff(holder, actor);
            if (!member || !isFeatureOn(holder, "staffAssistant") || !(await canRead(holder, member, channel))) {
                throw new RequestError("Staff or channel access has changed.");
            }
            const value = await work();
            this.job.checkpoint();
            const output = modelText(typeof value === "string" ? value : JSON.stringify(value), Math.min(6000, this.remaining));
            this.remaining -= output.length;
            return output;
        } catch (error) {
            this.job.checkpoint();
            if (error instanceof JobStopped) throw error;
            if (error instanceof RequestError || error instanceof ConversationError) return `Unavailable: ${error.message}`;
            return "That lookup is unavailable. Do not infer a result.";
        }
    }

    private async rows() {
        const { holder } = this.ctx.input;
        const forum = holder.getSubmissionsChannelId();
        if (!forum) throw new RequestError("The submission forum is not configured.");
        await this.ctx.read(forum);
        const board = await (this.board ??= collectRows(holder));
        return board.rows;
    }

    private async choose(work: () => Promise<Presentation>) {
        if (this.chosen) throw new RequestError("There is already a selected operation. Only one operation per reply.");
        const pending = (this.chosen = work());
        try {
            return await pending;
        } catch (error) {
            if (this.chosen === pending) this.chosen = undefined;
            throw error;
        }
    }

    async presentation(): Promise<Presentation | undefined> {
        if (this.chosen) return this.chosen;
        return this.filter ? { kind: "jobs", filter: this.filter } : undefined;
    }

    private async testingReview(task: Task): Promise<Presentation> {
        const {input, direct} = this.ctx;
        if (input.personalOnly || (!isFindingAction(task.action) && !isSessionAction(task.action)))
            throw new RequestError("Choose a Crea review.");
        if (direct.size > 1 || (task.target && task.target !== input.channel && !direct.has(task.target)) ||
            (direct.size && task.target && !direct.has(task.target))) throw new RequestError("Choose one submission here or by its Discord link.");
        if (!task.target && !task.postCode && direct.size === 1) task.target = [...direct][0];
        return this.choose(() => this.prepare(task));
    }

    /** A short rewrite in the final answer uses the same target, permission and preview checks as a tool call. */
    async wording(change: Wording): Promise<Presentation> {
        const task = proposalTask(this.ctx, {
            action: "suggest",
            target: null,
            note: null,
            value: null,
            editor: null,
            enabled: null,
        });
        task.wording = change;
        return this.choose(() => this.prepare(task));
    }

    private async prepare(task: Task, note?: string | null): Promise<Presentation> {
        const { ctx } = this;
        ctx.check(task);
        if (!rule(task.action).target) return { kind: "task", task };
        const result = await ctx.resolve(task);
        const expected = basis(result.submission);
        if (task.action === "suggest") {
            task.draftUpdate = await draftUpdate(ctx, result, note);
            if (task.draftUpdate?.source) ctx.update = { target: result.channel.id, source: task.draftUpdate.source };
            // A cited update always goes through pending review, even if the model offered one line.
            if (task.draftUpdate) delete task.wording;
        }
        if (rule(task.action).change) await prepareTarget(task, result, ctx.member);
        return { kind: "task", task, expected, targetId: result.channel.id };
    }

    private async scan(grouping: Grouping) {
        const { origin, holder, body } = this.ctx.input;
        if (!origin || !isFeatureOn(holder, "conversationSubmissions"))
            throw new RequestError("Ask by mentioning me where the import preview should appear.");
        const range = importRange(holder, origin, body, origin.id);
        if (
            !range.start &&
            !range.count &&
            !range.picks &&
            !this.ctx.direct.size &&
            !/\b(?:this (?:channel|thread|forum)|from (?:the )?(?:start|beginning)|entire (?:channel|thread)|whole (?:channel|thread))\b/i.test(
                body
            )
        ) {
            throw new RequestError("Ask which channel, forum, first message or recent message count to use.");
        }
        const scanned = await scanHistory(holder, origin, origin.id, range, this.job, async () => {});
        await unchanged(origin, { id: origin.id, by: origin.author.id, content: origin.content });
        return { scanned, range, grouping: groupingHint(body) ?? grouping };
    }

    /** Tools return observations, never commands for a second interpreter. */
    tools(): ToolSet {
        const { ctx } = this;
        const { holder, actor, channel } = ctx.input;
        const settings = settingsTools(
            ctx,
            (stage, work) => this.run(stage, work),
            async (preference) => {
                await this.choose(async () => ({ kind: "task", task: { action: "personal", preference } }));
            }
        );
        if (ctx.input.personalOnly) return settings;
        return {
            ...settings,
            read_history: tool({
                description: HISTORY_HELP + " Null channel means here, else use a linked ID.",
                inputSchema: z.object({
                    channel: id.nullable(),
                    ...historyFields,
                }),
                execute: (args) => this.run("Reading earlier messages", () => readHistory(ctx, this.job, args)),
            }),
            search_archive: tool({
                description: "Find designs by author, code, tag or meaning.",
                inputSchema: z.object({ query: z.string().min(2).max(200) }),
                execute: ({ query }) => this.run("Searching the archive", () => searchArchive(holder, query)),
            }),
            get_post: tool({
                description: "Published design and comments by code. Start at 0.",
                inputSchema: z.object({ code: z.string().min(2).max(32), offset }),
                execute: ({ code, offset }) =>
                    this.run("Reading an archived design", async () => {
                        const text = await getPost(holder, code, offset);
                        const found = !offset && text.split("\n")[0].match(/ · published · submission (\d{17,20})$/);
                        if (found) ctx.targets.add(found[1]);
                        return text;
                    }),
            }),
            lookup_dictionary: tool({
                description: "Approved local redstone definitions.",
                inputSchema: z.object({ term: z.string().min(1).max(200) }),
                execute: ({ term }) => this.run("Looking up a term", () => lookupDictionary(holder, term)),
            }),
            testing_guide: tool({
                description: "Category guide. Cite item IDs. Start at 0.",
                inputSchema: z.object({ code: z.string().min(1).max(32), offset }),
                execute: ({ code, offset }) =>
                    this.run("Reading the testing guide", async () => {
                        ctx.check({ action: "guide", category: code });
                        return getGuide(holder, code, offset);
                    }),
            }),
            archive_summary: tool({
                description: "Statistics, active features, health or monthly AI use.",
                inputSchema: z.object({ view: z.enum(["stats", "features", "health", "budget"]), page }),
                execute: ({ view, page }) =>
                    this.run("Checking archive information", async () => {
                        ctx.check({ action: view });
                        if (view === "features") return allFeatures().filter((key) => isFeatureOn(holder, key));
                        if (view === "budget") {
                            if (ctx.input.origin) throw new RequestError("Check administrator-only details with /llama ask.");
                            ctx.scope.admin = true;
                            const { tokens, cap, month } = spendingSummary(holder);
                            return { tokens, cap, month };
                        }
                        if (view === "stats") {
                            const stats = await holder.getRepositoryManager().getArchiveStats();
                            return stats ? { submissions: stats.numSubmissions, posts: stats.numPosts } : "No totals available.";
                        }
                        const forum = holder.getSubmissionsChannelId();
                        if (!forum) throw new RequestError("Set up a submissions forum first.");
                        await ctx.read(forum);
                        const health = readHealth(holder);
                        return health
                            ? {
                                  entries: health.entries,
                                  scannedAt: health.scannedAt,
                                  open: health.issues.length,
                                  issues: health.issues
                                      .slice((page - 1) * 10, page * 10)
                                      .map((issue) => ({ code: issue.code, type: issue.kind, detail: issue.detail })),
                              }
                            : "No archive check available. Offer the health view.";
                    }),
            }),
            open_panel: tool({
                description: "Open interactive controls. Use Crea result and timeline panels only for explicit editor requests. A human reviews every change.",
                inputSchema: z.object({
                    view: z.enum([
                        "help",
                        "brief",
                        "queue",
                        "workload",
                        "health",
                        "capacity",
                        "tidy",
                        "proposals",
                        "charter",
                        "settings",
                        "status", "sources", "files", "editor", "pending", "feedback", "testing",
                        "guide",
                    ]),
                    target,
                    category,
                    filter,
                    page,
                }),
                execute: ({ view, target, category, filter, page }) =>
                    this.run("Preparing controls", async () => {
                        const task: Task = {
                            action: view,
                            filter,
                            page,
                            category: category ?? undefined,
                            target: target ?? undefined,
                        };
                        await this.choose(() => this.prepare(task));
                        return "The view is ready.";
                    }),
            }),
            review_crea: tool({
                description: "Preview a reversible change to one Crea finding, or open an editor's timeline picker. Exclude moves a result to history. Restore puts it back. Prune the published copy by default. Live folding and unfolding are separate. Never use this for a draft attachment.",
                inputSchema: z.object({
                    action: z.enum(["excludeFinding", "restoreFinding", "creaReview", "foldTimelines", "unfoldTimelines"]),
                    target,
                    postCode: z.string().nullable().describe("An explicit archive code in the current message instead of a thread ID, otherwise null."),
                    outcome: z.enum(["pass", "fail", "mixed", "invalid", "unrated"]).nullable().describe("Filter results by the requested outcome. Null for any."),
                    timeline: z.number().int().min(0).nullable().describe("Only an explicit timeline number in the request. Otherwise null."),
                }),
                execute: ({action, target, postCode, outcome, timeline}) =>
                    this.run("Preparing Crea review", async () => {
                        const {body} = ctx.input;
                        if (/\b(?:never|not|don['’]t|without|would happen|what if)\b|^\s*[>"\x60]/i.test(body))
                            throw new RequestError("Ask for one explicit Crea review.");
                        const task: Task = {action};
                        if (postCode) {
                            const code = postCode.trim().toUpperCase();
                            if (target || ctx.direct.size || !/^[A-Z][A-Z_-]{0,12}\d{2,8}$/.test(code) ||
                                !body.toUpperCase().split(/[^A-Z0-9_-]+/).includes(code))
                                throw new RequestError("Use one archive code from the request.");
                            task.postCode = code;
                        } else if (target) task.target = target;
                        if (isFindingAction(action)) {
                            if (timeline !== null || /\b(?:all|every|both|bulk)\b/i.test(body)) throw new RequestError("Review one finding at a time.");
                            const links = messageLinks(body);
                            if (links.length > 1) throw new RequestError("Link one finding at a time.");
                            if (links[0]) task.notice = links[0].id;
                            if (outcome) task.outcome = outcome;
                        } else if (timeline !== null) {
                            if (!Number.isSafeInteger(timeline) ||
                                !new RegExp(`(?:\\b(?:timeline|branch)\\s*(?:#|number\\s*)?|#)${timeline}\\b`, "i").test(body))
                                throw new RequestError("Only use a timeline number provided by the editor.");
                            task.timeline = timeline;
                        }
                        await this.testingReview(task);
                        return "A review will be shown. No findings or files have been changed.";
                    }),
            }),
            propose_change: tool({
                description: "Prepare one preview. Use suggest for any submission edits including title, Minecraft version, credits, channel, tags, attachments, images or captions. For a design update put its source message URL in note. Do not request preparation approval.",
                inputSchema: proposed,
                execute: (args) =>
                    this.run("Preparing a change for review", async () => {
                        // A mentioned archive forum is a destination, never a second submission.
                        let destination: string | undefined;
                        if (args.action === "suggest" && ctx.direct.size && destinationRequest.test(ctx.input.body)) {
                            const refs = await holder.getRepositoryManager().getChannelReferences();
                            const destinations = refs.filter(ref => ctx.direct.has(ref.id));
                            if (destinations.length > 1) throw new RequestError("Choose one destination channel.");
                            destination = destinations[0]?.id;
                            if (destination) await ctx.read(destination);
                        }
                        const task = proposalTask(ctx, args, destination);
                        await this.choose(() => this.prepare(task, args.note));
                        return {
                            preview: rule(task.action).label,
                            target: task.target,
                            editor: task.user,
                            state: "awaiting explicit approval",
                        };
                    }),
            }),
            ...(ctx.input.origin && isFeatureOn(holder, "conversationSubmissions")
                ? {
                      preview_import: tool({
                          description: "Group messages, channels or forum posts from the requester’s sources. Preview only.",
                          inputSchema: z.object({ grouping: group }),
                          execute: ({ grouping }) =>
                              this.run("Planning an import", async () => {
                                  const preview = await this.choose(async () => {
                                      const plan = await (this.plan ??= this.scan(grouping));
                                      return { kind: "import", plan };
                                  });
                                  if (preview.kind !== "import") return "There is already a preview.";
                                  const groups = groupPosts(preview.plan.scanned, preview.plan.grouping);
                                  return {
                                      groups: groups.length,
                                      first: groups
                                          .slice(0, 10)
                                          .map((item) => ({ title: item.title, messages: item.rows.length })),
                                      state: "Editor preview only. The original messages remain in place.",
                                  };
                              }),
                      }),
                  }
                : {}),
            review_queue: tool({
                description: "Oldest work first. Assigned means mine. Inspect by ID.",
                inputSchema: z.object({ filter, category, page }),
                execute: ({ filter, category, page }) =>
                    this.run("Reading the review queue", async () => {
                        ctx.check({ action: "queue" });
                        const rows = boardRows(await this.rows(), filter, actor, Date.now()).filter(
                            (row) => !category || row.category?.toUpperCase() === category.toUpperCase()
                        );
                        const result = [];
                        for (const row of rows.slice((page - 1) * 10, page * 10)) {
                            if (!(await canRead(holder, ctx.member, row.id))) continue;
                            await ctx.read(row.id);
                            ctx.targets.add(row.id);
                            result.push({
                                id: row.id,
                                title: row.name,
                                category: row.category,
                                editor: row.assignment?.id,
                                turn: row.turn,
                                next: row.line,
                                waitingSince: row.waitingSince,
                            });
                        }
                        return { results: result, page, more: rows.length > page * 10 };
                    }),
            }),
            editor_workload: tool({
                description: "Open reviews, capacity, waiting and changed drafts. For handoffs inspect editor.",
                inputSchema: z.object({ page }),
                execute: ({ page }) =>
                    this.run("Checking editor capacity", async () => {
                        ctx.check({ action: "workload" });
                        const rows = await this.rows();
                        const members = await holder.getEditorRotation().roster();
                        const limits = await teamLimits(holder, members.keys());
                        const loads = workloads([...members.keys()], rows, limits, Date.now());
                        return loads
                            .slice((page - 1) * 15, page * 15)
                            .map((item) => ({ ...item, name: members.get(item.id)?.displayName }));
                    }),
            }),
            inspect_submission: tool({
                description:
                    "Submission or archive post. Start at page 1, before only for older discussion. Activity cannot prove test success.",
                inputSchema: z.object({
                    target,
                    view: z.enum([
                        "status",
                        "draft",
                        "files",
                        "testing",
                        "feedback",
                        "pending",
                        "editor",
                        "sources",
                        "discussion",
                    ]),
                    page,
                    before: id.nullable(),
                }),
                execute: ({ target, view, page, before }) =>
                    this.run("Checking a submission", async () => {
                        const task: Task = {
                            action: view,
                            target: target ?? (ctx.direct.size === 1 ? [...ctx.direct][0] : channel),
                            page,
                        };
                        ctx.check(task);
                        const result = await ctx.resolve(task);
                        const key = result.channel.id;
                        if (view === "discussion") return getThread(holder, key, before);
                        if (view === "draft") return getSubmission(holder, key, (page - 1) * 5936);
                        if (view === "testing") return getTestingRecord(holder, key, (page - 1) * 5936);
                        const { text } = await targetPage(result, task, ctx.member, !ctx.input.origin);
                        if (view === "sources")
                            for (const link of text.matchAll(/discord\.com\/channels\/\d+\/(\d+)\/\d+/g)) await ctx.read(link[1]);
                        return text;
                    }),
            }),
            jobs: tool({
                description: "List work or inspect one job.",
                inputSchema: z.object({ show: z.enum(["list", "mine", "recent"]), id: z.string().nullable() }),
                execute: ({ show, id }) =>
                    this.run("Checking jobs", async () => {
                        if (id && !/^J[0-9a-f]{7}$/i.test(id)) throw new RequestError("Choose an eight-character job ID.");
                        const which = id?.toUpperCase() ?? show;
                        const rows = (await visibleJobs(holder, ctx.member, which, ctx.input.origin?.channelId))
                            .filter((job) => job !== this.job)
                            .slice(0, 24);
                        this.filter = which;
                        return rows.map((job) => {
                            ctx.jobs.add(job.id);
                            if (job.info.channel && !ctx.scope.channels.includes(job.info.channel))
                                ctx.scope.channels.push(job.info.channel);
                            if (job.info.admin) ctx.scope.admin = true;
                            return {
                                id: job.id,
                                kind: job.info.kind,
                                status: job.status,
                                stage: job.stage,
                                done: job.done,
                                total: job.total,
                                mine: job.info.owner === actor,
                                canCancel: mayStop(job, ctx.member),
                            };
                        });
                    }),
            }),
            offer_cancellation: tool({
                description: "Offer Cancel for one job returned by jobs.",
                inputSchema: z.object({ id: z.string() }),
                execute: ({ id }) =>
                    this.run("Checking cancellation", async () => {
                        const key = id.toUpperCase();
                        if (!ctx.jobs.has(key)) throw new RequestError("Look up this job first.");
                        const [job] = await visibleJobs(holder, ctx.member, key, ctx.input.origin?.channelId);
                        if (!job || !mayStop(job, ctx.member))
                            throw new RequestError("That job has ended or cannot be stopped by you.");
                        await this.choose(async () => ({ kind: "jobs", filter: key }));
                        return "The Cancel button is ready. It has not been pressed.";
                    }),
            }),
        };
    }
}
