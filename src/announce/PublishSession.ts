import type { GuildMember } from "discord.js";
import { hasEditorRole, memberIsAdmin } from "../permissions/Permissions.js";
import { CREA_TRANSPORT, reviewSession, type CreaTimeline, type PublishPerson, type SessionDecision } from "../crea/CreaPublish.js";
import { publishesToCrea } from "../crea/CreaPublishing.js";
import { testingEnabled } from "../crea/TestingCredits.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import type { Submission } from "../submissions/Submission.js";
import { RequestError } from "../staff/Actions.js";

export type TimelineSelection = {
    version: string;
    active: readonly CreaTimeline[];
    omitted: number[];
    page: number;
    skip: boolean;
};
export type PublishSession = TimelineSelection | { notice: string };

export function hasTesting(submission: Submission) {
    const config = submission.getConfigManager(), holder = submission.getGuildHolder();
    if (!testingEnabled(holder) || !publishesToCrea(holder)) return false;
    return !!(config.getConfig(C.CREA_RECORD)?.people || config.getConfig(C.CREA_PUBLISH) ||
        Object.keys(config.getConfig(C.CREA_AVATARS)).length);
}

function publisher(submission: Submission, member: GuildMember): PublishPerson | undefined {
    const role = memberIsAdmin(member) ? "admin"
        : hasEditorRole(member, submission.getGuildHolder()) ? "editor" : undefined;
    if (role) return { by: member.id, name: member.displayName.slice(0, 64), role };
}

async function read(submission: Submission, person: PublishPerson) {
    const holder = submission.getGuildHolder();
    const key = holder.getBot().getCreaGrantKey();
    if (!key || !hasTesting(submission)) throw new RequestError("Crea session publication is no longer enabled.");
    return reviewSession(CREA_TRANSPORT, { archive: holder.getGuildId(), submission: submission.getId(), key }, person);
}

/** Loading a preview never confirms an export or changes the live session. */
export async function prepareSession(submission: Submission, member: GuildMember): Promise<PublishSession | undefined> {
    if (!hasTesting(submission)) return;
    const person = publisher(submission, member);
    if (!person) return {notice: "Only an editor or admin can publish a Crea session. This will skip the session."};
    try {
        const draft = await read(submission, person);
        const folded = new Set(draft.folded);
        const active = draft.timelines.filter(row => !folded.has(row.branch));
        if (draft.version && active.length) return {version: draft.version, active, omitted: [], page: 0, skip: false};
        return {notice: "No active timelines to include."};
    } catch {
        return {notice: "No saved session could be loaded. This will skip the session. Retry with /crea publish."};
    }
}

/** The role, timeline list and version are rechecked immediately before publishing.
 * Crea also checks the reviewed version when the background export starts. */
export async function confirmSession(submission: Submission, member: GuildMember, selected?: PublishSession): Promise<SessionDecision> {
    if (!selected && hasTesting(submission)) throw new RequestError("Testing activity appeared. Open Publish again to review the session.");
    if (!selected || "notice" in selected || selected.skip) return "skip";
    const person = publisher(submission, member);
    if (!person) throw new RequestError("Only editors and admins can confirm the GitHub copy.");
    const latest = await read(submission, person).catch(() => null);
    if (!latest || latest.version !== selected.version)
        throw new RequestError("The saved Crea session changed or is unavailable. Review the publication again.");
    const folded = new Set(latest.folded);
    const active = latest.timelines.filter(row => !folded.has(row.branch)).map(row => row.branch);
    if (JSON.stringify(active) !== JSON.stringify(selected.active.map(row => row.branch)) ||
        selected.omitted.length >= active.length || selected.omitted.length > 10_000 ||
        selected.omitted.some(branch => !active.includes(branch)))
        throw new RequestError("Review the active timelines again before publishing.");
    return { expected: selected.version, choice: { ...person, leaveOut: selected.omitted, at: Date.now() } };
}
