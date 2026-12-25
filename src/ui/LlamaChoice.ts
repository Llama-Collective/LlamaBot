import type { Pose } from "./Llama.js";

/** Keep an identifiable set of props for each job. A rejection and a retraction
 * each have a single, unambiguous expression. */
export const llamaPoses = {
    hello: ["hello", "wave", "wheat"],
    curious: ["curious", "portrait", "quill"],
    channel: ["signpost", "compass"],
    tags: ["tags", "labels"],
    images: ["camera", "photo"],
    attachments: ["blueprint", "disk"],
    files: ["files", "download"],
    uploads: ["paperclip", "package"],
    draft: ["draft", "notebook", "typewriter"],
    tools: ["toolbox", "measure", "ruler"],
    suggestions: ["bulb", "sticky"],
    review: ["review", "inspector", "proofreader", "monocle"],
    board: ["board", "pins", "ledger"],
    overdue: ["bell", "alarm"],
    clear: ["chalk", "shades"],
    queue: ["queue", "inbox"],
    assignment: ["assignment", "roster", "passcard"],
    workload: ["bars", "scales"],
    feedback: ["feedback", "headphones", "reply", "mail"],
    resolved: ["resolved", "sent"],
    settings: ["settings", "sliders", "gear", "screwdriver"],
    monitor: ["monitor", "terminal"],
    brief: ["brief", "newspaper", "sunrise"],
    ready: ["ready", "check", "seal"],
    source: ["map", "binoculars"],
    collect: ["collect", "hopper", "parcel"],
    testing: ["testing", "flask", "lever", "torch", "scope"],
    findings: ["testPass", "testFail", "testMixed"],
    done: ["done", "trophy", "medal"],
    rest: ["rest", "pillow", "tea"],
    working: ["working", "helmet", "piston"],
    hold: ["hold", "pauseflag"],
    locked: ["locked", "padlock"],
    guide: ["guide", "scroll", "bookmark"],
    rejected: ["rejected"],
    retracted: ["retracted"],
} as const satisfies Record<string, readonly [Pose, ...Pose[]]>;

export type LlamaTheme = keyof typeof llamaPoses;

/** Stable on redraw and restart, including when the message's Discord URL has expired. */
export function pinnedPose(theme: LlamaTheme, key: string, offset = 0): Pose {
    const choices = llamaPoses[theme];
    let hash = 0;
    for (let i = 0; i < key.length; i++) hash = (Math.imul(hash, 31) + key.charCodeAt(i)) >>> 0;
    return choices[(hash + offset) % choices.length];
}

/** One rotation per person and screen, with no stored preferences or disk writes.
 * Remember the exact request weakly so a late credit lookup keeps the first image. */
export type Visit = { readonly user: { readonly id: string } } | { readonly author: { readonly id: string } } | string;
const visits = new WeakMap<object, Map<LlamaTheme, Pose>>();
const turns = new Map<string, number>();
const MAX_TURNS = 2048;

export function nextPose(theme: LlamaTheme, visit: Visit = ""): Pose {
    const choices = llamaPoses[theme];
    if (choices.length === 1) return choices[0];
    const request = typeof visit === "string" ? undefined : visit;
    const drawn = request && visits.get(request);
    const previous = drawn?.get(theme);
    if (previous) return previous;
    const viewer = typeof visit === "string" ? visit : "user" in visit ? visit.user.id : visit.author.id;
    const key = theme + "/" + viewer;
    const turn = turns.get(key) ?? 0;
    const pose = pinnedPose(theme, viewer, turn);
    turns.delete(key);
    if (turns.size >= MAX_TURNS) turns.delete(turns.keys().next().value!);
    turns.set(key, (turn + 1) % choices.length);
    if (request) {
        const current = drawn ?? new Map<LlamaTheme, Pose>();
        current.set(theme, pose);
        if (!drawn) visits.set(request, current);
    }
    return pose;
}
