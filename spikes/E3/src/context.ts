import type { BrowserContext } from 'playwright-core';
import type { TestProxy } from './proxy.ts';
import { launch, prime, type Running } from './launch.ts';

/** First way: a context of its own in the running Chrome, with a credential of its own. */
export async function emptyBeside(chrome: Running, proxy: TestProxy, label: string): Promise<BrowserContext> {
  const browser = chrome.context.browser();
  if (browser === null) throw new Error('the library gives no browser for a persistent profile');
  const context = await browser.newContext({ proxy: { server: proxy.server }, acceptDownloads: false, viewport: null });
  const page = await context.newPage();
  await prime(page, proxy.issue(label));
  await page.close();
  return context;
}
/** Second way: another Chrome on a folder that the caller deletes. */
export const emptyApart = (folder: string, proxy: TestProxy, label: string, extra: string[]): Promise<Running> =>
  launch({ profile: folder, proxy, credential: proxy.issue(label), extra });
