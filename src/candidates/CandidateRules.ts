import type { Candidate, CandidateKind, CandidateRelation } from "../submissions/SubmissionState.js";
import type { Attachment } from "../submissions/Attachment.js";
import { sessionFileText } from "../crea/SessionAttachment.js";
import { escapeDiscordString } from "../utils/StringUtils.js";

/**
 * The pure parts of file candidates (plans/CREA_LLAMABOT_DEVICE_TESTING_2026-12-17.md §11.6.3, decisions 30, 70, 71):
 * what kind a posted file is, its stable id, whether its name resembles a file the post already has, which of the
 * post's files it would replace, and the panel's line. Nothing here touches Discord or the disk.
 */

const SCHEMATIC_EXTENSIONS = ["litematic", "schem", "schematic", "nbt"];
const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp"];
const VIDEO_EXTENSIONS = ["mp4", "webm", "mov"];

/** The lowercase extension of a file name, without the dot ("" when it has none). */
export function extensionOf(name: string): string {
    const dot = name.lastIndexOf(".");
    if (dot <= 0 || dot === name.length - 1) return "";
    return name.slice(dot + 1).toLowerCase();
}

/**
 * What kind of file it is, by its name first (Discord often gives schematics no content type, or a generic one), then
 * by its content type for images and videos named without a known extension.
 */
export function candidateKind(name: string, contentType: string | null | undefined): CandidateKind {
    const ext = extensionOf(name);
    if (SCHEMATIC_EXTENSIONS.includes(ext)) return "schematic";
    if (ext === "zip") return "zip";
    if (ext === "mcworld") return "world";
    if (IMAGE_EXTENSIONS.includes(ext)) return "image";
    if (VIDEO_EXTENSIONS.includes(ext)) return "video";
    const type = (contentType ?? "").toLowerCase();
    if (type.startsWith("image/")) return "image";
    if (type.startsWith("video/") || type === "youtube" || type === "bilibili") return "video";
    return "other";
}

/** A candidate's stable id: the message and the attachment it came from. */
export function candidateId(messageId: string, attachmentId: string): string {
    return `${messageId}:${attachmentId}`;
}

/** The message and attachment ids of a candidate id, or null for an id this module never made. */
export function parseCandidateId(id: string): { messageId: string; attachmentId: string } | null {
    const colon = id.indexOf(":");
    if (colon <= 0 || colon === id.length - 1) return null;
    return { messageId: id.slice(0, colon), attachmentId: id.slice(colon + 1) };
}

/** Words that say which copy a file is, not what it is ("sorter_v4_fixed" is still the sorter). */
const COPY_WORDS = new Set(["v", "ver", "version", "rev", "final", "new", "newer", "fixed", "fix", "updated", "update", "copy", "old", "latest", "edit", "edited"]);

/**
 * The words that name what a file is: lowercase, without its extension, a "(1)" copy suffix, version tokens ("v4",
 * "r2", "2") and copy words ("fixed", "final").
 */
export function nameWords(name: string): string[] {
    let base = name.toLowerCase();
    const ext = extensionOf(base);
    if (ext) base = base.slice(0, base.length - ext.length - 1);
    base = base.replace(/\s*\(\d+\)\s*$/, "");
    const words = base.split(/[^a-z0-9]+/).filter(word => word.length > 0);
    const kept: string[] = [];
    for (const word of words) {
        if (/^(v|r|rev|ver)?\d+$/.test(word)) continue;
        if (COPY_WORDS.has(word)) continue;
        // "sorterv4" names the sorter.
        const glued = word.match(/^([a-z]{3,})v\d+$/);
        kept.push(glued ? glued[1] : word);
    }
    return kept;
}

/**
 * Whether two file names likely name the same design: the same words once versions and copy words are dropped, one
 * name inside the other (at least four letters of it), or at least half their words shared.
 */
export function namesResemble(a: string, b: string): boolean {
    const wordsA = nameWords(a);
    const wordsB = nameWords(b);
    if (wordsA.length === 0 || wordsB.length === 0) return false;
    const joinedA = wordsA.join("");
    const joinedB = wordsB.join("");
    if (joinedA === joinedB) return true;
    const [shorter, longer] = joinedA.length <= joinedB.length ? [joinedA, joinedB] : [joinedB, joinedA];
    if (shorter.length >= 4 && longer.includes(shorter)) return true;
    const setA = new Set(wordsA);
    const setB = new Set(wordsB);
    let shared = 0;
    for (const word of setA) if (setB.has(word)) shared++;
    const union = new Set([...setA, ...setB]).size;
    return shared / union >= 0.5;
}

/** A file the post has now, as far as candidates need it. */
export type PostFile = Pick<Attachment, "id" | "name" | "contentType" | "creaSessions" | "wdl">;

