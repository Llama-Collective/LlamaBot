/**
 * Runs pieces of work one after another, in the order they arrive. A piece may say how long it waits for earlier
 * work before running anyway (alongside it), for callers with a deadline such as a Discord interaction. Not
 * reentrant: work that itself calls run on the same queue (with no wait limit) waits for itself.
 */
export class WorkQueue {
    private tail: Promise<void> = Promise.resolve();
    private running = 0;

    /** Work that has started waiting or running and not finished. */
    get inFlight(): number {
        return this.running;
    }

    async run<T>(work: () => Promise<T>, maxWaitMs: number = Infinity): Promise<T> {
        this.running++;
        const previous = this.tail;
        let finished!: () => void;
        const done = new Promise<void>(resolve => { finished = resolve; });
        this.tail = previous.then(() => done);
        try {
            if (maxWaitMs === Infinity) {
                await previous;
            } else {
                let timer: NodeJS.Timeout | undefined;
                await Promise.race([previous, new Promise<void>(resolve => { timer = setTimeout(resolve, maxWaitMs); })]);
                clearTimeout(timer);
            }
            return await work();
        } finally {
            finished();
            this.running--;
        }
    }
}
