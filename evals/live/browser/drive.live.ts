// Drives the real browser service on this Mac, with invented sites on loopback: no account, no model and no internet.
// By hand on the host, with the owner's go-ahead (README.md beside this).
import { availableParallelism, loadavg, uptime } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { macBrowserSystem } from '../../../daemon/src/browser/chrome/system.ts';
import { TABS_IN_ALL } from '../../../daemon/src/browser/line.ts';
import { MEMORY_LIMIT } from '../../../daemon/src/browser/running.ts';
import { IDLE_MS } from '../../../daemon/src/browser/tabs.ts';
import {
  type BrowserLab,
  browserLab,
  factsOf,
  outlineOf,
  refIn,
} from '../../../daemon/test/support/browser-lab.ts';
import { Ends } from '../../../daemon/test/support/chrome-lab.ts';
import type { AtWork } from '../../../daemon/test/support/engine-start.ts';

const { values } = parseArgs({
  options: {
    /** How the Mac stands, for the report: `locked, lid closed`. */
    state: { type: 'string', default: 'as found' },
    rounds: { type: 'string', default: '10' },
    /** How long three tabs stay at work for the memory limit. */
    minutes: { type: 'string', default: '30' },
    /** On a Mac that somebody works at. The gate asks for windows. */
    headless: { type: 'boolean', default: false },
  },
});
const [rounds, minutes] = [Number(values.rounds), Number(values.minutes)];
if (!(rounds > 0) || !(minutes >= 0)) throw new Error('--rounds and --minutes take numbers');

const HOSTS = ['shop.example.com', 'news.example.org', 'docs.example.net', 'blog.example.com'] as const;
const GB = 1024 ** 3;
const MARGIN_MS = 20_000;
interface Row {
  check: string;
  passed: boolean;
  seen: Record<string, unknown>;
}
const rows: Row[] = [];
const note = (check: string, passed: boolean, seen: Record<string, unknown>): void => {
  rows.push({ check, passed, seen });
  console.log(`${passed ? 'pass' : 'FAIL'}  ${check}  ${JSON.stringify(seen)}`);
};
const middle = (all: number[]): number =>
  Math.round(all.toSorted((a, b) => a - b)[Math.floor(all.length / 2)] ?? 0);

/** One page of a shop, which no other request gets: a picture or an outline of before is told from it. */
const shelf = (n: number, more = ''): string => `<!doctype html><title>Shelf ${n}</title>
  <body style="background:hsl(${(n * 47) % 360} 80% 60%)"><h1>Shelf ${n}</h1>
  <label>Size <select aria-label=Size><option>Small<option>Large</select></label>
  <form action=/find><input type=search name=q aria-label=Search><button>Search</button></form>
  <a href="/shelf/${n + 1}">Next shelf</a>${more}`;

/** The steps of a bot, round after round, and whether each saw the page of this moment. */
async function drive(x: BrowserLab): Promise<void> {
  const took: Record<string, number[]> = {};
  const failed: string[] = [];
  const pictures = new Set<string>();
  let steps = 0;
  const step = async <T>(
    name: string,
    act: () => Promise<T>,
    isRight: (v: T) => boolean,
  ): Promise<T | null> => {
    steps += 1;
    const from = performance.now();
    try {
      const v = await act();
      (took[name] ??= []).push(performance.now() - from);
      if (!isRight(v)) failed.push(name);
      return v;
    } catch (e) {
      failed.push(`${name}: ${e instanceof Error ? e.message.slice(0, 200) : 'unknown'}`);
      return null;
    }
  };
  for (let i = 0; i < rounds; i++) {
    const w = await x.p.atWork();
    const host = HOSTS[i % HOSTS.length] ?? HOSTS[0];
    const n = i * 10;
    const opened = await step(
      'open',
      () => x.open(w, `https://${host}/shelf/${n}`),
      (o) => o.outline.includes(`Shelf ${n}`),
    );
    if (opened !== null) {
      const { tab } = opened.facts;
      const again = await step(
        'snapshot',
        () => x.b(w, 'snapshot', { tab }),
        (c) => outlineOf(c).includes(`Shelf ${n}`),
      );
      const facts = again === null ? opened.facts : factsOf(again);
      const outline = again === null ? opened.outline : outlineOf(again);
      const next = refIn(outline, 'link', 'Next shelf');
      await step(
        'follow a link',
        () => x.act(w, facts, { kind: 'click', ref: next }),
        (c) => outlineOf(c).includes(`Shelf ${n + 1}`),
      );
      await step(
        'picture',
        () => x.b(w, 'screenshot', { tab }),
        (c) => {
          const picture = c.content.find((b) => b.type === 'image');
          const isNew = picture !== undefined && !pictures.has(picture.blob);
          if (picture !== undefined) pictures.add(picture.blob);
          return isNew;
        },
      );
      const page = x.browser.tabs.get(tab).page?.page;
      await step(
        'is drawn although nobody sees it',
        async () => page?.evaluate('[document.visibilityState, devicePixelRatio].join()'),
        (v) => v === 'visible,1',
      );
      await step(
        'close',
        () => x.b(w, 'close', { tab }),
        (c) => c.isError !== true,
      );
    }
    await w.end();
  }
  const ms = Object.fromEntries(Object.entries(took).map(([k, v]) => [k, middle(v)]));
  note('drive', failed.length === 0, { steps, failed, ms });
}

