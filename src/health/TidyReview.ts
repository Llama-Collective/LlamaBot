import { randomUUID } from "node:crypto";
import { ButtonStyle, ModalBuilder, type AnySelectMenuInteraction, type ButtonInteraction, type ModalSubmitInteraction } from "discord.js";
import { codec } from "../components/CustomIds.js";
import type { GuildHolder } from "../GuildHolder.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { button, buttons, count, page, replacePage } from "../ui/Design.js";
import { WorkQueue } from "../utils/WorkQueue.js";
import { readHealth, type HealthState } from "./ArchiveHealth.js";
import { tidyText } from "./HealthRules.js";
import { applying, BATCH_SIZE, decideTidiness, LIST_CHANGED, sameSuggestions, type TidyChoice, type TidyProgress } from "./Tidiness.js";
import { invalidVersion, readVersionFields, versionFields } from "./VersionForm.js";
import type { VersionRange } from "./VersionRange.js";

const actions = ["apply", "dismiss", "clear", "previous", "next", "save", "version"] as const;
type Action = typeof actions[number];
type Control = { id: string; revision: number; action: Action; row?: number };
type Legacy = { scan: string; offset: number; action: "apply" | "dismiss" };
export type TidyControl = Control | Legacy;

export const tidyId = codec<TidyControl>("health-batch",
    value => "scan" in value ? [value.scan, String(value.offset), value.action]
        : [value.id, String(value.revision), value.action, String(value.row ?? "all")],
    args => {
        const [id, version, verb, index] = args;
        const revision = Number(version);
        if (!id || !/^\d+$/.test(version) || !Number.isSafeInteger(revision)) return null;
        if (args.length === 3 && (verb === "apply" || verb === "dismiss")) return { scan: id, offset: revision, action: verb };
        const action = actions.find(candidate => candidate === verb);
        if (args.length !== 4 || !action) return null;
        if (index === "all") return action === "version" ? null : { id, revision, action };
        if (!["apply", "dismiss", "clear", "version"].includes(action) || !/^\d+$/.test(index) || Number(index) >= BATCH_SIZE) return null;
        return { id, revision, action, row: Number(index) };
    });

type Review = {
    id: string;
    scan: string;
    rows: string[];
    offset: number;
    revision: number;
    choices: TidyChoice[];
    queue: WorkQueue;
};

const key = (holder: GuildHolder, user: string, id: string) => `tidy:${holder.getGuildId()}:${user}:${id}`;
const lifetime = 30 * 60 * 1000;
const changed = "The list changed. Review the latest suggestions before saving.";

export function tidyButton(control: TidyControl, label: string, style = ButtonStyle.Secondary) {
    return button(tidyId.write(control), label, style);
}

function render(state: HealthState, review: Review, notice?: string) {
    const { id, offset, revision, choices } = review;
    const control = (action: Action, label: string, style = ButtonStyle.Secondary, row?: number) =>
        tidyButton({ id, revision, action, row }, label, style);
    const batch = state.pending.slice(offset, offset + BATCH_SIZE);
    const visible = choices.slice(offset, offset + batch.length);
    const apply = choices.filter(applying).length;
    const dismiss = choices.filter(value => value === "dismiss").length;
    const selected = apply + dismiss;
    const pages = Math.ceil(state.pending.length / BATCH_SIZE);
    const controls = [];
    if (batch.length > 1) {
        controls.push(buttons(
            control("apply", pages > 1 ? "Mark page to apply" : "Mark all to apply").setDisabled(visible.every(applying)),
            control("dismiss", pages > 1 ? "Mark page to dismiss" : "Mark all to dismiss").setDisabled(visible.every(value => value === "dismiss")),
            control("clear", pages > 1 ? "Clear this page" : "Clear choices").setDisabled(visible.every(value => value === "pending")),
        ));
    }
    const save = control("save", selected ? `Save ${count(selected, "choice")}` : "Save choices", ButtonStyle.Primary).setDisabled(!selected);
    controls.push(pages === 1 ? buttons(save) : buttons(
        control("previous", "Previous").setDisabled(offset === 0),
        save,
        control("next", "Next").setDisabled(offset + BATCH_SIZE >= state.pending.length),
    ));
    return page({
        title: "Review archive cleanup",
        context: `Page ${offset / BATCH_SIZE + 1} of ${pages} · ${count(state.pending.length, "suggestion")} pending`,
        description: [notice, pages > 1 ? "Choose Apply or Dismiss as you browse. Save once for all pages when you’re done."
            : "Choose Apply or Dismiss for each suggestion, then save. Leave the rest pending."].filter(Boolean).join("\n\n"),
        sections: batch.map((item, row) => {
            const choice = visible[row], active = applying(choice), dismissing = choice === "dismiss";
            return {
                text: tidyText(item.kind === "version" && typeof choice === "object" ? { ...item, range: choice.version } : item),
                divide: true,
                controls: buttons(
                    control(active ? "clear" : "apply", active ? "Undo apply" : "Apply", active ? ButtonStyle.Success : ButtonStyle.Secondary, row),
                    ...(item.kind === "version" ? [control("version", "Edit version", ButtonStyle.Secondary, row)] : []),
                    control(dismissing ? "clear" : "dismiss", dismissing ? "Undo dismiss" : "Dismiss", dismissing ? ButtonStyle.Danger : ButtonStyle.Secondary, row),
                ),
            };
        }),
        footer: selected ? (pages > 1 ? "All pages · " : "") + `${apply} to apply · ${dismiss} to dismiss · ${choices.length - selected} left pending`
            : "Nothing changes until you save.",
        controls,
    });
}

