import { createHash } from "node:crypto";
import type { Message } from "discord.js";
import { messageFiles } from "../candidates/CandidateCapture.js";
import { discussionText, modelText } from "../guild/ChatText.js";
import { discordAttachmentLink } from "../utils/attachments/AttachmentKinds.js";
import type { AgentContext } from "./AgentContext.js";
import { RequestError } from "./Actions.js";
import { inScope, lists, mentionsUploads, selectedFiles, uploadRequest, type UploadScope } from "./EditUploads.js";
import { messageLinks } from "./Requests.js";
import type { Target } from "./Target.js";

/** Keep only a fingerprint of the source, never the discussion or expiring download URLs. */
export type UpdateSource = { id: string; version: string };
export type DraftUpdate = { instruction: string; source?: UpdateSource };

const choose = "Reply to the design update or link one message from this submission and tell me what to change.";
const unavailable = "The source update changed or is no longer available. " + choose;
const snowflake = /^\d{17,20}$/;

function visibleUploads(message: Message) {
    if (!message.attachments?.size) return [];
    return messageFiles(message).flatMap(file => {
        const raw = message.attachments.get(file.id);
        if (!raw || raw.spoiler || /^SPOILER_/i.test(file.name) || !discordAttachmentLink(file.url) || /\.exe$/i.test(file.name)) return [];
        // Avoid treating the author’s entire message as an attachment caption.
        return [{ ...file, description: modelText((raw.description ?? "").replace(/\|\|.*?(?:\|\||$)/gs, "[spoiler]"), 300) }];
    });
}

async function sourceMessage(target: Target, id: string) {
    const { channel, submission } = target;
    const message = await channel.messages.fetch({ message: id, force: true, cache: false }).catch(() => null);
    if (!message || message.id !== id || message.channelId !== submission.getId() ||
        message.guildId !== submission.getGuildHolder().getGuildId()) throw new RequestError(unavailable);
    const text = discussionText(message)?.trim();
    if (text === undefined) throw new RequestError(unavailable);
    const uploads = visibleUploads(message);
    if (!text && !uploads.length) throw new RequestError(unavailable);
    const files = uploads.map(file => [file.id, file.name, file.contentType, file.size, file.description]);
    const version = createHash("sha256").update(JSON.stringify([message.author.id, message.editedTimestamp, text, files])).digest("hex");
    return { text, uploads, version };
}

/** Check twice, once when preparing the review, and again after slow model or file processing. */
export async function updateEvidence(target: Target, source: UpdateSource | undefined) {
    if (!source) return;
    const current = await sourceMessage(target, source.id);
    if (current.version !== source.version) throw new RequestError(unavailable);
    return current;
}

const agreement = /^(?:yes|yeah|yep|correct|right|exactly|please do|go ahead|do it|that(?:'s| is) (?:correct|right))(?:[\s,.!]+(?:please(?: do)?|go ahead|do it|that(?:'s| is) (?:correct|right)|correct|exactly))*[\s.!]*$/i;
const generic = /^(?:please )?(?:update|edit|revise) (?:the |this )?(?:post|draft|submission)(?: from (?:this|that)(?: message| update)?)?[.!]?$/i;
export function simpleUpdate(text: string) { return generic.test(text.trim()); }
const updates = (text: string) => messageLinks(text).filter(link => link.channel !== link.id);

/** A follow-up may outlive the bot's short-lived memory. Use only a single unambiguous,
 * unselected batch posted after the existing uploads. Do not guess between updates. */
