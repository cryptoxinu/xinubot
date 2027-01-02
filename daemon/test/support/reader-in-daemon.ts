/**
 * For a daemon in a process of its own (`node --import`): its reader is one that a test plays. The variable
 * `XINU_TEST_READER` says what it answers; without a value it reads for ever.
 */
import { registerHooks } from 'node:module';

registerHooks({
  resolve(name, context, next) {
    const found = next(name, context);
    return found.url.endsWith('/src/vault/reader/local.ts')
      ? { ...found, url: new URL('./played-reader.ts', import.meta.url).href, shortCircuit: true }
      : found;
  },
});