/** Each page has a fresh button ID so delayed clicks cannot target a different row after navigation.
 * Selections span the full scan, and only an explicit Save changes the archive. */
export async function openTidy(holder: GuildHolder, user: string, state: HealthState, offset: number, notice?: string, preset?: TidyChoice[]) {
    if (!state.pending.length) {
        return page({ title: "Archive cleanup", description: [notice, "No cleanup suggestions pending."].filter(Boolean).join("\n"), tone: "ready" });
    }
    const last = Math.floor((state.pending.length - 1) / BATCH_SIZE) * BATCH_SIZE;
    offset = Math.max(0, Math.min(offset, last));
    const choices = preset ?? state.pending.map(() => "pending" as const);
    const rows = state.pending.map(item => JSON.stringify(item));
    const review: Review = { id: randomUUID(), scan: state.scan, rows, offset, choices, revision: 0, queue: new WorkQueue() };
    const screen = await render(state, review, notice);
    holder.getBot().getTempDataStore().addEntry(key(holder, user, review.id), review, lifetime);
    return screen;
}

/** Old instant-apply menus and whole-page buttons now open a preview requiring an explicit save. */
export async function previewLegacy(holder: GuildHolder, interaction: ButtonInteraction | AnySelectMenuInteraction,
    request: Legacy, selected?: readonly string[]) {
    const state = readHealth(holder);
    if (!state) return answerEphemeral(interaction, "Open /review tidy again to refresh the list.");
    const choices = state.scan === request.scan && request.offset < state.pending.length && request.offset % BATCH_SIZE === 0
        ? state.pending.map((_, i) => i >= request.offset && i < request.offset + BATCH_SIZE &&
            (!selected || selected.includes(String(i - request.offset))) ? request.action : "pending" as const)
        : undefined;
    const screen = await openTidy(holder, interaction.user.id, state, request.offset, choices ? undefined : changed, choices);
    await interaction.editReply(replacePage(screen, interaction.message));
}

function progressLine(step: TidyProgress): string {
    if (!("item" in step)) return step.stage === "waiting" ? "Waiting for another archive update…" : "Saving decisions…";
    const item = step.item;
    if (step.stage === "dismiss") return `Dismissing the suggestion for **${item.kind === "dictionary" ? item.term : item.code}**…`;
    if (item.kind === "dictionary") return `Submitting **${item.term}** for dictionary review…`;
    if (item.kind === "version") return `Updating the version filter for **${item.code}**…`;
    return `Updating the ${item.kind === "tag" ? "tags" : "sections"} in the **${item.code}** draft…`;
}

/** Replace the buttons while working. Slow Discord edits never hold the archive lock or overwrite the final receipt. */
async function saveChoices(holder: GuildHolder, interaction: ButtonInteraction, review: Review): Promise<string> {
    const total = review.choices.filter(choice => choice !== "pending").length;
    const started = Math.floor(Date.now() / 1000);
    const edits = new WorkQueue();
    let latest: TidyProgress | undefined;
    const report = (step: TidyProgress) => {
        latest = step;
        void edits.run(async () => {
            if (step !== latest) return;
            const failed = step.failed ? ` · ${step.failed} still pending` : "";
            await interaction.editReply(await page({
                title: "Saving cleanup choices",
                context: `${step.completed} of ${total} processed${failed}`,
                description: progressLine(step),
                footer: `Started <t:${started}:R>`,
                tone: "waiting",
            }));
        }).catch(() => { /* Progress is best effort. The save and its receipt still run. */ });
    };
    try {
        return await decideTidiness(holder, interaction.user.id, review.scan, review.choices, report, review.rows);
    } catch (error) {
        console.error("Could not finish archive cleanup:", error);
        return "I couldn’t confirm every change. Check the remaining suggestions before trying again.";
    } finally {
        latest = undefined;
        await edits.run(async () => {}); // Finish any in-flight edit before drawing the next interactive page.
    }
}

export const tidyVersionId = codec<Control>("health-version-edit",
    target => [target.id, String(target.revision), String(target.row)], args => {
        if (args.length !== 3) return null;
        const control = tidyId.read([args[0], args[1], "version", args[2]]);
        return control && "id" in control ? control : null;
    });

export function tidyVersionForm(input: Control, code: string, range: VersionRange) {
    return new ModalBuilder().setCustomId(tidyVersionId.write(input))
        .setTitle(`Edit version · ${code}`).addLabelComponents(...versionFields(range));
}

