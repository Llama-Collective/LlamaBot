import { escapeMarkdown, type GuildMember } from "discord.js";
import { signMessage } from "../crea/CreaGrant.js";
import { finding, findingAppearance, findingId, recordLink, type CreaFinding } from "../crea/CreaRecord.js";
import { sendToCrea } from "../crea/CreaClient.js";
import { testingEnabled } from "../crea/TestingCredits.js";
import { hasEditorRole } from "../permissions/Permissions.js";
import { SubmissionConfigs as C } from "../submissions/SubmissionConfigs.js";
import { isTestingStatus } from "../submissions/SubmissionRules.js";
import { card } from "../ui/Design.js";
import { admin } from "./Access.js";
import { isFindingAction, RequestError, type Task } from "./Actions.js";
import { targetName, type Target } from "./Target.js";

const verdicts = {pass: "Passed", fail: "Failed", inconclusive: "Inconclusive"} as const;
type Verdict = keyof typeof verdicts;
const verdict = (value: unknown): value is Verdict => typeof value === "string" && Object.hasOwn(verdicts, value);
const stale = "The Crea results changed. No change was applied. Ask for a fresh review.";

export type ResultReview = {
    readonly record: string;
    readonly receipt: string;
    readonly version: string;
    readonly row: CreaFinding;
    readonly exclude: boolean;
    readonly offset: number;
    readonly total: number;
    readonly before: Verdict;
    readonly after: Verdict;
};

/** Only the holder and the just-verified member supply authority. Neither chat
 * nor an agent can provide a result ID, a role, a verdict or a replacement value. */
async function signed(target: Target, member: GuildMember, command: {kind: "reviewFindings" | "setFinding"} & Record<string, unknown>) {
    const submission = target.submission, holder = submission.getGuildHolder();
    const key = holder.getBot().getCreaGrantKey();
    const role = admin(member) ? "admin" : hasEditorRole(member, holder) ? "editor" : null;
    if (!role || !testingEnabled(holder) || key?.asymmetricKeyType !== "ed25519" ||
        !isTestingStatus(submission.getConfigManager().getConfig(C.STATUS))) throw new RequestError("Crea testing or editor access changed.");
    try {
        return await sendToCrea(signMessage({...command, archive: holder.getGuildId(), submission: submission.getId(),
            by: member.id, name: member.displayName.slice(0, 64), role}, key), 10_000);
    } catch (error) {
        const status = error instanceof Error && error.message.match(/^Crea answered (\d+)/)?.[1];
        if (status === "409") throw new RequestError(stale);
        if (status === "404") throw new RequestError("No saved Crea results for this submission.");
        throw new RequestError(command.kind === "setFinding" ? "I couldn’t verify the change. Check the Crea record before retrying."
            : "I couldn’t load the saved results. Try again in a moment.");
    }
}

export async function resultReview(target: Target, member: GuildMember, task: Task, offset = 0, expected?: string,
    replyTo?: string): Promise<ResultReview> {
    if (!isFindingAction(task.action) || offset < 0 || !Number.isSafeInteger(offset)) throw new RequestError(stale);
    const exclude = task.action === "excludeFinding";
    const cfg = target.submission.getConfigManager();
    const notice = task.notice ?? replyTo;
    const receipt = notice && Object.entries(cfg.getConfig(C.CREA_FINDING_NOTICES)).find(([, value]) => value.message === notice)?.[0];
    if (task.notice && !receipt) throw new RequestError("That message isn’t a saved Crea result on this submission. Specify the outcome instead.");
    if (receipt) task.notice = notice;
    const response = await signed(target, member, {kind: "reviewFindings", excluded: !exclude, offset,
        ...(task.outcome && {outcome: task.outcome}), ...(receipt && {finding: receipt})});
    const data = response as Record<string, unknown> | null;
    if (!data || typeof data.recordId !== "string" || !/^[\w-]{22}$/.test(data.recordId) ||
        typeof data.version !== "string" || !/^[a-f0-9]{64}$/.test(data.version) ||
        !Array.isArray(data.rows) || typeof data.total !== "number" || !Number.isSafeInteger(data.total) ||
        (expected && expected !== data.version)) throw new RequestError(stale);
    if (!data.total) throw new RequestError(`No matching ${exclude ? "" : "excluded "}${task.outcome ? task.outcome + " " : ""}Crea results to ${exclude ? "exclude" : "restore"}.`);
    const row = finding(data.rows[0]);
    if (!row || data.total <= offset || !verdict(data.verdict) || !verdict(data.after) || !!row.excluded === exclude ||
        (task.outcome && (row.outcome ?? "unrated") !== task.outcome)) throw new RequestError(stale);
    const id = findingId({id: data.recordId}, row);
    if (receipt && (data.total !== 1 || receipt !== id || cfg.getConfig(C.CREA_RECORD)?.id !== data.recordId)) throw new RequestError(stale);
    return {record: data.recordId, receipt: id, version: data.version, row, offset, total: data.total,
        exclude, before: data.verdict, after: data.after};
}

export function resultCard(plan: ResultReview, target: Target, actor: string, expires: number, showLink: boolean) {
    const {row, exclude, total, offset} = plan;
    const grade = findingAppearance(row.outcome).label;
    const history = row.supersededBy ? " · Superseded" : row.files?.some(file => file.changed) ? " · Earlier files" : "";
    const change = plan.before === plan.after ? verdicts[plan.before] + " (unchanged)" : verdicts[plan.before] + " → " + verdicts[plan.after];
    const text = [
        targetName(target),
        `**${grade}**${history} · ${escapeMarkdown(row.tester)} · <t:${Math.floor(row.at / 1000)}:f>`,
        `**Tried**  ${escapeMarkdown(row.tried)}\n**Observed**  ${escapeMarkdown(row.observed)}`,
        showLink && `[View evidence](<${recordLink(plan.record, row)}>)`,
        `**Testing verdict**  ${change}`,
        exclude ? "Move only this result to history. The test and evidence stay visible. You can restore it later."
            : "Remove this exclusion and recompute the verdict. Superseded and outdated results stay in history.",
        `<@${actor}> can confirm until <t:${Math.floor(expires / 1000)}:t>.`,
    ].filter(Boolean);
    return card(`${exclude ? "Exclude" : "Restore"} Crea result${total > 1 ? " · " + (offset + 1) + " of " + total : ""}`,
        "waiting", text.join("\n\n"));
}

export async function applyResult(target: Target, member: GuildMember, plan: ResultReview) {
    const data = await signed(target, member, {kind: "setFinding", excluded: plan.exclude, finding: plan.receipt,
        expected: plan.version}) as Record<string, unknown> | null;
    if (data?.ok !== true || data.finding !== plan.receipt || data.excluded !== plan.exclude || data.verdict !== plan.after)
        throw new RequestError("I couldn’t confirm the result. Check the Crea record before retrying.");
    return resultReceipt(plan);
}

export function resultReceipt(plan: ResultReview) {
    const label = findingAppearance(plan.row.outcome).label;
    const action = plan.exclude ? "Moved to history" : "Restored";
    return `${action} · ${label} by ${escapeMarkdown(plan.row.tester)} · <t:${Math.floor(plan.row.at / 1000)}:f>\nTesting verdict · **${verdicts[plan.after]}**`;
}
