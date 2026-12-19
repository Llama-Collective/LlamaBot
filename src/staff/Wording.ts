import { validateEditAnswer } from "../agent/AgentRules.js";
import type { Submission } from "../submissions/Submission.js";
import { modelText } from "../guild/ChatText.js";
import { RequestError } from "./Actions.js";

/** Only the two displayed excerpts are retained in a confirmation ticket. */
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
    const matches = Object.entries(draft.records).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].includes(before)
    );
    if (matches.length !== 1 || matches[0][1].indexOf(before) !== matches[0][1].lastIndexOf(before)) {
        throw new RequestError("I couldn’t match that passage once in the current draft. Quote the sentence you want to change.");
    }
    const [key, original] = matches[0];
    // Literal splice avoids special replacement patterns and preserves all unrelated draft text.
    const at = original.indexOf(before);
    const text = original.slice(0, at) + after + original.slice(at + before.length);
    const valid = validateEditAnswer(
        [{ key, text, items: null, remove: false }],
        submission.getGuildHolder().getSchema(),
        draft.records
    );
    if (!valid || valid.records[key] !== text) throw new RequestError("That edit would not make a valid change to the draft.");
    return { base: ref.id, records: valid.records, styles: draft.styles };
}
