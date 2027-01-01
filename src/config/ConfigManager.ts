import fs from 'fs/promises';
import { copyManagedFile, writeFileAtomic } from '../utils/AtomicFile.js';
import { safeWorkspacePath } from '../utils/SafePath.js';

/** Whether a stored value has the shape a Config expects. */
export type Accepts = (value: unknown) => boolean;

export const isString: Accepts = value => typeof value === 'string';
export const isNumber: Accepts = value => typeof value === 'number' && Number.isFinite(value);
export const isBoolean: Accepts = value => typeof value === 'boolean';
export const isArray: Accepts = value => Array.isArray(value);
export const isObject: Accepts = value => typeof value === 'object' && value !== null && !Array.isArray(value);
export const isArrayOrNull: Accepts = value => value === null || Array.isArray(value);
export const isObjectOrNull: Accepts = value => value === null || isObject(value);
export const isOneOf = (values: readonly unknown[]): Accepts => value => values.includes(value);

/** The check a Config gets when it names none: the kind of its default value. */
function acceptsLike(defaultValue: unknown): Accepts {
    if (typeof defaultValue === 'string') return isString;
    if (typeof defaultValue === 'number') return isNumber;
    if (typeof defaultValue === 'boolean') return isBoolean;
    if (Array.isArray(defaultValue)) return isArray;
    if (isObject(defaultValue)) return isObject;
    throw new Error('A Config whose default is null or undefined must say what it accepts');
}

/**
 * One setting in a JSON document: its key, its default, and the shape a stored value must have. A stored value
 * of another shape is not used (the default is) but is kept in the file untouched.
 */
export class Config<T> {
    readonly id: string;
    readonly default: T;
    readonly accepts: Accepts;
    constructor(id: string, defaultValue: T, accepts?: Accepts) {
        this.id = id;
        this.default = defaultValue;
        this.accepts = accepts ?? acceptsLike(defaultValue);
    }
}

/**
 * A JSON document of settings (a guild's config.json, a submission.json, an archive's config.json).
 *
 * The file's format is kept exactly: every key, including keys no Config names, is written back in its order as
 * `JSON.stringify(document, null, 2)`. A file that cannot be read or is not a JSON object is never saved over: it
 * is copied aside, the document starts from defaults, and every save is refused, so the original is there to be
 * repaired. Saves are atomic and happen only when the text to write differs from what is on disk, which also
 * catches values changed through an object returned by getConfig.
 */
export class ConfigManager {
    private captureChange?: () => () => void;

    /** The document's entries, in file order. Values are kept as stored, including ones no Config accepts. */
    private configMap = new Map<string, unknown>();

    private readonly configFilePath: string;

    /** The text on disk as last read or written, or null when there is no file. */
    private onDisk: string | null = null;

    /** Atomic writes already run in order. Compare against the last queued
     * snapshot too, so undoing an in-flight edit cannot skip the undo. */
    private pending?: { text: string; write: Promise<void> };

    public get isSaving(): boolean {
        return !!this.pending;
    }

    /** Why the file could not be read, when it could not: saves are then refused. */
    private unreadable: string | null = null;

    /** Keys already reported as holding a value of the wrong shape, so each is reported once. */
    private readonly reported = new Set<string>();

    constructor(filePath: string) {
        this.configFilePath = safeWorkspacePath(filePath);
    }

    /** Capture an immutable value alongside the serialized document, then notify only on a successful write. */
    public setChangeListener(listener: () => void): void;
    public setChangeListener<T>(capture: () => T, listener: (saved: T) => void): void;
    public setChangeListener<T>(capture: () => T, listener?: (saved: T) => void): void {
        this.captureChange = listener ? () => {
            const saved = capture();
            return () => listener(saved);
        } : () => capture;
    }

    /** Why the file could not be read, or null if it was read (or did not exist). */
    public getUnreadableReason(): string | null {
        return this.unreadable;
    }

