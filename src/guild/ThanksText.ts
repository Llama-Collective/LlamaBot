/** Reading thanks messages and writing the thanks AI's prompt: pure text helpers of ThanksService. */

const THANKS_WORDS = ['thanks', 'thank', 'thankyou', 'thanku', 'thx', 'tysm', 'ty'];

/** Whether a message says thanks: one of the thanks words, not right after "no" (punctuation and case ignored). */
export function saysThanks(content: string): boolean {
    // /\b(thanks|thank you|thank u)[!\.]?\b/i
    // don't if theres a no before it
    const words = content.split(/\s+/).map(word => word.toLowerCase().trim().replace(/[^a-z0-9]/gi, ''));
    const thankIndex = words.findIndex(word => THANKS_WORDS.includes(word));
    return thankIndex !== -1 && (thankIndex === 0 || words[thankIndex - 1] !== 'no');
}

export function truncateContentForLLM(content: string, maxLength: number = 400) {
    if (content.length <= maxLength) {
        return content;
    }
    return content.slice(0, maxLength) + '... (truncated)';
}

export function formatRelativeTime(timestamp: number, now: number = Date.now()) {
    const diffMs = Math.max(0, now - timestamp);
    const seconds = Math.floor(diffMs / 1000);
    if (seconds < 60) return `${seconds}s ago`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    return `${days}d ago`;
}

/** The JSON object in the thanks AI's answer (fenced or bare), or null when there is none or it does not parse. */
export function parseThanksLlmResponse(text: string): { thanked_user_id?: string, reason?: string } | null {
    const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
    const rawText = fenceMatch ? fenceMatch[1] : text;
    const jsonStart = rawText.indexOf('{');
    const jsonEnd = rawText.lastIndexOf('}');
    if (jsonStart === -1 || jsonEnd === -1 || jsonEnd <= jsonStart) {
        return null;
    }
    try {
        return JSON.parse(rawText.slice(jsonStart, jsonEnd + 1).trim());
    } catch (e) {
        console.warn('Failed to parse thanks LLM response:', e);
        return null;
    }
}
