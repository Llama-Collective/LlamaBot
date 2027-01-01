/**
 * Per-archive feature flags for the Crea integration (plans/CREA_LLAMABOT_DEVICE_TESTING_2026-12-17.md §16.1,
 * decision 103). Every new behaviour ships behind one, off by default, so an archive looks unchanged until its admins
 * turn the feature on. The set is closed: a stored name that is not listed here is ignored (and kept on disk).
 */
export const CREA_FEATURES = {
    /** The "Test with Crea" button and the signed grants behind it (M2). */
    testWithCrea: "Test submissions in Crea with the archive's shared testing budget",
    /** A published entry carries its submission's tested Crea session, pruned by an editor (M5). */
    publishToCrea: "Publish each submission's tested Crea session with its archive entry",
} as const;

export type CreaFeature = keyof typeof CREA_FEATURES;

export function isCreaFeature(name: string): name is CreaFeature {
    return Object.prototype.hasOwnProperty.call(CREA_FEATURES, name);
}

/** The enabled features among stored names, in the order they are listed above. */
export function enabledCreaFeatures(stored: readonly string[]): CreaFeature[] {
    const set = new Set(stored);
    return (Object.keys(CREA_FEATURES) as CreaFeature[]).filter(feature => set.has(feature));
}
