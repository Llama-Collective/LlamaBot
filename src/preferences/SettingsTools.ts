import { tool, type ToolSet } from "ai";
import { z } from "zod";
import type { AgentContext } from "../staff/AgentContext.js";
import { RequestError, type Task } from "../staff/Actions.js";
import { preparePreference, preferenceMember, profile, type Preference } from "./Preferences.js";

/** Only decides when a direct mention by a non-staff member is a self-service question.
 * Tool selection, values and follow-up questions come from the agent. */
export function personalTopic(body: string) {
    return /\b(?:settings|preferences?|notify me|ping me|alert me|let me know when|notifications?|(?:un)?subscrib\w*|subscriptions?|(?:un)?follow (?:this|the|<#)|alerts?|digest|dnc|do not contact|don['’]?t contact|contact me|automatic contact|helper role|my (?:role|capacity|limit|assignments?|rotation)|assign(?:ing)? me)\b/i.test(
        body
    );
}

export function asPersonalTask(task: Task): Task {
    switch (task.action) {
        case "limit":
            return { action: "personal", preference: { setting: "capacity", limit: task.value! } };
        case "digest":
            return { action: "personal", preference: { setting: "digest", enabled: !!task.on } };
        case "dnc":
            return { action: "personal", preference: { setting: "contact", enabled: !task.on } };
        default:
            return task;
    }
}

const schema = z
    .object({
        setting: z.enum(["capacity", "pause", "resume", "unlimited", "digest", "contact", "helper", "subscription"]),
        limit: z.number().int().min(0).max(100).nullable().describe("Open reviews for capacity only. 0 pauses. Otherwise null."),
        enabled: z
            .boolean()
            .nullable()
            .describe(
                "Enable or disable weekly digest DMs, automatic contact, earned helper role or category alerts. For DNC on, contact is false. Otherwise null."
            ),
        channel: z
            .string()
            .nullable()
            .describe("Subscription only. A forum ID mentioned by the member, or all if explicitly requested. Otherwise null."),
    })
    .strict();

function preference(ctx: AgentContext, args: z.infer<typeof schema>): Preference {
    const { actor, body } = ctx.input;
    if (
        [...body.matchAll(/<@!?(\d{17,20})>/g)].some((match) => match[1] !== actor) ||
        /<@&\d{17,20}>|@(everyone|here)\b/i.test(body)
    )
        throw new RequestError("I can only change your own preferences. Ask without mentioning another member.");
    const { setting, limit, enabled, channel } = args;
    if (setting === "capacity" || setting === "pause" || setting === "resume" || setting === "unlimited") {
        const value = setting === "pause" ? 0 : setting === "resume" ? "resume" : setting === "unlimited" ? -1 : limit;
        if (value === null) throw new RequestError("Ask how many open reviews they want to take.");
        return { setting: "capacity", limit: value };
    }
    if (enabled === null) throw new RequestError("Ask whether to turn that setting on or off.");
    if (setting === "subscription") {
        if (channel === "all") {
            if (!/\b(?:all|every(?:thing)?|everywhere)\b/i.test(body) || ctx.direct.size)
                throw new RequestError("Ask for an explicit choice of all archive forums or one forum.");
        } else if (
            !channel ||
            !/^\d{17,20}$/.test(channel) ||
            !(ctx.direct.has(channel) || ctx.input.prior?.linked.includes(channel) || channel === ctx.input.channel)
        )
            throw new RequestError("Ask them to mention the archive forum.");
        return { setting, enabled, channel };
    }
    return { setting, enabled };
}

export function settingsTools(
    ctx: AgentContext,
    run: (stage: string, work: () => Promise<unknown>) => Promise<string>,
    choose: (value: Preference) => Promise<void>
): ToolSet {
    const { holder, actor, channel, origin } = ctx.input;
    return {
        my_settings: tool({
            description:
                "Check only the requester's settings and review availability. No member ID. Private details are available through /llama settings. For subscriptions, page starts at 1.",
            inputSchema: z.object({ page: z.number().int().positive() }).strict(),
            execute: ({ page }) =>
                run("Checking your settings", async () => {
                    const member = await preferenceMember(holder, actor, channel);
                    const data = await profile(holder, member);
                    if (origin)
                        return {
                            assignments: data.assignments,
                            assignmentHelp: data.assignmentHelp,
                            private: "Use /llama settings for contact, digest, helper role and subscriptions.",
                        };
                    return {
                        ...data,
                        subscriptions: data.subscriptions.slice((page - 1) * 20, page * 20),
                        more: data.subscriptions.length > page * 20,
                    };
                }),
        }),
        propose_my_setting: tool({
            description:
                "Preview a change only for the member asking. Pause or resume new review assignments while retaining current work and any prior limit. Unlimited removes the limit. Personal preferences never change server rotation. Ask for clarification if unclear. The member must confirm.",
            inputSchema: schema,
            execute: (args) =>
                run("Preparing your settings", async () => {
                    const value = preference(ctx, args);
                    const member = await preferenceMember(holder, actor, channel);
                    const plan = await preparePreference(holder, member, value, origin ? channel : undefined);
                    await choose(value);
                    return { preview: plan.title, effect: plan.description, approval: "Required. Nothing has changed yet." };
                }),
        }),
    };
}
