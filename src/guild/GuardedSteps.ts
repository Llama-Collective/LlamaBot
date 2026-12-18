/** One named step of a sequence that must go on when a step fails (guild start-up, the save loop, flushing). */
export type GuardedStep = readonly [name: string, run: () => unknown];

/**
 * Runs the steps one after another, awaiting each. A step that throws (or rejects) is reported to onError with its
 * name, and the next step still runs; this never throws itself unless onError does.
 */
export async function runGuardedSteps(steps: readonly GuardedStep[], onError: (name: string, error: unknown) => void): Promise<void> {
    for (const [name, run] of steps) {
        try {
            await run();
        } catch (e) {
            onError(name, e);
        }
    }
}
