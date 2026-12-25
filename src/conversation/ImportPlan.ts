import { createHash } from "node:crypto";
import { ConversationError, safeTitle, type SourceMessage } from "./ConversationRules.js";

export type Grouping = "auto" | "together" | "heading" | "message" | "thread" | "device" | "gap";
export type Reference = {
    id: string; channel: string; at: number; digest: string;
    label: string; heading?: string; files: number; device: boolean; picked?: boolean;
};
export type Scanned = { channel: string; name?: string; rows: Reference[] };
export type ProposedPost = {
    title: string; rows: Reference[]; skip?: boolean; receipt?: string; separate?: boolean;
};

export function fingerprint(row: SourceMessage) {
    return createHash("sha256").update(JSON.stringify([
        row.id, row.authorId, row.text, row.relayed, row.files.map(file => [file.id, file.name, file.size]),
    ])).digest("hex");
}

/** Keep an index and a short headline for planning. No attachment URL or full transcript is retained. */
export function reference(channel: string, row: SourceMessage, firstLine: string): Reference {
    const headingText = firstLine.match(/^\s*(?:#{1,6}\s*|(?:[*_]{0,2})(?:title|device|name|design)(?:[*_]{0,2})\s*[:：-]\s*[*_]{0,2}\s*|\*\*(?=[^*]+\*\*\s*$))(.+)/i)?.[1];
    const heading = safeTitle(headingText ?? "").slice(0, 85);
    const build = row.files.find(f => /\.(?:schem|schematic|litematic|nbt|mcstructure|zip)$/i.test(f.name));
    const fileTitle = (build ?? row.files[0])?.name?.replace(/(?:\.crea)?\.\w+$/i, "").replaceAll("_", " ");
    const label = heading || safeTitle(fileTitle || row.text.split(/[.!?]\s/)[0]).slice(0, 75) || "Archive post";
    return { id: row.id, channel, at: row.at, digest: fingerprint(row), label, heading: heading || undefined,
        files: row.files.length, device: !!build };
}

function post(rows: Reference[], title?: string): ProposedPost {
    if (!rows.length) throw new ConversationError("Choose a nonempty group.");
    return { title: safeTitle(title ?? "") || rows[0].label, rows };
}

/** Thread boundaries are the default. An explicit merge keeps each message’s own channel. */
export function groupPosts(sources: readonly Scanned[], grouping: Grouping): ProposedPost[] {
    const groups: ProposedPost[] = [];
    if (grouping === "together" && sources.length > 1) {
        const rows = sources.flatMap(source => source.rows).sort((a, b) => BigInt(a.id) < BigInt(b.id) ? -1 : 1);
        return rows.length ? [{ ...post(rows), separate: true }] : [];
    }
    if (grouping === "thread") {
        const byChannel = new Map<string, ProposedPost>();
        for (const source of sources) {
            if (!source.rows.length) continue;
            const existing = byChannel.get(source.channel);
            if (existing) {
                existing.separate = true;
                for (const row of source.rows) existing.rows.push(row);
            } else byChannel.set(source.channel, post(source.rows.slice(), source.name));
        }
        return [...byChannel.values()];
    }
    for (const { rows, name } of sources) {
        if (!rows.length) continue;
        let how: Grouping = grouping;
        if (how === "auto") {
            if (name) how = "thread";
            else if (rows.some(row => row.heading)) how = "heading";
            else if (rows.filter(row => row.device).length > 1) how = "device";
            else how = "gap";
        }
        if (how === "thread" || how === "together") {
            groups.push(post(rows.slice(), name));
            continue;
        }
        let current: ProposedPost | undefined;
        let hasBuild = false;
        for (const row of rows) {
            const start = how === "message" || how === "heading" && !!row.heading ||
                how === "device" && row.device && hasBuild ||
                how === "gap" && current && row.at - current.rows.at(-1)!.at > 30 * 60_000;
            if (!current || start) {
                current = post([row]);
                groups.push(current);
                hasBuild = row.device;
            } else {
                current.rows.push(row);
                if (how === "device" && row.device) current.title = row.label;
                hasBuild ||= row.device;
            }
        }
    }
    return groups;
}

/** Stable receipts for a selection, including a merge which skipped intervening messages. */
export function receiptKey(group: ProposedPost): string {
    const first = group.rows[0];
    const endpoints = `${first.channel}/${first.id}/${group.rows.at(-1)!.id}`;
    return group.separate ? `${endpoints}/${createHash("sha256").update(group.rows.map(r => r.id).join(",")).digest("hex").slice(0, 24)}` : endpoints;
}

export const PER_PAGE = 5;

/** Match every character so a malformed selection never defaults to creating everything. */
export function selectedIndices(spec: string, size: number, page: number): number[] {
    const text = spec.trim().toLowerCase().replace(/\s+(?:to|through)\s+/g, "-").replace(/(\d)\s*(?:,|\band\b)\s*/g, "$1 ");
    if (text === "all") return Array.from({ length: size }, (_, i) => i);
    if (text === "page" || text === "this page") {
        const start = page * PER_PAGE;
        return Array.from({ length: Math.max(0, Math.min(size - start, PER_PAGE)) }, (_, i) => start + i);
    }
    const result = new Set<number>();
    for (const item of text.split(/\s+/)) {
        const range = item.match(/^#?(\d+)(?:[-–]#?(\d+))?$/);
        const first = Number(range?.[1]), last = Number(range?.[2] ?? first);
        if (!range || first < 1 || last > size || first > last) {
            throw new ConversationError(`Choose post numbers between 1 and ${size}, such as ${size >= 3 ? "1, 3" : "1"}.`);
        }
        for (let i = first - 1; i < last; i++) result.add(i);
    }
    return [...result].sort((a, b) => a - b);
}

export type Change =
    | { kind: "skip" | "include" | "only" | "merge"; spec: string }
    | { kind: "rename"; spec: string; title: string }
    | { kind: "split"; spec: string; at?: string }
    | { kind: "filter"; term: string };

export function refine(posts: ProposedPost[], change: Change, page: number): void {
    if (change.kind === "filter") {
        const term = change.term.trim().toLowerCase();
        if (!term || !posts.some(p => p.title.toLowerCase().includes(term))) throw new ConversationError("No titles match that. Your selection is unchanged.");
        for (const p of posts) if (!p.receipt) p.skip = !p.title.toLowerCase().includes(term);
        return;
    }
    const ids = selectedIndices(change.spec, posts.length, page);
    if (!ids.length) throw new ConversationError("That page has no posts.");
    const selected = ids.map(i => posts[i]);
    if (change.kind === "only") {
        const chosen = new Set(ids);
        posts.forEach((p, i) => { if (!p.receipt) p.skip = !chosen.has(i); });
        return;
    }
    if (change.kind === "skip" || change.kind === "include") {
        for (const p of selected) if (!p.receipt) p.skip = change.kind === "skip";
        return;
    }
    if (selected.some(group => group.receipt)) throw new ConversationError("Edit existing submissions in their own panels.");
    if (change.kind === "merge") {
        if (ids.length < 2) throw new ConversationError("Pick at least two groups to merge.");
        const rows = selected.flatMap(p => p.rows).sort((a, b) => BigInt(a.id) < BigInt(b.id) ? -1 : 1);
        const merged = post(rows, selected[0].title);
        merged.separate = ids.at(-1)! - ids[0] + 1 !== ids.length || selected.some(p => p.separate) ||
            rows.some(r => r.picked || r.channel !== rows[0].channel);
        const removed = new Set(selected);
        const rest = posts.filter(p => !removed.has(p));
        rest.splice(ids[0], 0, merged);
        posts.splice(0, posts.length);
        for (const group of rest) posts.push(group);
        return;
    }
    if (ids.length !== 1) throw new ConversationError("Pick one group to change.");
    const [group] = selected;
    if (change.kind === "rename") {
        const name = safeTitle(change.title);
        if (!name) throw new ConversationError("Choose a title without links or pings.");
        group.title = name;
        return;
    }
    if (change.kind !== "split") return;
    const { rows } = group;
    if (rows.length < 2) throw new ConversationError("This group contains only one message.");
    let replacement: ProposedPost[];
    if (change.at) {
        const index = /^\d{17,20}$/.test(change.at) ? rows.findIndex(r => r.id === change.at) : Number(change.at) - 1;
        if (!Number.isSafeInteger(index) || index < 1 || index >= rows.length) throw new ConversationError("Choose the first message of the second group, using its number within the group or its Discord link.");
        replacement = [post(rows.slice(0, index), group.title), post(rows.slice(index))];
        if (group.separate) replacement.forEach(p => { p.separate = true; });
    } else replacement = rows.map(row => post([row]));
    const tail = posts.splice(ids[0]);
    for (const p of replacement) posts.push(p);
    for (let i = 1; i < tail.length; i++) posts.push(tail[i]);
}
