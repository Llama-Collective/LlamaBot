export type DataRecord = {
    id: string;
    data: any;
    expiresAt: number;
}

export class TempDataStore {
    entries: Map<string, DataRecord> = new Map();
    intervalId: NodeJS.Timeout | null = null;
    constructor(interval: number = 1000) {
        this.intervalId = setInterval(() => {
            this.cleanupExpiredEntries();
        }, interval).unref();
    }

    getNewId(): string {
        while (true) {
            const candidate = Math.random().toString(36).substring(
                2, 15);
            if (!this.entries.has(candidate)) {
                return candidate;
            }
        }
    }

    addEntry(id: string, data: any, expiresInMs: number): void {
        const expiresAt = Date.now() + expiresInMs;
        this.entries.set(id, { id, data, expiresAt });
    }

    getEntry(id: string): DataRecord | undefined {
        const entry = this.entries.get(id);
        if (entry && entry.expiresAt <= Date.now()) {
            this.entries.delete(id);
            return;
        }
        return entry;
    }

    removeEntry(id: string): void {
        this.entries.delete(id);
    }

    cleanupExpiredEntries(): void {
        const now = Date.now();
        const toDelete: string[] = [];
        for (const [id, record] of this.entries) {
            if (record.expiresAt <= now) {
                toDelete.push(id);
            }
        }
        for (const id of toDelete) {
            this.entries.delete(id);
        }
    }
}