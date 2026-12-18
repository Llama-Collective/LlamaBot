/**
 * A readable line diff of two texts (a post's Markdown before and after), for History's Diff and "Since you looked"
 * (plan §11.3 A, I). Pure. Lines are compared whole: a post's paragraphs are single lines, so a changed paragraph
 * shows as removed then added.
 */

export type DiffLine = { op: "same" | "add" | "remove"; text: string };

/** The most cells the comparison table may hold; past it the changed middle is shown as removed, then added. */
const MAX_CELLS = 4_000_000;

/** A line longer than this is cut when shown. */
const MAX_LINE_CHARS = 600;

function splitLines(text: string): string[] {
    const normal = text.replace(/\r\n?/g, "\n");
    return normal === "" ? [] : normal.split("\n");
}

/** The lines of `before` and `after` in order, each kept, removed or added (fewest changes, by longest common subsequence). */
export function lineDiff(before: string, after: string): DiffLine[] {
    const a = splitLines(before);
    const b = splitLines(after);
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start++;
    let endA = a.length;
    let endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
        endA--;
        endB--;
    }
    const same = (text: string): DiffLine => ({ op: "same", text });
    return [
        ...a.slice(0, start).map(same),
        ...middle(a.slice(start, endA), b.slice(start, endB)),
        ...a.slice(endA).map(same),
    ];
}

/** The diff of two runs that share no first or last line. */
function middle(a: readonly string[], b: readonly string[]): DiffLine[] {
    const n = a.length;
    const m = b.length;
    if (n === 0 || m === 0 || (n + 1) * (m + 1) > MAX_CELLS) {
        return [...a.map(text => ({ op: "remove" as const, text })), ...b.map(text => ({ op: "add" as const, text }))];
    }
    // lcs[i * (m + 1) + j]: the longest common subsequence of a[i..] and b[j..].
    const width = m + 1;
    const lcs = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
            lcs[i * width + j] = a[i] === b[j] ? lcs[(i + 1) * width + j + 1] + 1 : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1]);
        }
    }
    const out: DiffLine[] = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
        if (a[i] === b[j]) {
            out.push({ op: "same", text: a[i] });
            i++;
            j++;
        } else if (lcs[(i + 1) * width + j] >= lcs[i * width + j + 1]) {
            out.push({ op: "remove", text: a[i++] });
        } else {
            out.push({ op: "add", text: b[j++] });
        }
    }
    while (i < n) out.push({ op: "remove", text: a[i++] });
    while (j < m) out.push({ op: "add", text: b[j++] });
    return out;
}

/** How many lines were added and removed. */
export function diffCounts(lines: readonly DiffLine[]): { added: number; removed: number } {
    let added = 0;
    let removed = 0;
    for (const line of lines) {
        if (line.op === "add") added++;
        else if (line.op === "remove") removed++;
    }
    return { added, removed };
}

/**
 * The changed lines with `context` unchanged lines around each change, in diff notation ("+ ", "- ", "  "), unchanged
 * stretches between them noted as "@@ N unchanged lines @@". At most `maxChars` characters: what does not fit is
 * counted in a last line. Empty when nothing changed.
 */
export function formatDiff(lines: readonly DiffLine[], maxChars: number, context = 2): string {
    if (!lines.some(line => line.op !== "same")) return "";
    // Which lines are shown: every change and its context.
    const shown = new Array<boolean>(lines.length).fill(false);
    lines.forEach((line, index) => {
        if (line.op === "same") return;
        for (let k = Math.max(0, index - context); k <= Math.min(lines.length - 1, index + context); k++) shown[k] = true;
    });
    const out: string[] = [];
    let skipped = 0;
    for (let index = 0; index < lines.length; index++) {
        if (!shown[index]) {
            skipped++;
            continue;
        }
        if (skipped > 0) out.push(`@@ ${skipped} unchanged line${skipped === 1 ? "" : "s"} @@`);
        skipped = 0;
        const line = lines[index];
        const text = line.text.length > MAX_LINE_CHARS ? `${line.text.slice(0, MAX_LINE_CHARS - 1)}…` : line.text;
        out.push(`${line.op === "add" ? "+" : line.op === "remove" ? "-" : " "} ${text}`);
    }
    if (skipped > 0) out.push(`@@ ${skipped} unchanged line${skipped === 1 ? "" : "s"} @@`);

    let text = "";
    for (let index = 0; index < out.length; index++) {
        const next = text === "" ? out[index] : `${text}\n${out[index]}`;
        const rest = out.length - index - 1;
        // Room for the note about what is left out, unless this is the last line.
        const note = rest > 0 ? `\n… ${rest + 1} more lines not shown`.length : 0;
        if (next.length + note > maxChars) {
            const left = out.length - index;
            const tail = `… ${left} more line${left === 1 ? "" : "s"} not shown`;
            return text === "" ? tail.slice(0, maxChars) : `${text}\n${tail}`;
        }
        text = next;
    }
    return text;
}

/** Breaks any run of three backticks, so text can sit inside a code block. */
export function escapeCodeBlock(text: string): string {
    return text.replace(/```/g, "`\u200b`\u200b`");
}

/** The diff of two texts as a ```diff block of at most `maxChars` characters, or null when they are the same. */
export function diffBlock(before: string, after: string, maxChars: number): string | null {
    const open = "```diff\n";
    const close = "\n```";
    const body = formatDiff(lineDiff(before, after).map(line => ({ ...line, text: escapeCodeBlock(line.text) })), maxChars - open.length - close.length);
    return body === "" ? null : `${open}${body}${close}`;
}
