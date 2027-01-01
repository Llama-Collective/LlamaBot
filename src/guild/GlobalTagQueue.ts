import type { GlobalTag } from "../archive/RepositoryConfigs.js";
import { deepClone } from "../utils/ObjectUtils.js";

/** What applying the queue hands the repository: the new tag list, renames (new name → original) and forum deletions. */
export type GlobalTagChanges = {
    renamedFromMap: Map<string, string>;
    deleteRemovedTagNames: Set<string>;
};

type QueueState = {
    snapshot: GlobalTag[]; // snapshot taken at first add/edit/remove command
    working: GlobalTag[];  // current working copy derived from snapshot
    renameMap: Map<string, string>; // newName -> originalName (from snapshot)
    deleteRequests: Set<string>; // snapshot names requested for deletion from forums
};

function resolveOriginalName(name: string, renameMap: Map<string, string>): string {
    let cur = name;
    const seen = new Set<string>();
    while (renameMap.has(cur) && !seen.has(cur)) {
        seen.add(cur);
        cur = renameMap.get(cur)!;
    }
    return cur;
}

/**
 * Global tag edits made through /mwa globaltag* and their modals and menus, queued until /mwa applyglobaltags applies
 * them all at once. The queue starts from a snapshot of the archive's tags at the first edit; renames are traced back
 * to the snapshot's names so the forums can rename rather than recreate a tag.
 */
export class GlobalTagQueue {
    private state?: QueueState;

    /**
     * @param readCurrent The archive's global tags now (read at the first edit and when nothing is queued).
     * @param apply Applies the new tag list to the repository and the archive forums.
     */
    constructor(
        private readonly readCurrent: () => GlobalTag[],
        private readonly apply: (working: GlobalTag[], changes: GlobalTagChanges) => Promise<void>,
    ) { }

    private ensure(): QueueState {
        if (!this.state) {
            const current = this.readCurrent();
            this.state = {
                snapshot: deepClone(current),
                working: deepClone(current),
                renameMap: new Map<string, string>(),
                deleteRequests: new Set<string>()
            };
        }
        return this.state;
    }

    public begin() {
        this.ensure();
    }

    public hasPending(): boolean {
        return !!this.state;
    }

    /** A copy of the tags as they will be once applied (the archive's tags when nothing is queued). */
    public getSnapshot(): GlobalTag[] {
        if (!this.state) {
            return deepClone(this.readCurrent());
        }
        return deepClone(this.state.working);
    }

    public add(tag: GlobalTag) {
        const queue = this.ensure();
        queue.working.push({ ...tag });
        queue.deleteRequests.delete(tag.name);
    }

    public edit(originalName: string, updatedTag: GlobalTag) {
        const queue = this.ensure();
        const index = queue.working.findIndex(tag => tag.name === originalName);
        if (index === -1) {
            throw new Error(`Global tag "${originalName}" not found in queue.`);
        }

        const baseName = resolveOriginalName(originalName, queue.renameMap);
        const snapshotNames = new Set(queue.snapshot.map(t => t.name));
        if (updatedTag.name !== originalName) {
            queue.renameMap.delete(originalName);
            if (snapshotNames.has(baseName) && baseName !== updatedTag.name) {
                queue.renameMap.set(updatedTag.name, baseName);
            }
        }

        queue.working[index] = { ...updatedTag };
        queue.deleteRequests.delete(baseName);
        queue.deleteRequests.delete(updatedTag.name);
    }

    public remove(tagName: string, deleteFromForums: boolean) {
        const queue = this.ensure();
        const index = queue.working.findIndex(tag => tag.name === tagName);
        if (index === -1) {
            throw new Error(`Global tag "${tagName}" not found in queue.`);
        }

        queue.working.splice(index, 1);
        const baseName = resolveOriginalName(tagName, queue.renameMap);
        queue.renameMap.delete(tagName);

        const baseNames = new Set(queue.snapshot.map(t => t.name));
        if (deleteFromForums && baseNames.has(baseName)) {
            queue.deleteRequests.add(baseName);
        } else {
            queue.deleteRequests.delete(baseName);
        }
    }

    public clear() {
        this.state = undefined;
    }

    /**
     * Applies the queued changes and empties the queue.
     * @returns false when nothing was queued or the queue changes nothing (it is emptied either way).
     */
    public async applyPending(): Promise<boolean> {
        if (!this.state) {
            return false;
        }

        const { snapshot, working, renameMap, deleteRequests } = this.state;
        const tagsMatch = snapshot.length === working.length && snapshot.every((tag, index) => {
            const other = working[index];
            return tag.name === other.name &&
                tag.moderated === other.moderated &&
                tag.emoji === other.emoji &&
                tag.colorWeb === other.colorWeb &&
                tag.colorMod === other.colorMod;
        });

        if (tagsMatch && renameMap.size === 0 && deleteRequests.size === 0) {
            this.clear();
            return false;
        }

        const workingNames = new Set(working.map(t => t.name));
        const filteredRenames = new Map<string, string>();
        for (const [newName, oldName] of renameMap.entries()) {
            if (workingNames.has(newName)) {
                filteredRenames.set(newName, oldName);
            }
        }

        const filteredDeletes = new Set<string>();
        deleteRequests.forEach(name => {
            if (!workingNames.has(name)) {
                filteredDeletes.add(name);
            }
        });

        await this.apply(working, { renamedFromMap: filteredRenames, deleteRemovedTagNames: filteredDeletes });
        this.clear();
        return true;
    }
}
