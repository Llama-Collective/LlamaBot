import { validateEditAnswer } from "../agent/AgentRules.js";
import type { Submission } from "../submissions/Submission.js";
import { modelText } from "../guild/ChatText.js";
import { RequestError } from "./Actions.js";

/** A literal short rewrite from the staff assistant. */
export type Wording = { before: string; after: string };

export async function wordingChange(submission: Submission, wording: Wording) {
    const manager = submission.getRevisionsManager();
    const ref = manager.getCurrentRevision();
    const draft = ref && (await manager.getRevisionById(ref.id));
    if (!draft) throw new RequestError("This submission has no current draft.");
    const { before, after } = wording;
    for (const value of [before, after]) {
        if (
            !value.trim() ||
            value.length > 650 ||
            value !== value.trim() ||
            value !== modelText(value) ||
            /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\x60]|<[@#]|@(?:here|everyone)|https?:\/\//i.test(value)
        ) {
            throw new RequestError("Choose a short passage of plain text, or use **More → Edit text**.");
        }
    }
    const matches = Object.entries(draft.records).flatMap(([key, value]) => {
        const entries = typeof value === "string" ? [value] : value;
        return entries.flatMap((text, index) => typeof text === "string" && text.includes(before) ? [{ key, index, text }] : []);
    });
    if (matches.length !== 1 || matches[0].text.indexOf(before) !== matches[0].text.lastIndexOf(before)) {
        throw new RequestError("I couldn’t match that passage once in the current draft. Quote the sentence you want to change.");
    }
    const { key, text: original, index } = matches[0];
    const section = draft.records[key];
    const text = original.replace(before, () => after);
    if (Array.isArray(section) && !section.every(item => typeof item === "string"))
        throw new RequestError("Use **More → Edit text** to edit nested lists.");
    const next = typeof section === "string" ? text : section.map((item, i) => i === index ? text : String(item));
    const valid = validateEditAnswer(
        [{ key, text: typeof next === "string" ? next : null,
            items: Array.isArray(next) ? next.map(item => ({ text: item, subitems: [] })) : null, remove: false }],
        submission.getGuildHolder().getSchema(),
        draft.records
    );
    if (!valid || JSON.stringify(valid.records[key]) !== JSON.stringify(next)) throw new RequestError("That edit would not make a valid change to the draft.");
    return { base: ref.id, records: valid.records, styles: draft.styles };
}
