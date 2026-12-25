import type { NewSuggestion } from "./Suggestions.js";

export const TESTING_TAGS = ["Tested & Functional", "Functional", "Broken", "Old/Outdated", "Untested"] as const;

export type TestReport = {
    outcome: "working" | "broken" | "outdated";
    messageId: string;
    quote: string;
};

/** An editor can check the actual message. A Crea session open or a model's unsupported claim is insufficient. */
export function testingTagSuggestion(
    report: TestReport, message: { id: string; content: string; url: string }, revisionId: string,
    current: readonly string[], available: readonly string[],
): NewSuggestion | null {
    const quote = report.quote.trim();
    if (message.id !== report.messageId || quote.length < 8 || quote.length > 300 || !message.content.includes(quote)) return null;
    const matching: Record<TestReport["outcome"], string[]> = {
        working: ["Tested & Functional", "Functional"],
        broken: ["Broken"],
        outdated: ["Old/Outdated"],
    };
    const preferred = matching[report.outcome];
    const tag = preferred.find(name => available.includes(name));
    if (!tag || preferred.some(name => current.includes(name))) return null;
    const statuses = TESTING_TAGS.filter(name => current.includes(name));
    if (statuses.length > 1 || (!statuses.length && current.length >= 5)) return null;
    const remove = statuses[0];
    return {
        kind: "tag",
        text: remove ? `Testing status: ${remove} → ${tag}` : `Add testing status: ${tag}`,
        evidence: `“${quote}” [Test report](${message.url})`,
        payload: { tag, remove, revisionId, fromMessageId: message.id },
    };
}
