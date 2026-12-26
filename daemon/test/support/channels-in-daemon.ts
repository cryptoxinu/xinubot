/**
 * For a daemon in a process of its own (`node --import`): it has the made-up channels of the tests. The variable
 * `XINU_TEST_SERVICE` is the port of the service that gets what it sends.
 */
import { registerHooks } from 'node:module';

registerHooks({
  resolve(name, context, next) {
    const found = next(name, context);
    return ['/src/voices/module.ts', '/src/connectors/mail/module.ts'].some((m) => found.url.endsWith(m)) &&
      context.parentURL?.endsWith('/src/modules.ts') === true
      ? { ...found, url: new URL('./voices-with-channels.ts', import.meta.url).href, shortCircuit: true }
      : found;
  },
});
