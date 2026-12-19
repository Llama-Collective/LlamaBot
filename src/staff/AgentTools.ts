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
import { HEALTH } from "../health/ArchiveHealth.js";
import { collectRows } from "../review/BoardRows.js";
import { boardRows } from "../review/ReviewBoard.js";
import { teamLimits, workloads } from "../review/QueueClaims.js";
import { canRead, freshStaff } from "./Access.js";
import { RequestError, rule, type Task } from "./Actions.js";
import { AgentContext } from "./AgentContext.js";
import { modelText } from "../guild/ChatText.js";
import { preferenceMember } from "../preferences/Preferences.js";
import { settingsTools } from "../preferences/SettingsTools.js";
import { mayStop, visibleJobs } from "./JobControls.js";
import { JobStopped, type Job } from "./Jobs.js";
import { prepareTarget } from "./Operations.js";
import { basis, targetView } from "./Target.js";

export type ImportPlan = { scanned: Scanned[]; range: ImportRange; grouping: Grouping };
export type Presentation =
    | { kind: "task"; task: Task; expected?: string; targetId?: string }
    | { kind: "jobs"; filter: string }
    | { kind: "import"; plan: ImportPlan };

const id = z.string().regex(/^\d{17,20}$/);
const target = id.nullable().describe("An explicit thread ID, an ID from the review queue, or null for this thread.");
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
    editor: id.nullable().describe("Only an explicitly mentioned editor. Null for the next eligible editor."),
    note: z
        .string()
        .max(300)
        .nullable()
        .describe("An exact quote of the requested reason, note, publication text or guide item ID. Otherwise null."),
    value: z.number().int().nullable().describe("An adjustment to Crea credits. Otherwise null."),
    enabled: z
        .boolean()
        .nullable()
        .describe("Only for explicit server-wide editor rotation. Personal requests use propose_my_setting."),
});

/** The model can prepare one concrete preview. There is no confirm, delete, publish or write tool. */
function proposalTask(ctx: AgentContext, args: z.infer<typeof proposed>): Task {
    const { action, target, editor, note, value, enabled } = args;
    const { body, channel } = ctx.input;
    const task: Task = { action };
    if (rule(action).target) {
        if (ctx.direct.size > 1) throw new RequestError("Choose a single submission for this change.");
        task.target = target ?? [...ctx.direct][0] ?? channel;
        if (ctx.direct.size && !ctx.direct.has(task.target)) throw new RequestError("The target must match the editor’s link.");
        if (dangerous.has(action) && task.target !== channel && !ctx.direct.has(task.target)) {
            throw new RequestError("Ask for one explicit submission link before proposing that action.");
        }
    }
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

    private async prepare(task: Task): Promise<Presentation> {
        const { ctx } = this;
        ctx.check(task);
        if (!rule(task.action).target) return { kind: "task", task };
        const result = await ctx.resolve(task);
        const expected = basis(result.submission);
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
                description:
                    HISTORY_HELP + " Use null for this room or give the ID of an explicitly linked channel in this server.",
                inputSchema: z.object({
                    channel: id.nullable(),
                    ...historyFields,
                }),
                execute: (args) => this.run("Reading earlier messages", () => readHistory(ctx, this.job, args)),
            }),
            search_archive: tool({
                description: "Find published designs in this archive by author, code, tag or meaning. Cite their codes.",
                inputSchema: z.object({ query: z.string().min(2).max(200) }),
                execute: ({ query }) => this.run("Searching the archive", () => searchArchive(holder, query)),
            }),
            get_post: tool({
                description: "Read a published design and archived comments by post code. Use offset 0 at first.",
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
                description: "Find approved local definitions for redstone terminology.",
                inputSchema: z.object({ term: z.string().min(1).max(200) }),
                execute: ({ term }) => this.run("Looking up a term", () => lookupDictionary(holder, term)),
            }),
            testing_guide: tool({
                description: "Read accepted testing guidance for a category code. Cite item IDs. Use offset 0 at first.",
                inputSchema: z.object({ code: z.string().min(1).max(32), offset }),
                execute: ({ code, offset }) =>
                    this.run("Reading the testing guide", async () => {
                        ctx.check({ action: "guide", category: code });
                        return getGuide(holder, code, offset);
                    }),
            }),
            archive_summary: tool({
                description:
                    "Get archive statistics, enabled features, recent health findings or monthly AI usage. No provider or credential details.",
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
                        const health = holder.getBotState().getConfig(HEALTH);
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
                description:
                    "Open an interactive Discord view when the editor wants controls. Use read tools to answer questions. Use at most one panel, preview, import or cancellation per turn.",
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
                        "creaReview",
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
            propose_change: tool({
                description:
                    "Prepare exactly one change requested by this staff member. No write occurs until the staff member confirms. Use suggest for draft text, credits or tags. Use limit=0 to pause and -1 to remove the cap. No bulk actions.",
                inputSchema: proposed,
                execute: (args) =>
                    this.run("Preparing a change for review", async () => {
                        const task = proposalTask(ctx, args);
                        await this.choose(() => this.prepare(task));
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
                          description:
                              "Read the editor’s selected messages, channel history or forum and show a grouped draft preview. The source comes exclusively from the editor’s message. This never creates or publishes drafts.",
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
                description:
                    "List work in this archive, oldest first. Assigned means assigned to the requester. Read a returned submission ID to investigate it.",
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
                description:
                    "Check editors’ open reviews, paused or full limits, work waiting on authors, and changed drafts. For one draft inspect its editor view for eligible handoffs.",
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
                    "Read a specific submission or linked archive post after checking access. Use page 1 initially, before=null except for older discussion. Never infer test success from activity.",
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
                        const text = await targetView(result, task, ctx.member, !ctx.input.origin);
                        if (view === "sources")
                            for (const link of text.matchAll(/discord\.com\/channels\/\d+\/(\d+)\/\d+/g)) await ctx.read(link[1]);
                        return text;
                    }),
            }),
            jobs: tool({
                description:
                    "List visible work or inspect one job. When asked to cancel, identify the exact job and use offer_cancellation. This lookup does not stop anything.",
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
                description:
                    "Show the requester a Cancel button for one visible job previously returned by jobs. Only the person can confirm it.",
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
