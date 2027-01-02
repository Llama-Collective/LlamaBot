import type { Wording } from "./Wording.js";
import type { DraftUpdate } from "./DraftUpdate.js";
import type { Feature } from "../features/Features.js";
import type { Preference } from "../preferences/Preferences.js";
import type { ToolFields } from "../interaction/ToolInput.js";
import type { BoardFilter } from "../review/ReviewBoard.js";
import type { IssueKind } from "../health/HealthRules.js";

type Rule = { label: string; feature?: Feature; target: boolean; change: boolean; admin?: boolean };
const view = (label: string, feature?: Feature): Rule => ({ label, feature, change: false, target: false });
const setting = (label: string, feature?: Feature): Rule => ({ ...view(label, feature), change: true });
const read = (label: string, feature?: Feature): Rule => ({ ...view(label, feature), target: true });
const write = (label: string, feature?: Feature): Rule => ({ ...setting(label, feature), target: true });

/** This is the entire authority of a staff request. No fallback to dynamic command dispatch. */
export const actions = {
    help: view("Staff tools"), brief: view("Review brief", "reviewBoard"),
    queue: view("Review queue", "reviewBoard"), workload: view("Editor workload", "editorAssignments"),
    capacity: view("My review capacity", "editorAssignments"), limit: setting("Set my review capacity", "editorAssignments"),
    digest: setting("Change my weekly digest", "reviewBoard"),
    personal: setting("Update my settings"),
    health: view("Archive health", "archiveHealth"), scan: view("Refresh archive health", "archiveHealth"),
    tidy: view("Review cleanup suggestions", "archiveHealth"),
    guide: view("Show testing guide", "testingGuides"), proposals: view("Review guide proposals", "testingGuides"),
    charter: view("Testing charter", "testingGuides"), mineGuides: setting("Run the guide agent", "testingGuides"),
    guideLock: setting("Lock a guide item", "testingGuides"), guideUnlock: setting("Unlock a guide item", "testingGuides"),
    features: view("Enabled features"), settings: { ...view("Server settings"), admin: true },
    rotation: { ...setting("Change automatic editor assignment", "editorAssignments"), admin: true },
    budget: { ...view("Archive AI budget"), admin: true },
    search: view("Search the archive"), post: view("Read a published post"), define: view("Look up a definition"),
    stats: view("Archive statistics"), dnc: setting("Change my contact preference"),
    status: read("Submission status and next steps"), draft: read("Read the current draft"),
    sources: read("Original conversation and draft evidence"), discussion: read("Read the recent discussion"), files: read("View selected files"),
    testing: read("Testing record and feedback"), feedback: read("Review open feedback", "submissionAgent"),
    pending: read("Review pending changes", "submissionAgent"), editor: read("Who is reviewing this?", "editorAssignments"),
    claim: write("Claim this review", "editorAssignments"), assign: write("Assign an editor", "editorAssignments"),
    release: write("Return to the unassigned queue", "editorAssignments"), handoff: write("Hand off this review", "editorAssignments"),
    hold: write("Place on hold"), unhold: write("Release the hold"), lock: write("Lock republishing"),
    unlock: write("Allow republishing"), quiet: write("Quiet this thread", "quietBot"), unquiet: write("Resume thread notices", "quietBot"),
    endorse: write("Add my endorsement"), unendorse: write("Remove my endorsement"), clear: write("Clear endorsements"),
    publish: write("Publish to the archive"), reject: write("Permanently reject the submission"),
    retract: write("Retract one published entry"), suggest: write("Edit submission", "submissionAgent"),
    creaReview: read("Review Crea publication options", "publishToCrea"),
    excludeFinding: write("Exclude a Crea result", "testWithCrea"),
    restoreFinding: write("Restore a Crea result", "testWithCrea"),
    foldTimelines: read("Clean up the shared Crea session", "testWithCrea"),
    unfoldTimelines: read("Restore shared Crea timelines", "testWithCrea"),
    retry: write("Retry the missing first draft"), freeze: write("Freeze Crea testing spending", "testWithCrea"),
    unfreeze: write("Resume Crea testing spending", "testWithCrea"), pool: write("Adjust Crea testing credits", "testWithCrea"),
};
export type Action = keyof typeof actions;
export function rule(action: Action): Rule { return actions[action]; }

export type Task = {
    action: Action;
    /** Only explicit identifiers extracted from the editor's own message. */
    target?: string; user?: string;
    category?: string; page?: number; filter?: BoardFilter; issue?: IssueKind;
    value?: number; on?: boolean; text?: string; silent?: boolean;
    preference?: Preference;
    wording?: Wording;
    draftUpdate?: DraftUpdate;
    outcome?: "pass" | "fail" | "mixed" | "invalid" | "unrated";
    timeline?: number;
    notice?: string;
    postCode?: string;
};
export function isFindingAction(action: Action) {
    return action === "excludeFinding" || action === "restoreFinding";
}
export function isSessionAction(action: Action) {
    return action === "creaReview" || action === "foldTimelines" || action === "unfoldTimelines";
}
export class RequestError extends Error {}

/** A closed set of fields for the existing review and guide handlers. */
export class StaffFields implements ToolFields {
    constructor(private readonly name: string, private readonly task: Task) {}
    getSubcommand() { return this.name; }
    getString(key: string, required: true): string;
    getString(key: string): string | null;
    getString(key: string, required = false): string | null {
        const { on, filter, category, issue, text } = this.task;
        const fields: Record<string, string | undefined> = {
            filter, category, show: issue, mode: on === undefined ? undefined : on ? "on" : "off", item: text,
        };
        const field = Object.hasOwn(fields, key) && fields[key];
        if (!field && required) throw new RequestError(`Please include ${key} in the request.`);
        return field || null;
    }
    getInteger(key: string) { return key === "page" ? this.task.page ?? null : key === "limit" ? this.task.value ?? null : null; }
    getBoolean(key: string) { return key === "refresh" ? this.task.action === "scan" : null; }
    getUser(key: string) { return key === "editor" && this.task.user ? { id: this.task.user } : null; }
}
