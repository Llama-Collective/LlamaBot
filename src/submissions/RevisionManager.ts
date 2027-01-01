import { SnowflakeUtil, type Snowflake } from "discord.js";
import fs from "node:fs/promises";
import { writeFileAtomic } from "../utils/AtomicFile.js";
import { safeJoinPath, safeWorkspacePath } from "../utils/SafePath.js";
import { WorkQueue } from "../utils/WorkQueue.js";
import type { Revision, RevisionReference } from "./Revision.js";
import type { Submission } from "./Submission.js";
import { SubmissionConfigs } from "./SubmissionConfigs.js";

export class DraftChanged extends Error {
    constructor() {
        super("The draft changed while you were editing. Open the latest draft and try again.");
    }
}

type StoredDraft = Revision & { editId?: Snowflake };
export type DraftUpdate = {
    draft: Revision;
    /** Roll back the Discord edits if storage fails. Remove superseded parts only after a successful save. */
    rollback(): Promise<void>;
    finish(): Promise<void>;
};

/** Install reviewed settings immediately before the revision pointer is serialized.
 * The returned function restores the old settings if that same write fails. */
export type InstallSettings = () => () => void;

/**
 * There is one editable draft. Keep the revisions/<id>.json path and isCurrent reference for Crea and
 * existing installations. The file id stays fixed. Each edit gets a separate token so an old modal, AI
 * proposal, grant or review still identifies exactly the text it saw. Tokens are never used as paths.
 */
export class RevisionManager {
    private readonly folder: string;
    // Discord interactions can outwait the submission queue. Two draft writes must never overlap.
    private readonly writes = new WorkQueue();

    constructor(private readonly submission: Submission, folder: string) {
        this.folder = safeWorkspacePath(folder);
    }

    public get isUpdating(): boolean {
        return this.writes.inFlight > 0;
    }

    private selected(): RevisionReference | null {
        const refs = this.submission.getConfigManager().getConfig(SubmissionConfigs.REVISIONS);
        // Honor a deliberate selection in an old archive. A few old files have no selection.
        return refs.find(ref => ref?.isCurrent) ?? refs.at(-1) ?? null;
    }

    private async read(ref: RevisionReference): Promise<StoredDraft | null> {
        try {
            if (!/^\d+$/.test(ref.id)) throw new Error("Invalid draft file id");
            const path = safeJoinPath(this.folder, `${ref.id}.json`);
            const data: StoredDraft = JSON.parse(await fs.readFile(path, "utf8"));
            if (!data.records || typeof data.records !== "object" || (ref.editId && !/^\d+$/.test(data.editId ?? ""))) {
                throw new Error("Invalid draft data");
            }
            data.references ??= [];
            data.styles ??= {};
            data.messageIds ??= [ref.id];
            return data;
        } catch (error) {
            console.error(`Could not read the draft of submission ${this.submission.getId()}:`, error);
            return null;
        }
    }

    /** An interrupted edit may have replaced the draft just before saving its new token to submission.json. */
    public async load(): Promise<void> {
        const ref = this.selected();
        if (!ref?.editId) return; // Never rewrite or migrate an old submission just for reading it.
        const file = await this.read(ref);
        if (file?.editId && file.editId !== ref.editId) {
            this.submission.getConfigManager().setConfig(SubmissionConfigs.REVISIONS, [{ ...ref, editId: file.editId }]);
        }
    }

    /** Compatibility for callers which compare an observed edit id before taking an action. */
    public getCurrentRevision(): RevisionReference | null {
        const ref = this.selected();
        return ref ? { id: ref.editId ?? ref.id, isCurrent: true } : null;
    }

    public async getRevisionById(id: Snowflake): Promise<Revision | null> {
        const ref = this.selected();
        if (!ref || (ref.editId ?? ref.id) !== id) return null;
        const file = await this.read(ref);
        if (!file || (ref.editId && file.editId !== id) || this.getCurrentRevision()?.id !== id) return null;
        const { editId: _token, ...draft } = file;
        return { ...draft, id };
    }

    public async getDraft(): Promise<Revision | null> {
        const ref = this.getCurrentRevision();
        return ref ? this.getRevisionById(ref.id) : null;
    }

    /** Validate the edit base inside the queue, before changing a single Discord message. */
    public updateDraft(expected: Snowflake | null, prepare: (current: Revision | null) => Promise<DraftUpdate>,
        install?: InstallSettings): Promise<Revision> {
        return this.writes.run(async () => {
            const config = this.submission.getConfigManager();
            if (this.submission.publishingInProgress) throw new Error("Wait for publication to finish before editing.");
            if (this.submission.isDiscarded() || config.getUnreadableReason()) throw new Error("This submission is unavailable.");
            if ((this.getCurrentRevision()?.id ?? null) !== expected) throw new DraftChanged();
            const current = await this.getDraft();
            if (expected && !current) throw new Error("Cannot replace an unreadable draft.");
            const update = await prepare(current);
            try {
                if (this.submission.isDiscarded()) throw new Error("The submission was removed.");
                // Redrawing authors or a title usually needs no storage change.
                if (!current || JSON.stringify(current) !== JSON.stringify(update.draft)) {
                    await this.store(update.draft, current, install);
                } else if (install) {
                    const undo = install();
                    try { await config.saveConfigOrThrow(); } catch (error) { undo(); throw error; }
                }
            } catch (error) {
                await update.rollback();
                throw error;
            }
            await update.finish();
            return update.draft;
        });
    }

    private async store(draft: Revision, previous: Revision | null, install?: InstallSettings): Promise<void> {
        const config = this.submission.getConfigManager();
        const old = this.selected();
        const refs = config.getConfig(SubmissionConfigs.REVISIONS);
        const hadRefs = config.isConfigSet(SubmissionConfigs.REVISIONS);
        // Use a new path on the first edit of a legacy submission. Its original files stay byte-for-byte intact.
        const id = old?.editId ? old.id : SnowflakeUtil.generate().toString();
        const path = safeJoinPath(this.folder, `${id}.json`);
        const contents = (value: Revision) => JSON.stringify({ ...value, id, editId: value.id, parentRevision: null }, null, 2);
        await writeFileAtomic(path, contents(draft));
        const pending = config.getConfig(SubmissionConfigs.PENDING_CHANGES);
        const stillValid = pending.filter(change => change.kind !== "edit" || change.baseRevisionId === draft.id);
        let restore: (() => void) | undefined;
        try {
            if (this.submission.isDiscarded()) throw new Error("The submission was removed.");
            restore = install?.();
            config.setConfig(SubmissionConfigs.REVISIONS, [{ id, editId: draft.id, isCurrent: true }]);
            if (stillValid.length !== pending.length) config.setConfig(SubmissionConfigs.PENDING_CHANGES, stillValid);
            await config.saveConfigOrThrow();
        } catch (error) {
            restore?.();
            if (stillValid.length !== pending.length) config.setConfig(SubmissionConfigs.PENDING_CHANGES, pending);
            if (hadRefs) config.setConfig(SubmissionConfigs.REVISIONS, refs);
            else config.deleteConfig(SubmissionConfigs.REVISIONS);
            if (!this.submission.isDiscarded()) {
                if (old?.editId && previous) await writeFileAtomic(path, contents(previous));
                else await fs.rm(path, { force: true });
            }
            throw error;
        }
    }
}
