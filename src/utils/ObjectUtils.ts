/** Plain data: copying, comparing, and list helpers. */

export function deepClone<T>(obj: T): T {
    return JSON.parse(JSON.stringify(obj)) as T;
}

/** Whether two JSON-like values are equal key by key and element by element (key order does not matter). */
export function areObjectsIdentical<T>(obj1: T, obj2: T): boolean {
    // walk
    const stack: [unknown, unknown][] = [[obj1, obj2]];
    while (stack.length > 0) {
        const pair = stack.pop();
        if (!pair) break;
        const [a, b] = pair;

        if (a === b) continue; // same reference or both null

        if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
            return false; // different types or one is null
        }

        if (Array.isArray(a) !== Array.isArray(b)) {
            return false; // one is array, the other is not
        }

        if (Array.isArray(a) && Array.isArray(b)) {
            if (a.length !== b.length) {
                return false; // different array lengths
            }
            for (let i = 0; i < a.length; i++) {
                stack.push([a[i], b[i]]); // push each element for comparison
            }
        } else {
            const recordA = a as Record<string, unknown>;
            const recordB = b as Record<string, unknown>;
            const keysA = Object.keys(recordA);
            const keysB = Object.keys(recordB);

            if (keysA.length !== keysB.length) {
                return false; // different number of keys
            }

            for (const key of keysA) {
                if (!Object.hasOwn(recordB, key)) {
                    return false; // key exists in a but not in b
                }
                stack.push([recordA[key], recordB[key]]); // push each value for comparison
            }
        }
    }
    return true; // all keys and values match
}

export function chunkArray<T>(array: T[], chunkSize: number): T[][] {
    const results: T[][] = [];
    for (let i = 0; i < array.length; i += chunkSize) {
        results.push(array.slice(i, i + chunkSize));
    }
    return results;
}

export function mergeTwoArraysUnique<T>(array1: T[], array2: T[]): T[] {
    const set = new Set<T>(array1);
    for (const item of array2) {
        set.add(item);
    }
    return Array.from(set);
}

export function reorderToPreserveOldOrder<T>(oldList: T[], newList: T[]): T[] {
    const newListWithOrder = newList.map(item => ({ item, index: oldList.findIndex(oldItem => oldItem === item) }));
    newListWithOrder.sort((a, b) => {
        if (a.index === -1 && b.index === -1) {
            return 0; // Both are new, keep original order
        } else if (a.index === -1) {
            return 1; // a is new, put after b
        } else if (b.index === -1) {
            return -1; // b is new, put after a
        } else {
            return a.index - b.index; // Both exist, preserve original order
        }
    });
    return newListWithOrder.map(entry => entry.item);
}
