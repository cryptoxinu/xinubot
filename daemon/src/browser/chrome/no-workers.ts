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

/** What Chrome has in the context of this page beside it. `name`: what Chrome calls the page. Null: nobody can say. */
async function besideOf(page: Page, name: string): Promise<{ targetId: string; type: string }[] | null> {
  const browser = page.context().browser();
  if (browser === null) return null;
  const cdp = await browser.newBrowserCDPSession();
  try {
    const { targetInfos } = await cdp.send('Target.getTargets');
    const own = targetInfos.find((x) => x.targetId === name)?.browserContextId;
    if (own === undefined) return null;
    return targetInfos.filter((x) => x.targetId !== name && (x.browserContextId ?? own) === own);
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}
/** Whether a shared worker is at work there. Who cannot be asked has not said that there is none. */
export const hasSharedWorker = async (page: Page, name: string): Promise<boolean> =>
  (await besideOf(page, name))?.some((x) => x.type === 'shared_worker') ?? true;
/** The names of the other pages there, from the moment that Chrome has made one and until it is gone. */
export const pagesBeside = async (page: Page, name: string): Promise<string[] | null> =>
  (await besideOf(page, name))?.flatMap((x) => (x.type === 'page' ? [x.targetId] : [])) ?? null;