export function postFileKind(file: PostFile): CandidateKind {
    if (file.creaSessions?.length) return "crea";
    if (file.wdl) return "world";
    return candidateKind(file.name, file.contentType);
}

export function zipSummary(file: Attachment): string {
    if (file.creaSessions?.length) return sessionFileText(file, true);
    if (file.wdl) return file.wdl.version ? `World download · MC ${file.wdl.version}` : "World download · version unavailable";
    return "ZIP archive";
}

/**
 * How a posted file relates to the post, as far as its name tells: an update when someone who may edit posts a file of
 * the same kind whose name resembles one the post has; otherwise unknown (the agent may say more later).
 */
export function guessRelation(fromEditor: boolean, kind: CandidateKind, name: string, current: readonly PostFile[]): CandidateRelation {
    if (!fromEditor || kind === "zip") return "unknown";
    const update = current.some(file => postFileKind(file) === kind && namesResemble(file.name, name));
    return update ? "update" : "unknown";
}

/** Whether the candidate goes to the post's images (else to its other attachments). */
export function goesToImages(kind: CandidateKind): boolean {
    return kind === "image";
}

/**
 * The post's files a candidate could replace: those of its kind, the ones whose names resemble it first (decision 70:
 * Replace is the default, so the likeliest target comes first). Empty when the post has none of its kind.
 */
export function replaceTargets<T extends PostFile>(kind: CandidateKind, name: string, current: readonly T[]): T[] {
    if (kind === "zip") return []; // Unknown contents cannot replace a world or a saved session.
    const sameKind = current.filter(file => postFileKind(file) === kind);
    const resembling = sameKind.filter(file => namesResemble(file.name, name));
    return [...resembling, ...sameKind.filter(file => !resembling.includes(file))];
}

/**
 * The post's list with the item put in: in the replaced file's place, or at the end when nothing is replaced. Null when
 * the item is in the list already, or the file to replace is not.
 */
export function adoptIntoList<T extends { id: string }>(list: readonly T[], item: T, replaceId: string | null): { list: T[]; replaced: T | null } | null {
    if (list.some(existing => existing.id === item.id)) return null;
    if (replaceId === null) return { list: [...list, item], replaced: null };
    const index = list.findIndex(existing => existing.id === replaceId);
    if (index === -1) return null;
    const next = [...list];
    const [replaced] = next.splice(index, 1, item);
    return { list: next, replaced };
}

/** The open candidates, newest first. */
export function openCandidates(candidates: readonly Candidate[]): Candidate[] {
    return candidates.filter(candidate => candidate.state === "open").sort((a, b) => b.at - a.at);
}

/** Compares two snowflakes by time; a malformed id compares as unknown (null). */
function snowflakeBefore(a: string, b: string): boolean | null {
    if (!/^\d+$/.test(a) || !/^\d+$/.test(b)) return null;
    return BigInt(a) < BigInt(b);
}

/**
 * The number of the last revision made before a message (revision ids are snowflakes: message ids before §16.7, new
 * snowflakes after), counting from 1 in list order; 0 when the message came before every revision.
 */
export function revisionBefore(revisionIds: readonly string[], messageId: string): number {
    let number = 0;
    revisionIds.forEach((id, index) => {
        if (snowflakeBefore(id, messageId) === true) number = index + 1;
    });
    return number;
}

/** "Bob: sorter_v4.litematic (suggestion)", for the panel and the list. */
export function candidateLabel(candidate: Candidate): string {
    const who = escapeDiscordString(candidate.authorName);
    const what = escapeDiscordString(candidate.name);
    const summary = candidate.summary ? ` · ${cutText(candidate.summary, 130)}` : "";
    return `${who}: ${what}${candidate.fromEditor ? "" : " (suggestion)"}${summary}`;
}

/**
 * The panel's line: "2 files posted since rev 3 · Bob: sorter_v4.litematic (suggestion) · …", naming at most `max`.
 * `sinceRev` is the revision before the oldest open candidate (0: none, then the line says "in the thread").
 */
export function candidatesLine(open: readonly Candidate[], sinceRev: number, max: number = 3): string {
    const count = `${open.length} file${open.length === 1 ? "" : "s"} posted ${sinceRev > 0 ? `since rev ${sinceRev}` : "in the thread"}`;
    const named = open.slice(0, max).map(candidateLabel);
    const more = open.length > max ? [`and ${open.length - max} more`] : [];
    return [count, ...named, ...more].join(" · ");
}

/** The text a file was posted with, on one line and cut short. */
export function cutText(text: string, max: number): string {
    const flat = text.replace(/\s+/g, " ").trim();
    return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

/** The candidate marked as decided by a person. */
export function decided(candidate: Candidate, state: "adopted" | "dismissed", by: string, at: number, replaced?: string): Candidate {
    const next: Candidate = { ...candidate, state, decidedBy: by, decidedAt: at };
    if (replaced !== undefined) next.replaced = replaced;
    return next;
}