/** Three tabs on four sites that take memory, for as long as was asked. */
async function memory(x: BrowserLab): Promise<void> {
  const until = performance.now() + minutes * 60_000;
  const w: AtWork = await x.p.atWork();
  const chrome = await x.browser.running.need('work');
  const { pid } = process;
  let [most, daemon, turns] = [0, 0, 0];
  const own = () => x.browser.take({ runId: null, space: 'work', as: 'public' });
  const tabs = [];
  for (let i = 0; i < TABS_IN_ALL; i++) tabs.push(await own());
  do {
    await Promise.all(
      tabs.map((o, i) =>
        x.browser.visit(o, `https://${HOSTS[(turns + i) % HOSTS.length] ?? ''}/heavy/${turns}`),
      ),
    );
    most = Math.max(most, await chrome.memory());
    daemon = Math.max(daemon, await macBrowserSystem.footprint([pid]));
    turns += 1;
    await sleep(Math.min(2000, Math.max(0, until - performance.now())));
  } while (performance.now() < until);
  const isSame = x.browser.running.chrome === chrome;
  for (const o of tabs) await x.browser.drop(o);
  const gb = (n: number): number => Math.round((n / GB) * 100) / 100;
  note('memory', isSame && most < MEMORY_LIMIT, {
    ...{
      tabs: TABS_IN_ALL,
      minutes,
      turns,
      chromeGb: gb(most),
      limitGb: gb(MEMORY_LIMIT),
      daemonGb: gb(daemon),
    },
    startedAnew: !isSame,
  });
  await w.end();
}

async function ends(x: BrowserLab, root: string): Promise<void> {
  const left = () => macBrowserSystem.processesOf(join(root, 'profiles'));
  const w = await x.p.atWork();
  await x.open(w, `https://${HOSTS[0]}/shelf/1`);
  const from = performance.now();
  await x.browser.pause();
  const ms = Math.round(performance.now() - from);
  note('pause', ms < 2000 && (await left()).length === 0, { ms });
  const { facts } = await x.open(w, `https://${HOSTS[0]}/shelf/2`);
  await x.b(w, 'close', { tab: facts.tab });
  await w.end();
  await sleep(IDLE_MS + MARGIN_MS);
  note('nothing runs two minutes after the last use', (await left()).length === 0, {
    processes: (await left()).length,
  });
}

const all = new Ends();
try {
  const x = await browserLab(all, { ads: ['a.example.net'], headless: values.headless });
  const numberIn = (path: string): number => Number(/\d+$/.exec(path)?.[0] ?? 0);
  for (let n = 0; n <= rounds * 10 + 1; n++) x.web.set(`/shelf/${n}`, { body: shelf(n) });
  const heavy = `<script>window.kept = Array.from({ length: 200 }, (_, i) => 'x'.repeat(100_000) + i)</script>`;
  for (const path of Array.from({ length: Math.ceil(minutes * 30) + 1 }, (_, i) => `/heavy/${i}`))
    x.web.set(path, { body: shelf(numberIn(path), heavy) });
  note('the Mac', true, {
    ...{ state: values.state, headless: values.headless, chrome: x.browser.running.version },
    ...{
      load: Math.round(loadavg()[0] ?? 0),
      cores: availableParallelism(),
      upHours: Math.round(uptime() / 3600),
    },
  });
  await drive(x);
  await memory(x);
  await ends(x, x.p.f.dir.root);
} finally {
  await all.run();
}
process.exitCode = rows.every((r) => r.passed) ? 0 : 1;
