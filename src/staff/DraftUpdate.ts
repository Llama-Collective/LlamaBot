import { createHash } from "node:crypto";
import { discussionText, modelText } from "../guild/ChatText.js";
import type { AgentContext } from "./AgentContext.js";
import { RequestError } from "./Actions.js";
import { messageLinks } from "./Requests.js";
import type { Target } from "./Target.js";

/** Only the instruction the editor sees and a reference to one message travel with the preview. */
export type DraftUpdate = {
    instruction: string;
    source?: { id: string; version: string };
};

const choose = "Reply to the design update or link one message from this submission and tell me what to change.";
const unavailable = "The source update changed or is no longer available. " + choose;

async function sourceMessage(target: Target, id: string) {
    const { channel, submission } = target;
    const message = await channel.messages.fetch({ message: id, force: true, cache: false }).catch(() => null);
    if (!message || message.id !== id || message.channelId !== submission.getId() ||
        message.guildId !== submission.getGuildHolder().getGuildId()) throw new RequestError(unavailable);
    const text = discussionText(message)?.trim();
    if (!text) throw new RequestError(unavailable);
    const version = createHash("sha256").update(JSON.stringify([message.author.id, message.editedTimestamp, text])).digest("hex");
    return { text, version };
}

/** Read the exact source again before generation and before storing a proposal. */
export async function updateEvidence(target: Target, source: DraftUpdate["source"]) {
    if (!source) return;
    const current = await sourceMessage(target, source.id);
    if (current.version !== source.version) throw new RequestError(unavailable);
    return current.text;
}

const agreement = /^(?:yes|yeah|yep|correct|right|exactly|please do|go ahead|do it|that(?:'s| is) (?:correct|right))(?:[\s,.!]+(?:please(?: do)?|go ahead|do it|that(?:'s| is) (?:correct|right)|correct|exactly))*[\s.!]*$/i;
const editRequest = /\b(?:update|revise|rewrite|edit|reflect|incorporate|correct|change|design)\b/i;
const generic = /^(?:please )?(?:update|edit|revise) (?:the |this )?(?:post|draft)(?: from (?:this|that)(?: message| update)?)?[.!]?$/i;

// Discord forum starter links usually identify the submission, not a later design update.
const updates = (text: string) => messageLinks(text).filter(link => link.channel !== link.id);

/** Bind a clarification to its question, and prefer an editor's explicit link or reply
 * over a citation inferred by the model. Standalone requests still use the typed parser. */
export async function draftUpdate(ctx: AgentContext, target: Target, note?: string | null): Promise<DraftUpdate | undefined> {
    const { body, prior, origin, cutoff, holder } = ctx.input;
    const agrees = agreement.test(body.trim().replaceAll("’", "'"));
    const previous = agrees && prior?.clarification ? prior.turns.at(-1) : undefined;
    if (agrees && !previous) throw new RequestError(choose);
    if (!previous && /\b(?:co[- ]?authors?|authors?|credits?|tags?|category|move to)\b/i.test(body)) return;

    const explicit = updates(body);
    const earlier = previous ? updates(previous.answer) : [];
    const cited = updates(note ?? "");
    const reply = origin?.reference;
    const channel = target.channel.id;
    const guild = holder.getGuildId();
    const ids = new Set<string>();
    if (!explicit.length && reply?.messageId && reply.messageId !== prior?.prompt && origin?.channelId === channel &&
        (!reply.channelId || reply.channelId === channel) && (!reply.guildId || reply.guildId === guild) &&
        editRequest.test(body)) {
        ids.add(reply.messageId);
    } else {
        const selected = explicit.length ? explicit : earlier.length ? earlier : cited;
        for (const link of selected) {
            if (link.guild !== guild || link.channel !== channel) throw new RequestError(choose);
            if (!explicit.length && !ctx.messages.has(link.id) && !(previous && prior?.clarification?.sources.includes(link.id))) {
                throw new RequestError(choose);
            }
            ids.add(link.id);
        }
    }
    if (ids.size > 1) throw new RequestError(choose);
    const [id] = ids;
    if (!id) {
        if (generic.test(body.trim())) throw new RequestError(choose);
        if (!previous) return;
        if (!note?.trim()) throw new RequestError(choose);
        return { instruction: modelText(note.trim(), 1000) };
    }
    const boundary = origin?.id ?? cutoff;
    if (!boundary || !/^\d{17,20}$/.test(id) || !/^\d{17,20}$/.test(boundary) || BigInt(id) >= BigInt(boundary)) {
        throw new RequestError(choose);
    }
    const { version } = await sourceMessage(target, id);
    const request = modelText(previous?.request ?? body, 1000).replace(/<?https?:\/\/\S+/gi, "").trim();
    return {
        instruction: !request || generic.test(request) ? "Update the draft to reflect the linked design change." : request,
        source: { id, version },
    };
}