    /**
     * Loads the document. A missing file is an empty document. Any other failure leaves the file untouched, saves a
     * copy of it beside it, and refuses later saves.
     */
    public async loadConfig(): Promise<this> {
        let text: string;
        try {
            text = await fs.readFile(this.configFilePath, 'utf-8');
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
                this.configMap = new Map();
                this.onDisk = null;
                this.unreadable = null;
                return this;
            }
            await this.markUnreadable(`cannot be read: ${(error as Error).message}`, null);
            return this;
        }
        let parsed: unknown;
        try {
            parsed = JSON.parse(text);
        } catch (error) {
            await this.markUnreadable(`is not valid JSON: ${(error as Error).message}`, text);
            return this;
        }
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            await this.markUnreadable('is not a JSON object', text);
            return this;
        }
        this.configMap = new Map(Object.entries(parsed));
        this.onDisk = text;
        this.unreadable = null;
        return this;
    }

    private async markUnreadable(reason: string, text: string | null): Promise<void> {
        this.configMap = new Map();
        this.onDisk = text;
        this.unreadable = reason;
        let copy = '';
        if (text !== null) {
            const aside = `${this.configFilePath}.unreadable-${new Date().toISOString().replace(/[:.]/g, '-')}`;
            copy = await copyManagedFile(this.configFilePath, aside).then(() => ` A copy is at ${aside}.`, () => '');
        }
        console.error(`Config file ${this.configFilePath} ${reason}. It will not be saved over.${copy}`);
    }

    /** The text a save would write, or null when a save would write nothing. */
    private pendingText(): string | null {
        if (this.unreadable !== null) return null;
        if (!this.pending && this.onDisk === null && this.configMap.size === 0) return null; // Nothing set and no file: create none.
        const text = JSON.stringify(Object.fromEntries(this.configMap), null, 2);
        return !this.pending && text === this.onDisk ? null : text;
    }

    /** Whether the document differs from the file, so a save would write it. */
    public needsSave(): boolean {
        return this.pendingText() !== null;
    }

    /**
     * Each key a Config names whose stored value that Config does not accept. Used by the data replay; values are
     * not changed.
     */
    public rejectedKeys(configs: Iterable<Config<unknown>>): string[] {
        const rejected: string[] = [];
        for (const config of configs) {
            if (this.configMap.has(config.id) && !config.accepts(this.configMap.get(config.id))) rejected.push(config.id);
        }
        return rejected;
    }

    /** Writes the document if its text differs from the file's. Refused, with a log line, for an unreadable file. */
    public async saveConfig(): Promise<void> {
        try {
            await this.saveConfigOrThrow();
        } catch (err) {
            console.error(`Failed to save config to ${this.configFilePath}:`, err);
        }
    }

    /** A caller publishing a reference to a new file must know whether the reference reached disk. */
    public async saveConfigOrThrow(): Promise<void> {
        if (this.unreadable !== null) throw new Error(`The file ${this.unreadable}.`);
        const text = this.pendingText();
        if (text === null) return;
        if (this.pending?.text === text) return this.pending.write;
        const notify = this.captureChange?.();
        const write = writeFileAtomic(this.configFilePath, text).then(() => {
            this.onDisk = text;
            notify?.();
        }).finally(() => {
            if (this.pending?.write === write) this.pending = undefined;
        });
        this.pending = { text, write };
        return write;
    }

    /**
     * The stored value, or a copy of the default when there is none or it has the wrong shape. A stored value is
     * returned as is (not copied): changing it changes the document, and the next save writes it.
     */
    public getConfig<T>(config: Config<T>): T {
        if (this.configMap.has(config.id)) {
            const value = this.configMap.get(config.id);
            if (config.accepts(value)) return value as T;
            if (!this.reported.has(config.id)) {
                this.reported.add(config.id);
                console.error(`Config ${config.id} in ${this.configFilePath} has an unexpected value; using the default. The stored value is kept.`);
            }
        }
        return structuredClone(config.default);
    }

    public isConfigSet<T>(config: Config<T>): boolean {
        return this.configMap.has(config.id);
    }

    public deleteConfig<T>(config: Config<T>): void {
        this.configMap.delete(config.id);
    }

    public setConfig<T>(config: Config<T>, value: T): void {
        this.configMap.set(config.id, value);
        this.reported.delete(config.id);
    }
}
