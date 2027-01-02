import type { TestContext } from 'node:test';
import type { Two } from './two-providers.ts';

/**
 * Makes `one` a model of a vendor, so `fetch` asks it, and the server of the test answers for that vendor. The answer lets
 * the next connections to it break, before anything came back on them.
 */
export function breakingVendor(t: TestContext, lab: Two): (code: string, times: number) => void {
  const here = lab.server.baseUrl('anthropic');
  const away = here.replace(new URL(here).origin, 'https://one.example');
  lab.f.store?.tx((tx) =>
    tx
      .prepare("UPDATE accounts SET config = json_set(config, '$.provider.baseUrl', ?) WHERE id = ?")
      .run([away, lab.first]),
  );
  const real = globalThis.fetch;
  let breaks = { code: '', left: 0 };
  t.mock.method(globalThis, 'fetch', (...[to, init]: Parameters<typeof fetch>) => {
    const { code } = breaks;
    if (breaks.left-- > 0)
      return Promise.reject(
        new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) }),
      );
    return real((to instanceof Request ? to.url : String(to)).replace(away, here), init);
  });
  return (code, times) => void (breaks = { code, left: times });
}
