import { namesResemble, postFileKind, replaceTargets } from "../candidates/CandidateRules.js";
import { selectionLimit, type Attachment, type BaseAttachment } from "../submissions/Attachment.js";
import type { Submission } from "../submissions/Submission.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import { isAttachmentImage, isAttachmentLitematic, isAttachmentSchematic } from "../utils/attachments/AttachmentKinds.js";
import { editedFileName, splitFileName } from "../utils/attachments/FileNames.js";
import { fileLeaf } from "../utils/SafePath.js";
import { RequestError } from "./Actions.js";

export const lists = ["attachments", "images"] as const;
export type List = typeof lists[number];
export type UploadScope = List | "schematics" | "both";
export type FileChoice = Pick<BaseAttachment, "id" | "name" | "description">;
export type FileChanges = Partial<Record<List, FileChoice[]>>;

const imageWords = /\b(?:images?|renders?|screenshots?|pictures?|photos?)\b/i;
const fileWords = /\b(?:attachments?|files?|downloads?|schematics?|litematics?|wdls?)\b/i;
const schematics = /\b(?:schematics?|litematics?)\b/i;
const action = /^(?:please[ ,]+)?(?:also )?(update|replace|refresh|swap|change|use|add|include)(?: (?:the|these|those|its|my|our|new|latest|uploaded|attached|old|all))* ((?:(?:images?|renders?|screenshots?|pictures?|photos?|attachments?|files?|downloads?|schematics?|litematics?|wdls?)(?:\s*(?:,|and|&|\+|\/)\s*)?)+)(?: (?:as well|too|also|please|from (?:here|this|the update|this message)))?[.!]?$/i;

/** A short follow-up can be answered even without a second model call. */
export function uploadRequest(input: string) {
    const text = input.replace(/<?https:\/\/(?:[\w-]+\.)?discord(?:app)?\.com\/channels\/\d+\/\d+\/\d+>?/gi, "").trim();
    const hit = action.exec(text);
    if (!hit) return;
    const nouns = hit[2];
    const scope: UploadScope = imageWords.test(nouns) ? fileWords.test(nouns) ? "both" : "images" :
        schematics.test(nouns) ? "schematics" : /\b(?:files?|uploads?)\b/i.test(nouns) && !/\bonly\b/i.test(input) ? "both" : "attachments";
    return { scope, add: /^(add|include)$/i.test(hit[1]) };
}

export function mentionsUploads(text: string) {
    return imageWords.test(text) || fileWords.test(text) || /\b(?:captions?|filenames?|uploads?)\b|\.(?:litematic|schem|schematic|nbt|png|jpe?g|webp|zip)\b/i.test(text);
}

export function renameUpload(original: string, name: string) {
    const { ext } = splitFileName(original);
    const lower = name.toLowerCase();
    const base = ext && lower.endsWith("." + ext.toLowerCase()) ? name.slice(0, -ext.length - 1) : name;
    if (!base.trim() || base.length > 100 || /[/\\\p{Cc}<>:\x60]|\u202e|^spoiler_/iu.test(base))
        throw new RequestError("Use a plain filename of up to 100 characters, keeping the extension.");
    try { return fileLeaf(editedFileName(original, base.trim())); }
    catch { throw new RequestError("I couldn’t use that filename. Keep the existing file extension."); }
}

export function selectedFiles(submission: Submission, list: List): readonly Attachment[] {
    const config = submission.getConfigManager();
    return (list === "images" ? config.getConfig(C.IMAGES) : config.getConfig(C.ATTACHMENTS)) ?? [];
}

export function inScope(file: Attachment, scope: UploadScope): boolean {
    if (scope === "both") return true;
    if (scope === "schematics") return isAttachmentLitematic(file) || isAttachmentSchematic(file);
    return isAttachmentImage(file) === (scope === "images");
}

export function fileChoice({ id, name, description }: Attachment): FileChoice {
    return { id, name, description: description || "" };
}

export function fileOptions(submission: Submission, list: List, uploads: readonly Attachment[]): FileChoice[] {
    const saved = selectedFiles(submission, list);
    return [...saved, ...uploads.filter(file => inScope(file, list) && !saved.some(old => old.id === file.id))].map(fileChoice);
}

/** A selection can only contain real, unique options from the matching list. */
export function chooseFiles(list: List, options: readonly FileChoice[], ids: readonly string[]) {
    const max = selectionLimit(list === "images");
    if (ids.length > max) throw new RequestError("Choose at most " + max + " " + list + ".");
    if (new Set(ids).size !== ids.length) throw new RequestError("Choose each file just once.");
    return ids.map(id => {
        const match = options.find(item => item.id === id);
        if (!match) throw new RequestError("The available uploads changed. Ask again with a link to the update.");
        return match;
    });
}

// A size prefix can change between versions. Do not use a shared extension alone as evidence.
function related(old: Attachment, file: Attachment) {
    const kind = postFileKind(file);
    if (kind === "other" || kind === "zip") return false;
    const stripSize = (s: string) => s.replace(/^\d+(?:x\d+)*/i, "");
    return namesResemble(old.name, file.name) ||
        (kind === "schematic" && namesResemble(stripSize(old.name), stripSize(file.name)));
}

/** Replace only an unambiguous earlier version. Compare with the original list, so a
 * second new render never replaces the first. Preserve unrelated files and their order. */
export function proposeFiles(current: readonly Attachment[], incoming: readonly Attachment[], add: boolean): FileChoice[] {
    const next = current.map(fileChoice);
    const replaced = new Set<string>();
    for (const file of incoming) {
        if (next.some(item => item.id === file.id)) continue;
        const targets = add ? [] : replaceTargets(postFileKind(file), file.name, current)
            .filter(old => !replaced.has(old.id) && !incoming.some(item => item.id === old.id) && related(old, file));
        const exact = targets.filter(old => old.name.toLowerCase() === file.name.toLowerCase());
        const target = exact.length === 1 ? exact[0] : targets.length === 1 ? targets[0] : null;
        if (target) {
            replaced.add(target.id);
            next[next.findIndex(item => item.id === target.id)] = fileChoice(file);
        } else next.push(fileChoice(file));
    }
    return next;
}

export function proposeUploads(submission: Submission, uploads: readonly Attachment[], scope: UploadScope, add: boolean): FileChanges {
    const changes: FileChanges = {};
    for (const list of lists) {
        const incoming = uploads.filter(file => inScope(file, list) && inScope(file, scope));
        if (!incoming.length) continue;
        const current = selectedFiles(submission, list);
        const next = proposeFiles(current, incoming, add);
        if (next.length > selectionLimit(list === "images"))
            throw new RequestError("There are too many " + list + " to include without dropping other files. Specify which to replace or choose them under **More → Files**.");
        if (next.some((item, i) => item.id !== current[i]?.id)) changes[list] = next;
    }
    return changes;
}

/** Recover the actual Discord upload (with a freshly fetched URL) only at apply time. */
export function materializeFiles(submission: Submission, list: List, uploads: readonly Attachment[], choices: readonly FileChoice[]) {
    const current = selectedFiles(submission, list);
    chooseFiles(list, fileOptions(submission, list, uploads), choices.map(item => item.id));
    return choices.map(choice => {
        const selected = current.find(item => item.id === choice.id) ?? uploads.find(item => item.id === choice.id);
        if (!selected) throw new RequestError("A selected file changed. Ask again.");
        const name = selected.name === choice.name ? choice.name : renameUpload(selected.name, choice.name);
        if (name !== choice.name) throw new RequestError("A selected filename changed. Ask again.");
        return { ...selected, name, description: choice.description };
    });
}