/** Rebuild the preview after a concurrent change. Never transfer a choice to a different suggestion
 * at the same position or apply any action from the superseded message. */
async function refreshTidy(holder: GuildHolder, interaction: ButtonInteraction | ModalSubmitInteraction, review: Review, state: HealthState) {
    const previous = new Map(review.rows.map((row, i) => [row, review.choices[i]]));
    const choices = state.pending.map(item => previous.get(JSON.stringify(item)) ?? "pending");
    const kept = choices.filter(choice => choice !== "pending").length;
    const notice = kept ? `The list changed. Kept ${count(kept, "choice")} on unchanged suggestions. Check the list before saving.` : changed;
    await interaction.editReply(await openTidy(holder, interaction.user.id, state, review.offset, notice, choices));
    holder.getBot().getTempDataStore().removeEntry(key(holder, interaction.user.id, review.id));
}

/** A modal stages the correction with the other choices. It must belong to this exact preview. */
export async function tidyVersion(holder: GuildHolder, interaction: ButtonInteraction | ModalSubmitInteraction, input: Control) {
    const store = holder.getBot().getTempDataStore();
    const handle = key(holder, interaction.user.id, input.id);
    const review: Review | undefined = store.getEntry(handle)?.data;
    if (!review || input.row === undefined) return answerEphemeral(interaction, "This review expired. Open /review tidy again.");
    const index = review.offset + input.row;
    await review.queue.run(async () => {
        const state = readHealth(holder);
        const item = state?.pending[index];
        if (!state || review.revision !== input.revision || store.getEntry(handle)?.data !== review ||
            (!interaction.isButton() && !interaction.isFromMessage())) {
            return answerEphemeral(interaction, "That preview changed. Open Edit version again.");
        }
        if (state.scan !== review.scan && !sameSuggestions(review.rows, state.pending)) {
            await interaction.deferUpdate();
            return refreshTidy(holder, interaction, review, state);
        }
        if (item?.kind !== "version") return answerEphemeral(interaction, "Choose a version suggestion.");
        const choice = review.choices[index];
        if (interaction.isButton()) {
            const range = typeof choice === "object" ? choice.version : item.range;
            await interaction.showModal(tidyVersionForm(input, item.code, range));
            return;
        }
        const version = readVersionFields(interaction.fields);
        if (!version) return answerEphemeral(interaction, invalidVersion);
        await interaction.deferUpdate();
        const updated = { ...review, revision: review.revision + 1, choices: [...review.choices] };
        updated.choices[index] = { version };
        await interaction.editReply(await render(state, updated, `Version for ${item.code} marked to apply when you save.`));
        Object.assign(review, updated);
        store.addEntry(handle, review, lifetime);
    });
}

/** Serialize clicks on one message. Only save the exact preview the editor clicked. */
export async function updateTidy(holder: GuildHolder, interaction: ButtonInteraction, input: Control) {
    const user = interaction.user.id;
    const store = holder.getBot().getTempDataStore();
    const handle = key(holder, user, input.id);
    const review: Review | undefined = store.getEntry(handle)?.data;
    if (!review) return answerEphemeral(interaction, "This review expired. Open /review tidy again.");
    await review.queue.run(async () => {
        if (store.getEntry(handle)?.data !== review) return;
        const state = readHealth(holder);
        if (!state) return answerEphemeral(interaction, "Open /review tidy again to refresh the list.");
        const { action, row, revision } = input;
        if (action === "version") return;
        const { offset, choices } = review;
        const reopen = async (snapshot: HealthState, start: number, notice?: string, preset?: TidyChoice[]) => {
            await interaction.editReply(await openTidy(holder, user, snapshot, start, notice, preset));
            store.removeEntry(handle);
        };
        if (review.scan !== state.scan && !sameSuggestions(review.rows, state.pending)) return refreshTidy(holder, interaction, review, state);
        if (revision !== review.revision && row === undefined) {
            return answerEphemeral(interaction, "Your choices changed. Check the preview and try again.");
        }
        if (action === "previous" || action === "next") {
            return reopen(state, offset + (action === "next" ? BATCH_SIZE : -BATCH_SIZE), undefined, choices);
        }
        if (action === "save") {
            if (choices.every(value => value === "pending")) return answerEphemeral(interaction, "Choose a suggestion first.");
            const result = await saveChoices(holder, interaction, review);
            const latest = readHealth(holder) ?? state;
            if (result === LIST_CHANGED) return refreshTidy(holder, interaction, review, latest);
            return reopen(latest, offset, result);
        }
        if (row !== undefined && offset + row >= choices.length) return answerEphemeral(interaction, "That suggestion is unavailable.");
        const next = choices.map((value, i): TidyChoice => {
            if (i < offset || i >= offset + BATCH_SIZE || (row !== undefined && offset + row !== i)) return value;
            if (action === "apply" && typeof value === "object") return value;
            return action === "clear" ? "pending" : action;
        });
        const updated = { ...review, revision: review.revision + 1, choices: next };
        await interaction.editReply(await render(state, updated));
        Object.assign(review, updated);
        store.addEntry(handle, review, lifetime);
    });
}
