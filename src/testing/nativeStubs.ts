/**
 * Import first in a test whose subject pulls in the bot's whole module graph. hnswlib-node is a native addon that need
 * not be built for the Node running the tests, and nothing tested uses embeddings: it resolves to an empty stand-in.
 * Import the subject after this, with `await import(...)`, since static imports are resolved before this file runs.
 */
import { registerHooks } from 'node:module';

const HNSW_STUB = 'data:text/javascript,' + encodeURIComponent('export class HierarchicalNSW {} export default { HierarchicalNSW };');
registerHooks({
    resolve(specifier, context, next) {
        if (specifier === 'hnswlib-node') {
            return { url: HNSW_STUB, format: 'module', shortCircuit: true };
        }
        return next(specifier, context);
    },
});
