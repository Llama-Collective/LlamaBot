import { z } from "zod";
import type { GuildHolder } from "../GuildHolder.js";
import { runAgent } from "../agent/Agent.js";
import { ISSUE_NAMES, type IssueKind } from "../health/HealthRules.js";
import { RequestError, rule, type Action, type Task } from "./Actions.js";

const LINK = /<?https:\/\/(?:(?:canary|ptb|www)\.)?discord(?:app)?\.com\/channels\/(\d{17,20})\/(\d{17,20})(?:\/\d{17,20})?>?/gi;
const TARGET = /<#(\d{17,20})>/g;
const USER = /<@!?(\d{17,20})>/g;
const MULTI = /\b(?:all|both|every|multiple|several|batch|bulk|everything|everyone)\b/i;
const WRITES = /\b(?:delete|purge|wipe|retract|unpublish|publish|reject|clear|announce|repost|remove|ban|kick|move|grant)\b/i;

export function looksLikeTool(text: string) {
    return !text || /^[/?]|^(?:help|tools|commands|what can you|who(?:'s| is) next)/i.test(text) ||
        /\b(?:submissions?|reviews?|queue|brief|release|feedback|sources?|evidence|who is reviewing|mine|my work|waiting on me|define|lookup|getpost|post|find|discussions?|attachments|images|contact|freeze|unfreeze|mute|unmute|my plate|what(?:'s| is) next|assign\w*|unassign(?:ed)?|editors?|handoff|hand off|claim|workload|capacity|digest|endorse\w*|unendorse|hold|unhold|lock|unlock|quiet|unquiet|publish|unpublish|retract|reject|delete|purge|moderate|status|draft|checklist|feedback|suggestions?|guides?|charter|archive|health|broken links?|reports?|untested|retests?|tidy|cleanup|statistics|stats|settings|features|budget|search|define|look up|dnc|retry|crea|rotation|test record|rename|co-?author|files|pending changes)\b/i.test(text) ||
        /<#\d{17,20}>|discord\.com\/channels\/\d+/i.test(text);
}

function parts(raw: string, guild: string) {
    const targets = new Set<string>();
    const users = new Set<string>();
    const links = [...raw.matchAll(LINK)];
    if (links.some(item => item[1] !== guild)) throw new RequestError("Choose a thread in this server.");
    let clean = raw.trim().replace(LINK, (_match, _guild, channel) => { targets.add(channel); return " "; })
        .replace(TARGET, (_match, channel) => { targets.add(channel); return " "; })
        .replace(/\b(?:target|submission|thread)\s*[:=]?\s*(\d{17,20})\b/gi, (_match, id) => { targets.add(id); return " "; })
        .replace(USER, (_match, user) => { users.add(user); return " @member "; });
    if (users.size > 1 && /\b(?:assign|handoff|hand off|reassign|transfer)\b/i.test(raw)) throw new RequestError("Mention one editor at a time.");
    if (targets.size > 1) throw new RequestError("Choose a single submission per request.");
    clean = clean.replace(/^\s*\/?/, "").replace(/\s+/g, " ").trim().replace(/[.!?]+$/, "")
        .replace(/^(?:please[ ,]+)?(?:(?:can|could|will|would) you (?:please )?)/i, "")
        .replace(/^please[ ,]+|,?\s+please$/gi, "").trim();
    const page = clean.match(/\bpage\s*[:=]?\s*(\d+)\b/i);
    const category = clean.match(/\bcategory\s*[:=]?\s*([a-z][a-z0-9_-]{0,31})\b/i);
    if (page && (Number(page[1]) < 1 || Number(page[1]) > 100000)) throw new RequestError("Choose a positive page number.");
    if (page) clean = clean.replace(page[0], "");
    if (category) clean = clean.replace(category[0], "");
    const target = [...targets][0];
    const user = [...users][0];
    clean = clean.replace(/\b(?:target|submission|thread)\s*[:=](?=\s|$)/gi, "")
        .replace(/^(?:editorpowers|mwa)\s+/i, "").replace(/\s+/g, " ").trim();
    const task = (action: Action, extras: Partial<Task> = {}): Task => {
        const result: Task = { action };
        if (target && rule(action).target) result.target = target;
        if (page) result.page = Number(page[1]);
        if (category) result.category = category[1].toUpperCase();
        if (["assign", "handoff", "stats"].includes(action)) {
            if (users.size > 1) throw new RequestError("Mention one person for this action.");
            if (user) result.user = user;
        }
        return Object.assign(result, extras);
    };
    return { clean, task, target, user };
}

function numeric(value: string, min: number, max: number): number {
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < min || n > max) throw new RequestError(`Choose a whole number between ${min} and ${max}.`);
    return n;
}

function issue(text: string): IssueKind | undefined {
    const explicit = text.match(/\bshow[:=](\w+)/)?.[1];
    if (explicit && Object.hasOwn(ISSUE_NAMES, explicit)) return explicit as IssueKind;
    if (/reported|reports?/.test(text)) return "report";
    if (/dead|broken links?/.test(text)) return "dead";
    return (Object.keys(ISSUE_NAMES) as IssueKind[]).find(key => text.includes(key));
}

/** Deterministic commands, including slash-style spelling. Action arguments come from the staff member. */
export function staffRequest(raw: string, guild: string): Task | null {
    const { clean, task, target, user } = parts(raw, guild);
    const text = clean.toLowerCase().replace(/^(?:(?:please )?(?:show|give|tell|list|get|check)(?: me)? |what(?:'s| is| are) )?(?:the )?/, "");
    const verb = text.replace(/^(?:what|which) (reviews|submissions) are /, "$1 ").replace(/^review\s+(?=queue|editor|capacity|workload|brief|digest|health|tidy|quiet)/, "").replace(/\bfilter[:=]/, "").trim();
    if (!clean && target) return task("status");
    if (!clean || /^(?:help|staff(?: help| tools)?|tools|commands|what can you (?:do|help with)|how (?:can|do) I use (?:you|this))$/i.test(clean)) return task("help");
    if (/^(?:brief|briefing|review brief|review summary|what needs (?:attention|review)|what should i (?:do|review)(?: next)?)$/.test(verb)) return task("brief");
    if (/^(?:editor |review |team )?(?:workloads?|load|availability|team workload)$/.test(verb)) return task("workload");
    if (/^(?:my |review |my review )?(?:capacity|limit)$/.test(verb)) return task("capacity");
    const limit = verb.match(/^(?:set )?(?:my |review |my review )?(?:capacity|limit)(?: limit)?(?:\s+to|[:=])?\s*[:=]?\s*(-?\d+)$/);
    if (limit) return task("limit", { value: numeric(limit[1], -1, 100) });
    if (/^(?:pause|stop) (?:my |new )?(?:new )?(?:assignments|reviews)$/.test(verb)) return task("limit", { value: 0 });
    if (/^(?:resume (?:my )?(?:assignments|reviews)|remove (?:my )?(?:capacity |review )?limit)$/.test(verb)) return task("limit", { value: -1 });
    if (/^(?:(?:all|open|the|review|my|my review|unassigned|assigned|never reviewed|pending) )?(?:queue|reviews?|submissions?|assignments?)(?: (?:assigned to me|assigned|unassigned|all|mine|never|never reviewed|for me|without an editor))?$/.test(verb) ||
        /^(?:assigned to me|on my plate|waiting (?:on|for) me|unassigned|my work|needs an editor)$/.test(verb)) {
        return task("queue", { filter: /unassigned|needs an editor|without an editor/.test(verb) ? "unassigned" :
            /never/.test(verb) ? "never" : /mine/.test(verb) ? "mine" : /assigned| me$|my |waiting/.test(verb) ? "assigned" : "all" });
    }
    const toggle = verb.replace(/^turn (on|off) (.+)$/, "$2 $1").replace(/^(enable|disable) (.+)$/, (_, v, field) => field + (v === "enable" ? " on" : " off"))
        .match(/^(?:my )?(?:weekly )?(digest|editor rotation|rotation|auto(?:matic)? assignment|dnc|do not contact)(?: mode:?)?\s*(on|off)$/);
    if (toggle) return task(toggle[1] === "digest" ? "digest" : /dnc|contact/.test(toggle[1]) ? "dnc" : "rotation", { on: toggle[2] === "on" });
    if (/^(?:(?:refresh|scan|check|run|run a) )?(?:archive )?(?:health|health scan|reports?|broken links?|untested designs|missing files|retests?|reported problems)(?: (?:show[:=]\w+|refresh[:=](?:true|false)))*$/.test(verb)) {
        const show = issue(verb);
        return task(/^(?:scan|refresh|run)|health scan|refresh[:=]true/.test(verb) ? "scan" : "health", show ? { issue: show } : {});
    }
    if (/^(?:tidy|tidiness|cleanup|cleanup suggestions|tidy suggestions)$/.test(verb)) return task("tidy");
    if (/^(?:guide review|guide proposals|review guide proposals|pending guides)$/.test(verb)) return task("proposals");
    if (/^(?:guide charter|charter|testing charter)$/.test(verb)) return task("charter");
    if (/^(?:guide run|run (?:the )?(?:testing )?guide(?: agent)?|refresh guides)$/.test(verb)) return task("mineGuides");
    const changeGuide = verb.match(/^guide (lock|unlock) (?:item:)?(g-[a-z0-9-]{1,40})$/);
    if (changeGuide) return task(changeGuide[1] === "lock" ? "guideLock" : "guideUnlock", { text: changeGuide[2] });
    const guide = verb.match(/^(?:testing )?guide(?: show)?(?: (?:for )?([a-z][a-z0-9_-]{0,31}))?$/);
    if (guide) return task("guide", guide[1] ? { category: guide[1].toUpperCase() } : {});
    if (/^(?:enabled |bot |server )?features(?: are enabled)?$/.test(verb)) return task("features");
    if (/^(?:server |bot |archive )?settings$/.test(verb)) return task("settings");
    if (/^(?:ai |token |agent )?(?:budget|spending|usage)$/.test(verb)) return task("budget");
    if (/^(?:(?:archive|server) )?(?:stats|statistics|getstats)(?: (?:for |user: ?)?@member)?$/.test(verb)) return task("stats");
    const lookup = clean.match(/^(?:show |get )?(search|find|look up|define|definition of|getpost|post|archive post)(?: (?:archive|the archive|for))?(?: for)? (?:code:|query:|term:)?\s*(.+)$/i);
    if (lookup) return task(/^def/i.test(lookup[1]) ? "define" : /post/i.test(lookup[1]) ? "post" : "search", { text: lookup[2].trim().slice(0, 400) });
    if (/^(?:[a-z][a-z_-]{0,12}\d{2,8})$/i.test(verb)) return task("post", { text: verb.toUpperCase() });

    // From here, the request must describe just one submission.
    const reason = clean.match(/\s+(?:because |reason\s*[:=]\s*|note\s*[:=]\s*|message\s*[:=]\s*|[—-] )(.+)$/i)?.[1]?.trim().slice(0, 300);
    const modifiers = reason ? { text: reason } : {};
    const local = verb.split(/\s+(?:because |reason\s*[:=]|note\s*[:=]|message\s*[:=]|[—-] )/)[0]
        .replace(/^editor action[:=]/, "").replace(/\beditor:\s*@member/, "@member")
        .replace(/\b(?:this|that|the|it|here|submission|thread|post|review)\b/g, " ")
        .replace(/\s+/g, " ").trim().replace(/^(?:on|in|for|of) | (?:for|on|in|of|from|to)$/g, "").trim();
    if (/^(?:status|next steps?|what next|progress|what needs doing|ready to publish|what.s missing|checklist|details)$/.test(local)) return task("status");
    if (/^(?:current |latest |read )?(?:draft|text)$/.test(local)) return task("draft");
    if (/^(?:original )?(?:source|sources|source links|evidence)$/.test(local)) return task("sources");
    if (/^(?:discussion|conversation|last messages|recent messages)$/.test(local)) return task("discussion");
    if (/^(?:selected )?(?:files|attachments|images)$/.test(local)) return task("files");
    if (/^(?:crea |testing |test )?(?:record|testing|test results|testing activity)$/.test(local)) return task("testing");
    if (/^(?:open )?(?:feedback|issues|questions)$/.test(local)) return task("feedback");
    if (/^(?:pending|pending edits|pending changes|suggestions)$/.test(local)) return task("pending");
    if (/^(?:editor|assigned editor|who(?:'s| is) (?:assigned|reviewing|working)|assignment|available editors)$/.test(local)) return task("editor");
    if (/^(?:claim|take|assign (?:to )?me|i.ll take|assign myself)$/.test(local)) return task("claim", modifiers);
    if (/^(?:release|unassign|give up|return to queue)$/.test(local)) return task("release", modifiers);
    if (/^assign(?: to)? (?:next|next available)(?: editor)?$/.test(local)) return task("assign", modifiers);
    if (/^(?:assign|reassign|hand off|handoff|transfer|pass)(?: to)?(?: @member| (?:next|next available)(?: editor)?)?$/.test(local)) {
        return task(local.startsWith("assign") ? "assign" : "handoff", modifiers);
    }
    if (/^(?:quiet|mute|quiet on|quiet mode:on)$/.test(local)) return task("quiet");
    if (/^(?:unquiet|unmute|quiet off|quiet mode:off)$/.test(local)) return task("unquiet");
    if (/^(?:hold|place on hold|put on hold)$/.test(local)) return task("hold", modifiers);
    if (/^(?:unhold|release hold|lift hold|remove hold)$/.test(local)) return task("unhold");
    if (/^(?:lock|unlock|reject|retract|unpublish)$/.test(local)) return task(local === "unpublish" ? "retract" : local as Action, modifiers);
    if (/^publish(?: (?:silently|silent(?::true)?))?$/.test(local)) return task("publish", { ...modifiers, silent: local.includes("silent") });
    if (/^(?:endorse|add my endorsement)$/.test(local)) return task("endorse");
    if (/^(?:unendorse|remove my endorsement)$/.test(local)) return task("unendorse");
    if (/^(?:clearendorsements|clear endorsements)$/.test(local)) return task("clear");
    if (/^(?:retry draft|retry extraction|retry first draft|retry initial draft)$/.test(local)) return task("retry");
    if (/^(?:crea publish|publish crea|crea publication|crea timelines|choose crea timelines)$/.test(local)) return task("creaReview");
    if (/^(?:crea )?(?:freeze|unfreeze)(?: (?:crea|testing|crea pool|pool|crea testing))?$/.test(local)) return task(local.includes("unfreeze") ? "unfreeze" : "freeze");
    const pool = local.match(/^(?:crea )?(?:adjust |set )?(?:testing )?pool (?:credits:\s*|by |to )?([+-]?\d+)(?: credits?)?$/);
    if (pool) return task("pool", { value: numeric(pool[1], -1000000, 1000000) });
    if (WRITES.test(clean) && (MULTI.test(clean) || /\b(?:delete|purge|wipe|ban|kick|grant)\b/i.test(clean))) {
        throw new RequestError("I can’t run a bulk or destructive request here. Use one explicit submission and review its preview.");
    }
    if (/^(?:suggest|propose|edit|rewrite|update|rename|tag|add|correct|fix|remove|change)\b/.test(verb) &&
        (target || /\b(?:author|co-?author|designer|tags?|draft|text|wording|description|title|submission|section)\b/.test(verb))) {
        return task("suggest", { text: raw.slice(0, 1500) });
    }
    if (user && WRITES.test(clean)) throw new RequestError("Name one submission and one action.");
    return null;
}

/** A model can suggest only a view or reversible change. It receives no execution tools or authority to pick an id. */
const SUGGESTION = z.object({
    view: z.enum(["help", "brief", "queue", "workload", "capacity", "health", "tidy", "guide", "proposals", "status",
        "editor", "draft", "files", "discussion", "feedback", "testing", "pending", "stats", "features", "claim", "assign", "handoff", "hold", "unhold", "suggest", "other"]),
    filter: z.enum(["all", "assigned", "mine", "unassigned", "never"]),
});

export async function interpret(holder: GuildHolder, raw: string): Promise<Task | null> {
    const request = staffRequest(raw, holder.getGuildId());
    if (request) return request;
    const { clean, task, user } = parts(raw, holder.getGuildId());
    if (WRITES.test(clean) || /\b(?:not|don't|never|revoke|cancel|stop|abort|tokens?|password|key|debug)\b/i.test(clean)) return null;
    const answer = await runAgent({
        holder, schema: SUGGESTION, chargeTo: "staffAssistant", estimate: 1800,
        instructions: "Classify a single staff request. Choose a view only when it matches one operation exactly. For requests about someone's review assignments use queue with assigned, for missing editors use unassigned. Suggest is a request to propose changes to the wording, tags or authors. Use other for ordinary questions, discussion, quoted commands, bulk actions or ambiguous instructions. Never invent a target or approve anything.",
        material: { request: clean.slice(0, 1200) },
    });
    if (!answer || answer.view === "other") return null;
    if (answer.view === "queue") return task("queue", { filter: answer.filter });
    if ((answer.view === "assign" || answer.view === "handoff") && !user) return null;
    if (answer.view === "suggest") return task("suggest", { text: raw.slice(0, 1500) });
    return task(answer.view);
}
