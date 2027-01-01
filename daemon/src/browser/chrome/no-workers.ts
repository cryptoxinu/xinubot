import type { Browser, BrowserContext, BrowserContextOptions } from 'playwright-core';

/**
 * A worker that several pages share has no page of its own, so the guard of a page is not asked about what it sends. One
 * for a site begins nowhere here (`serviceWorkers`), and the other kind has no name by which a page could begin it.
 */
export const NO_SHARED = 'delete globalThis.SharedWorker;';

const WITHOUT = new WeakSet<BrowserContext>();

/** An empty context in which a page has only workers of its own. Nothing else makes one that counts as such. */
export async function contextWithoutWorkers(
  browser: Pick<Browser, 'newContext'>,
  o: BrowserContextOptions,
): Promise<BrowserContext> {
  const context = await browser.newContext({ ...o, serviceWorkers: 'block' });
  try {
    await context.addInitScript(NO_SHARED);
  } catch (e) {
    await context.close().catch(() => undefined);
    throw e;
  }
  WITHOUT.add(context);
  return context;
}
/** Whether that holds for it, and none is there all the same. */
export const hasNoWorkers = (context: BrowserContext): boolean =>
  WITHOUT.has(context) && context.serviceWorkers().length === 0;
