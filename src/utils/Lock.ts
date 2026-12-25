import { AsyncLocalStorage } from 'node:async_hooks';

/** One holding of the lock, as seen by the async work running inside runExclusive. */
type Holding = { active: boolean };

/**
 * A FIFO mutex for async work. It is not reentrant: work that holds the lock must call helpers that expect the lock
 * to be held, never runExclusive again (that would wait for itself forever).
 *
 * Use runExclusive: it releases the lock however the work ends. A release obtained from acquire works once; a second
 * call is ignored and logged, so a double release can never let two holders in.
 */
export class Lock {
    private locked = false;
    private waiting: Array<() => void> = [];
    private readonly holdings = new AsyncLocalStorage<Holding>();

    constructor(private readonly name: string = 'lock') { }

    /**
     * Waits for the lock and returns the function that releases it. The release works once; later calls log an
     * error and do nothing. Prefer runExclusive, which cannot leak the lock and lets assertHeld see the holder.
     */
    async acquire(): Promise<() => void> {
        await new Promise<void>((resolve) => {
            if (!this.locked) {
                this.locked = true;
                resolve();
            } else {
                this.waiting.push(resolve);
            }
        });
        let released = false;
        return () => {
            if (released) {
                console.error(new Error(`${this.name}: released twice; the second release is ignored`));
                return;
            }
            released = true;
            this.handOver();
        };
    }

    /** Runs `work` holding the lock and releases it when `work` settles, whether it returns or throws. */
    async runExclusive<T>(work: () => Promise<T> | T): Promise<T> {
        const release = await this.acquire();
        const holding: Holding = { active: true };
        try {
            return await this.holdings.run(holding, work);
        } finally {
            // Work started inside and still running after this point (not awaited) no longer counts as a holder.
            holding.active = false;
            release();
        }
    }

    /** Whether anyone holds the lock. */
    isLocked(): boolean {
        return this.locked;
    }

    /**
     * Whether the calling async work runs inside a runExclusive of this lock that has not finished yet. (Work that a
     * holder started without awaiting also counts while that holder still runs: async context cannot tell them apart.)
     */
    isHeldByCurrentContext(): boolean {
        return this.locked && this.holdings.getStore()?.active === true;
    }

    /** Throws unless the calling async work holds the lock (see isHeldByCurrentContext). */
    assertHeld(operation: string): void {
        if (!this.isHeldByCurrentContext()) {
            throw new Error(`${operation} must run while holding the ${this.name}`);
        }
    }

    private handOver(): void {
        const next = this.waiting.shift();
        if (next) {
            // The lock stays locked and passes straight to the next waiter.
            next();
        } else {
            this.locked = false;
        }
    }
}
