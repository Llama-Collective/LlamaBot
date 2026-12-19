import { codec, bare } from "../components/CustomIds.js";

/**
 * Custom ids of the posted-files list (prefix `c-`, plan §16.7). Each action carries where the list it came from was
 * showing ("a<page>": every open file, that page; "m<message id>": one message's files, from the LlamaBot… menu), so
 * the list is redrawn in place after it. Candidate ids are `<message id>:<attachment id>`; whole ids stay under 100.
 */

export type CandidatesWhere = { readonly page: number } | { readonly messageId: string; readonly offset?: number };
export type UploadChoice = { messageId: string; action: "review" | "skip" };

export function writeWhere(where: CandidatesWhere): string {
    return "page" in where ? `a${where.page}` : `m${where.messageId}${where.offset ? "." + where.offset : ""}`;
}

export function readWhere(text: string | undefined): CandidatesWhere | null {
    if (!text) return null;
    if (/^a\d{1,8}$/.test(text)) return { page: Number(text.slice(1)) };
    const one = /^m(\d{1,20})(?:\.(\d{1,2}))?$/.exec(text);
    if (one) return one[2] ? { messageId: one[1], offset: Number(one[2]) } : { messageId: one[1] };
    return null;
}

export type CandidateAction = { where: CandidatesWhere; candidateId: string };

/** Replacing: the file to replace, or "" to ask which one. */
export type CandidateReplace = CandidateAction & { target: string };

const action = (id: string) => codec<CandidateAction>(id,
    value => [writeWhere(value.where), value.candidateId],
    args => {
        const where = readWhere(args[0]);
        return where && args[1] ? { where, candidateId: args[1] } : null;
    });

export const CandidateIds = {
    prompt: codec<UploadChoice>("c-upload", ({messageId, action}) => [messageId, action], ([messageId, action, ...rest]) =>
        !rest.length && /^\d{1,20}$/.test(messageId) && (action === "review" || action === "skip") ? {messageId, action} : null),
    /** The panel's Posted files button. */
    list: bare("c-list"),
    page: codec<CandidatesWhere>("c-page", where => [writeWhere(where)], args => readWhere(args[0])),
    replace: codec<CandidateReplace>("c-rep",
        value => [writeWhere(value.where), value.candidateId, value.target],
        args => {
            const where = readWhere(args[0]);
            return where && args[1] ? { where, candidateId: args[1], target: args[2] ?? "" } : null;
        }),
    /** The select of which file to replace, when the post has several of the kind. */
    pick: action("c-pick"),
    add: action("c-add"),
    dismiss: action("c-dis"),
    compare: codec<string>("c-cmp", candidateId => [candidateId], args => args[0] || null),
};
