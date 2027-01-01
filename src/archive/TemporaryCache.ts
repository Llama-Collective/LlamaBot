export const Empty = Symbol("Empty");

export class TemporaryCache<T> {
    private cache: T | typeof Empty = Empty;
    private timeoutHandle: NodeJS.Timeout | null = null;
    private loadingPromise: Promise<T> | null = null;

    constructor(private readonly durationMs: number, private readonly loadFunction: () => Promise<T>) {}

    public async get(): Promise<T> {
        if (this.cache !== Empty) {
            this.resetTimeout();
            return this.cache;
        }
        if (this.loadingPromise) return this.loadingPromise;

        // An explicit set or clear can supersede a slow read. All its waiters
        // follow the new value, and a failed current read can be retried.
        const pending: Promise<T> = this.loadFunction().then(value => {
            if (this.loadingPromise !== pending) return this.get();
            this.set(value);
            return value;
        }, error => {
            if (this.loadingPromise !== pending) return this.get();
            this.loadingPromise = null;
            throw error;
        });
        this.loadingPromise = pending;
        return pending;
    }

    public set(value: T): void {
        this.loadingPromise = null;
        this.cache = value;
        this.resetTimeout();
    }

    public clear(): void {
        this.cache = Empty;
        this.loadingPromise = null;
        if (this.timeoutHandle) {
            clearTimeout(this.timeoutHandle);
            this.timeoutHandle = null;
        }
    }

    private resetTimeout(): void {
        if (this.timeoutHandle) clearTimeout(this.timeoutHandle);
        this.timeoutHandle = setTimeout(() => this.clear(), this.durationMs).unref();
    }
}
