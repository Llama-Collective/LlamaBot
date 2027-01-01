import { MarkdownCharacterRegex } from "../utils/ReferenceUtils.js";
import type { BasicDictionaryIndexEntry } from "./IndexManager.js";

/** Shared literal ranking for /define and the submission agent. Always keep a term's other names alongside it. */
function normalized(term: string): string {
    return term.toLowerCase().replace(MarkdownCharacterRegex, "").trim();
}

export function rankTerms(terms: readonly string[], query: string) {
    const needle = normalized(query);
    return terms.map(term => {
        const name = normalized(term);
        const score = !needle ? 0 : name === needle ? 100 : name.startsWith(needle) ? 50 : name.includes(needle) ? 10 : 0;
        return { term, score };
    }).sort((a, b) => b.score - a.score);
}

export function rankTermEntries(terms: readonly BasicDictionaryIndexEntry[], query: string) {
    const all = !normalized(query);
    return terms.map(term => {
        const termsRanked = rankTerms(term.terms, query);
        return { termsRanked, term, score: termsRanked[0]?.score ?? 0 };
    }).filter(entry => all || entry.score > 0).sort((a, b) => b.score - a.score);
}
