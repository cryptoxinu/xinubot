import type { Page } from 'playwright-core';
import { FIXTURES, SITE, type Fixtures } from './fixtures.ts';
import { decode } from './png.ts';
import { Refs, refOf } from './refs.ts';

export interface Tally {
  passed: number;
  total: number;
  failed: string[];
  ms: Record<'open' | 'snapshot' | 'action' | 'screenshot', number[]>;
  blankOrStale: number;
}
export const tally = (): Tally => ({ passed: 0, total: 0, failed: [], ms: { open: [], snapshot: [], action: [], screenshot: [] }, blankOrStale: 0 });

async function step<T>(t: Tally, name: string, kind: keyof Tally['ms'], what: () => Promise<T>, good: (v: T) => boolean = () => true): Promise<T | undefined> {
  t.total++;
  const from = performance.now();
  try {
    const v = await what();
    t.ms[kind].push(performance.now() - from);
    if (good(v)) t.passed++;
    else t.failed.push(`${name}: wrong result`);
    return v;
  } catch (e) {
    t.failed.push(`${name}: ${String(e).split('\n')[0]?.slice(0, 160)}`);
    return undefined;
  }
}

/** Until what the page holds now has been drawn. A page that draws nothing gets a second, no more. */
export const twoFrames = (page: Page): Promise<unknown> =>
  page.evaluate(() => Promise.race([new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))), new Promise((ok) => setTimeout(ok, 1000))]));

/** Paints the mark in a colour nobody could guess and looks for it in the picture: fresh, and drawn. */
export async function freshScreenshot(page: Page, t: Tally, name: string, settled = false): Promise<void> {
  const c = [0, 0, 0].map(() => 20 + Math.floor(Math.random() * 215)) as [number, number, number];
  // A page that did not load has no mark. That is a wrong picture and no reason to end the run.
  const painted = await page.evaluate((v) => (globalThis as unknown as { mark: (c: string) => void }).mark(`rgb(${v.join()})`), c).then(() => true, () => false);
  if (!painted) {
    t.total++;
    t.blankOrStale++;
    t.failed.push(`${name}: no page to paint at ${page.url().slice(0, 60)}`);
    return;
  }
  if (settled) await twoFrames(page);
  await step(t, `${name} screenshot`, 'screenshot', () => page.screenshot(), (png) => {
    const p = decode(png);
    const [got, colours] = [p.at(10, 10), p.colours()];
    const good = got.every((v, i) => Math.abs(v - c[i]!) <= 2) && colours > 3;
    if (!good) {
      t.blankOrStale++;
      t.failed.push(`${name}: painted ${c.join()}, saw ${got.join()}, ${colours} colours, ${p.width} by ${p.height}`);
    }
    return good;
  });
}

export async function driveFixture(page: Page, refs: Refs, name: string, fx: Fixtures, t: Tally): Promise<void> {
  await step(t, `${name} open`, 'open', () => page.goto(`${SITE}/${name}`, { waitUntil: 'load', timeout: 30_000 }), (r) => r?.status() === 200);
  const s = await step(t, `${name} snapshot`, 'snapshot', () => refs.snapshot(), (v) => v.text.includes('Press me'));
  if (s) {
    await step(t, `${name} click`, 'action', () => refs.act(s.id, refOf(s.text, 'button', 'Press me'), (l) => l.click({ timeout: 10_000 })));
    await step(t, `${name} clicked`, 'snapshot', () => refs.snapshot(), (v) => v.text.includes('Pressed'));
  }
  await step(t, `${name} scroll`, 'action', () => page.mouse.wheel(0, 300));
  await freshScreenshot(page, t, name, true);
  if (name === 'form') {
    const before = fx.submits;
    const f = await refs.snapshot();
    await step(t, 'form type', 'action', () => refs.act(f.id, refOf(f.text, 'textbox', 'Name'), (l) => l.pressSequentially('Invented Person', { timeout: 10_000 })));
    await step(t, 'form note', 'action', () => refs.act(f.id, refOf(f.text, 'textbox', 'Note'), (l) => l.fill('A note', { timeout: 10_000 })));
    await step(t, 'form submit', 'action', async () => {
      await refs.act(f.id, refOf(f.text, 'button', 'Send the form'), (l) => l.click({ timeout: 10_000 }));
      await page.waitForURL('**/submit', { timeout: 10_000 });
    }, () => fx.submits === before + 1);
  }
}
export async function drivePublic(page: Page, refs: Refs, url: string, n: number, t: Tally): Promise<void> {
  const name = `public ${n}`;
  await step(t, `${name} open`, 'open', () => page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 }), (r) => r !== null && r.status() < 400);
  await page.waitForTimeout(2000);
  await step(t, `${name} snapshot`, 'snapshot', () => refs.snapshot(), (v) => v.text.length > 1000);
  await step(t, `${name} scroll`, 'action', () => page.mouse.wheel(0, 600));
  await twoFrames(page).catch(() => undefined);
  await step(t, `${name} screenshot`, 'screenshot', () => page.screenshot({ timeout: 30_000 }), (png) => {
    const good = decode(png).colours() > 20;
    if (!good) t.blankOrStale++;
    return good;
  });
}
export async function driveAll(page: Page, refs: Refs, fx: Fixtures, pages: string[], t: Tally): Promise<void> {
  for (const f of FIXTURES) await driveFixture(page, refs, f, fx, t);
  for (const [i, u] of pages.entries()) await drivePublic(page, refs, u, i + 1, t);
}