async function recentUpload(target: Target, boundary: string, scope: UploadScope) {
    const { channel, submission } = target;
    const current = lists.flatMap(list => selectedFiles(submission, list)).filter(file => inScope(file, scope));
    const oldest = Math.max(0, ...current.map(file => file.timestamp || 0));
    const recent = await channel.messages.fetch({ limit: 50, before: boundary, cache: false }).catch(() => null);
    if (!recent) throw new RequestError(choose);
    const matches = [...recent.values()].filter(message => message.id !== channel.id && message.channelId === channel.id &&
        message.guildId === submission.getGuildHolder().getGuildId() && snowflake.test(message.id) && BigInt(message.id) < BigInt(boundary) &&
        message.createdTimestamp >= oldest && discussionText(message) !== undefined &&
        visibleUploads(message).some(file => inScope(file, scope) && !current.some(old => old.id === file.id)));
    if (matches.length > 1) throw new RequestError("I found several uploads. " + choose);
    return matches[0]?.id;
}

/** Editor links and direct replies take priority over inferred citations. */
export async function draftUpdate(ctx: AgentContext, target: Target, note?: string | null): Promise<DraftUpdate | undefined> {
    const { body, prior, origin, cutoff, holder } = ctx.input;
    const agrees = agreement.test(body.trim().replaceAll("’", "'"));
    const previous = agrees && prior?.clarification ? prior.turns.at(-1) : undefined;
    if (agrees && !previous) throw new RequestError(choose);

    const explicit = updates(body);
    const earlier = previous ? updates(previous.answer) : [];
    const cited = updates(note ?? "");
    const reply = origin?.reference;
    const channel = target.channel.id;
    const guild = holder.getGuildId();
    const boundary = origin?.id ?? cutoff;
    const files = uploadRequest(body);
    const attached = origin?.channelId === channel && !!origin.attachments?.size;
    const ids = new Set<string>();
    if (!explicit.length && attached) {
        ids.add(origin!.id);
    } else if (!explicit.length && reply?.messageId && reply.messageId !== prior?.prompt && origin?.channelId === channel &&
        (!reply.channelId || reply.channelId === channel) && (!reply.guildId || reply.guildId === guild) &&
        (mentionsUploads(body) || /\b(?:update|revise|rewrite|edit|reflect|incorporate|correct|credit|change|design)\b/i.test(body))) {
        ids.add(reply.messageId);
    } else if (!explicit.length && files && prior?.update?.target === channel && /\b(?:also|too|as well)\b/i.test(body)) {
        await updateEvidence(target, prior.update.source);
        return { instruction: body, source: prior.update.source };
    } else {
        const selected = explicit.length ? explicit : earlier.length ? earlier : cited;
        for (const link of selected) {
            if (link.guild !== guild || link.channel !== channel) throw new RequestError(choose);
            if (!explicit.length && !ctx.messages.has(link.id) && !(previous && prior?.clarification?.sources.includes(link.id)) &&
                !(prior?.update?.target === channel && prior.update.source.id === link.id)) throw new RequestError(choose);
            ids.add(link.id);
        }
    }
    if (ids.size > 1) throw new RequestError(choose);
    let id: string | undefined = [...ids][0];
    if (!id && boundary && snowflake.test(boundary) && (files || generic.test(body.trim()))) {
        id = await recentUpload(target, boundary, files?.scope ?? "both");
    }
    if (!id) {
        if (files && !lists.some(list => selectedFiles(target.submission, list).length))
            throw new RequestError("Upload a file or image in this submission and reply to it with your request.");
        if (generic.test(body.trim()) || files) throw new RequestError(choose);
        if (!previous) return;
        if (!note?.trim()) throw new RequestError(choose);
        return { instruction: modelText(note.trim(), 1000) };
    }
    if (!boundary || !snowflake.test(id) || !snowflake.test(boundary) ||
        (BigInt(id) >= BigInt(boundary) && !(attached && id === origin?.id))) throw new RequestError(choose);
    const { version } = await sourceMessage(target, id);
    const request = modelText(previous?.request ?? body, 1500)
        .replace(/<?https:\/\/(?:[\w-]+\.)?discord(?:app)?\.com\/channels\/\d+\/\d+\/\d+>?/gi, "").trim();
    return { instruction: request || "Update the submission from this design change.", source: { id, version } };
}
