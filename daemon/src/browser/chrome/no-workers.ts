import type { Browser, BrowserContext, BrowserContextOptions, Page } from 'playwright-core';

// A worker that several pages share has no page of its own, so the guard of a page is not asked about what it sends. One
// for a site (`service_worker`) begins nowhere in the empty context of a run. The other kind (`shared_worker`) may, as in
// any Chrome, and while one is there no page is kept to one site.

const WITHOUT = new WeakSet<BrowserContext>();

/** An empty context in which no service worker begins. Nothing else makes one that counts as such. */
export async function contextWithoutWorkers(
  browser: Pick<Browser, 'newContext'>,
  o: BrowserContextOptions,
): Promise<BrowserContext> {
  const context = await browser.newContext({ ...o, serviceWorkers: 'block' });
  WITHOUT.add(context);
  return context;
}
/** Whether that holds for it, and none is there all the same. */
export const hasNoWorkers = (context: BrowserContext): boolean =>
  WITHOUT.has(context) && context.serviceWorkers().length === 0;

/** Whether a shared worker is at work in the context of this page. `name`: what Chrome calls the page. */
export async function hasSharedWorker(page: Page, name: string): Promise<boolean> {
  const browser = page.context().browser();
  // Who cannot be asked has not said that there is none.
  if (browser === null) return true;
  const cdp = await browser.newBrowserCDPSession();
  try {
    const { targetInfos } = await cdp.send('Target.getTargets');
    const own = targetInfos.find((x) => x.targetId === name)?.browserContextId;
    if (own === undefined) return true;
    return targetInfos.some((x) => x.type === 'shared_worker' && (x.browserContextId ?? own) === own);
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}
