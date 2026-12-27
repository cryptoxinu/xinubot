import { type ChildProcess, execFileSync, fork } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chrome } from './chrome.ts';
import { type Cost, costOf, processes } from './cost.ts';
import { LINES, Line, type LineName, share } from './line.ts';
import { LEGIBLE, type Scene } from './scenes.ts';
import type { Told } from './server.ts';

// Runs what of E16 needs no person: `node src/lab.ts [q1|q2|q3|q4|q5|q6|all]`. It prints one line for each figure and
// writes them all to $OUT/e16.json. `phone` shows on a simulator (`simulator.sh`), `owner` on a real phone
// (`owner-part.sh`).

const EACH = Number(process.env['SECONDS_EACH'] ?? 60) * 1000;
const SHORT = Math.min(EACH, 20_000);
const OUT = process.env['OUT'] ?? (await mkdtemp(join(tmpdir(), 'e16-out-')));
const sleep = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms));
const at = (list: readonly number[], share: number): number | null => {
  const s = list.filter((n) => n >= 0).sort((a, b) => a - b);
  return s.length === 0 ? null : Math.round(s[Math.min(s.length - 1, Math.floor(s.length * share))] ?? 0);
};
const results: Record<string, unknown>[] = [];
function say(q: string, row: Record<string, unknown>): void {
  results.push({ q, ...row });
  console.log(q, Object.entries(row).map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : String(v)}`).join(' '));
}

/** The process of `serve.ts`. */
class Remote {
  readonly #p: ChildProcess;
  readonly #waiting = new Map<number, { ok: (v: unknown) => void; bad: (e: Error) => void }>();
  #id = 0;
  #hasEnded = false;
  private constructor(p: ChildProcess) {
    this.#p = p;
    p.on('message', (m: { id: number; value?: unknown; error?: string }) => {
      const w = this.#waiting.get(m.id);
      this.#waiting.delete(m.id);
      if (m.error === undefined) w?.ok(m.value);
      else w?.bad(new Error(m.error));
    });
    // Without this the lab would wait for ever for one that has died.
    p.once('exit', (code) => {
      this.#hasEnded = true;
      for (const w of this.#waiting.values()) w.bad(new Error(`the server has ended with ${String(code)}`));
      this.#waiting.clear();
    });
  }
  static async start(): Promise<Remote> {
    const r = new Remote(fork(new URL('serve.ts', import.meta.url)));
    await new Promise((ok, bad) => r.#waiting.set(0, { ok, bad }));
    return r;
  }
  do<T = unknown>(what: string, args?: unknown): Promise<T> {
    const id = ++this.#id;
    return new Promise((ok, bad) => {
      if (this.#hasEnded) return bad(new Error('the server has ended'));
      this.#waiting.set(id, { ok: ok as (v: unknown) => void, bad });
      this.#p.send({ id, what, with: args });
    });
  }
  async end(): Promise<void> {
    await this.do('end');
  }
}
interface Where {
  port: number;
  code: string;
  pid: number;
  chrome: number;
}
interface Stats {
  viewers: { frames: number; bytes: number; dropped: number; trips: number[] }[];
  counts: { frames: number; bytes: number; captures: number };
}

/** A browser with nobody at it, which shows the viewer page as a phone would. */
class Watcher {
  readonly chrome: Chrome;
  readonly #line: Line;
  readonly #url: string;
  readonly #profile: string;
  #session = '';
  private constructor(chrome: Chrome, line: Line, url: string, profile: string) {
    this.chrome = chrome;
    this.#line = line;
    this.#url = url;
    this.#profile = profile;
  }
  static async open(w: Where, line: LineName, window: number): Promise<Watcher> {
    const l = await Line.open(w.port, LINES[line]);
    const profile = await mkdtemp(join(tmpdir(), 'e16-v-'));
    const chrome = await Chrome.start(profile, ['--headless=new']);
    const me = new Watcher(chrome, l, `http://127.0.0.1:${l.port}/viewer?code=${w.code}&window=${window}`, profile);
    me.#session = await chrome.open(me.#url);
    return me;
  }
  async evaluate(code: string): Promise<unknown> {
    return this.chrome.evaluate(this.#session, code);
  }
  /** Until it has shown something. */
  async first(): Promise<number> {
    for (let i = 0; i < 600; i++) {
      const v = await this.evaluate('first');
      if (typeof v === 'number') return v;
      await sleep(50);
    }
    throw new Error('no picture after 30 seconds');
  }
  async close(): Promise<void> {
    await this.chrome.close();
    this.#line.close();
    await rm(this.#profile, { recursive: true, force: true, maxRetries: 5 });
  }
}

const seenOf = (told: Told | undefined): Record<string, number | null> => {
  const seen = told?.seen ?? [];
  const read = seen.filter((f) => f[2] >= 0);
  const [from, to] = [seen[0]?.[5] ?? 0, seen.at(-1)?.[5] ?? 0];
  return {
    shown: seen.length,
    unread: seen.length - read.length,
    fps: to > from ? Math.round(((seen.length - 1) / (to - from)) * 10_000) / 10 : 0,
    delay50: at(read.map((f) => f[2]), 0.5),
    delay95: at(read.map((f) => f[2]), 0.95),
    server50: at(read.map((f) => f[4]), 0.5),
    server95: at(read.map((f) => f[4]), 0.95),
  };
};
/** Watches for this long and says what came. */
async function watch(r: Remote, ms: number): Promise<{ stats: Stats; told: Told[] }> {
  await r.do('clear');
  await sleep(ms);
  const stats = await r.do<Stats>('stats');
  return { stats, told: await r.do<Told[]>('ask') };
}

async function q1(r: Remote): Promise<void> {
  await mkdir(join(OUT, 'legible'), { recursive: true });
  await writeFile(join(OUT, 'legible', 'words.json'), JSON.stringify(LEGIBLE));
  await r.do('play', 'legible');
  await sleep(500);
  for (const edge of [800, 960, 1120, 1280])
    for (const quality of [30, 45, 60, 75, 90]) {
      const file = join(OUT, 'legible', `${edge}-${quality}.jpg`);
      say('q1', { edge, quality, bytes: await r.do('picture', { edge, quality, file }) });
    }
}
async function q2(r: Remote, w: Where): Promise<void> {
  const v = await Watcher.open(w, 'home', 2);
  await v.first();
  for (const scene of ['still', 'scroll', 'photos', 'typing'] as Scene[]) {
    for (const look of [{ edge: 1280, quality: 60, fps: 0 }, { edge: 1280, quality: 60, fps: 10 }, { edge: 960, quality: 60, fps: 10 }, { edge: 1280, quality: 45, fps: 10 }]) {
      const isMain = look.fps === 10 && look.edge === 1280 && look.quality === 60;
      await r.do('look', look);
      await r.do('play', scene);
      for (let turn = 1; turn <= (isMain ? 3 : 1); turn++) {
        await sleep(1500);
        const ms = isMain ? EACH : SHORT;
        const { stats, told } = await watch(r, ms);
        const { frames, bytes } = stats.counts;
        say('q2', { scene, ...look, turn, frames, perSecond: Math.round((frames / ms) * 10_000) / 10, frameBytes: frames === 0 ? 0 : Math.round(bytes / frames), kbps: Math.round((bytes * 8) / ms), ...seenOf(told[0]) });
      }
    }
  }
  await v.close();
  await sleep(500);
  const before = (await r.do<Stats>('stats')).counts.frames;
  await r.do('play', 'scroll');
  await sleep(SHORT);
  say('q2', { scene: 'nobody looks', frames: (await r.do<Stats>('stats')).counts.frames - before });
  for (const scene of ['still', 'scroll'] as Scene[]) {
    await r.do('play', scene);
    // Five times as often as the list would ask, so that a short window holds some.
    await r.do('list', 2000);
    const cost = await costOf({ daemon: w.pid, chrome: w.chrome }, () => sleep(EACH));
    const got = await r.do<{ n: number; bytes: number }>('list', 0);
    say('q2', { scene: `list over ${scene}`, ...got, cost: short(cost) });
  }
}
/** Q3 and Q8: the delay on each line, with one, two and four pictures on their way. */
async function q3(r: Remote, w: Where): Promise<void> {
  for (const line of ['home', 'mobile', 'weak', 'poor'] as LineName[])
    for (const window of [1, 2, 4]) {
      const v = await Watcher.open(w, line, window);
      for (const scene of ['scroll', 'photos', 'typing'] as Scene[]) {
        await r.do('look', { edge: 1280, quality: 60, fps: 15 });
        await r.do('play', scene);
        await v.first();
        await sleep(1500);
        const { stats, told } = await watch(r, SHORT);
        const s = stats.viewers[0];
        say('q3', { line, window, scene, ...seenOf(told[0]), dropped: s?.dropped, kbps: Math.round(((s?.bytes ?? 0) * 8) / SHORT), trip50: at(s?.trips ?? [], 0.5) });
      }
      await v.close();
    }
}
/** Thirty taps in the middle of a still page, one after the other. */
async function tapping(r: Remote, pause: number): Promise<Record<string, number | null>> {
  await r.do('clear');
  for (let i = 0; i < 30; i++) {
    await r.do('tap', { x: 0.5, y: 0.5 });
    await sleep(pause);
  }
  const [told] = await r.do<Told[]>('ask');
  const taps = told?.taps ?? [];
  const [effect, seen] = [taps.map((t) => t[1]), taps.map((t) => t[0])];
  return { taps: taps.length, effect50: at(effect, 0.5), effect95: at(effect, 0.95), seen50: at(seen, 0.5), seen95: at(seen, 0.95) };
}
async function q4(r: Remote, w: Where): Promise<void> {
  await r.do('look', { edge: 1280, quality: 60, fps: 15 });
  for (const line of ['home', 'mobile', 'weak'] as LineName[]) {
    const v = await Watcher.open(w, line, 2);
    await r.do('play', 'still');
    await v.first();
    await sleep(1500);
    say('q4', { line, ...(await tapping(r, LINES[line].trip * 2 + 700)) });
    await v.close();
  }
}
const short = (c: Record<string, Cost>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(c).map(([k, v]) => [k, { cpu: Math.round(v.cpu * 10) / 10, mb: Math.round(v.footprint ?? v.resident) }]),
  );
async function q5(r: Remote, w: Where): Promise<void> {
  const windows = (await processes()).find((p) => p.command.includes('WindowServer'));
  const roots = { daemon: w.pid, chrome: w.chrome, ...(windows === undefined ? {} : { screen: windows.pid }) };
  for (const scene of ['still', 'scroll'] as Scene[]) {
    await r.do('play', scene);
    await sleep(1000);
    say('q5', { scene, viewers: 0, fps: 0, cost: short(await costOf(roots, () => sleep(SHORT))) });
    for (const fps of [5, 10, 15]) {
      if (scene === 'still' && fps !== 10) continue;
      await r.do('look', { edge: 1280, quality: 60, fps });
      const all: Watcher[] = [];
      for (const line of ['home', 'weak', 'stalled'] as LineName[]) {
        if (fps !== 10 && line !== 'home') break;
        all.push(await Watcher.open(w, line, 2));
        if (line === 'home') await all[0]?.first();
        await sleep(2000);
        await r.do('clear');
        const cost = await costOf(roots, () => sleep(EACH));
        const stats = await r.do<Stats>('stats');
        const [told] = await r.do<Told[]>('ask');
        say('q5', { scene, viewers: all.length, fps, cost: short(cost), captured: stats.counts.frames, sent: stats.viewers.map((v) => v.frames), dropped: stats.viewers.map((v) => v.dropped), ...seenOf(told) });
      }
      for (const v of all) await v.close();
    }
  }
}
async function q6(r: Remote, w: Where): Promise<void> {
  await r.do('look', { edge: 1280, quality: 60, fps: 10 });
  await r.do('play', 'still');
  const times = Number(process.env['TIMES'] ?? 20);
  const v = await Watcher.open(w, 'home', 2);
  await v.first();
  for (const asleep of [false, true]) {
    const all: number[] = [];
    for (let i = 0; i < times; i++) {
      await v.evaluate('ws.close(), first = null, 1');
      await sleep(400);
      if (asleep) await r.do('sleep');
      await v.evaluate('open(), 1');
      all.push(await v.first());
    }
    say('q6', { asleep, times, first50: at(all, 0.5), first95: at(all, 0.95), most: Math.max(...all) });
  }
  await v.close();
}

/** Until somebody looks and has shown a picture; how long that took from the opening of its line. */
async function shown(r: Remote, seconds: number): Promise<number> {
  for (let i = 0; i < seconds * 4; i++) {
    const [told] = (await r.do<Stats>('stats')).viewers.length > 0 ? await r.do<Told[]>('ask') : [];
    if (told?.first != null) return told.first;
    await sleep(250);
  }
  throw new Error('nobody looks');
}
/** Q3 and Q4 as an app on a phone sees them, over the slowed lines. */
async function phone(r: Remote, w: Where): Promise<void> {
  const device = process.env['E16_DEVICE'] ?? 'booted';
  const app = (...a: string[]): void => void execFileSync('xcrun', ['simctl', ...a], { stdio: 'ignore' });
  for (const line of ['home', 'mobile', 'weak'] as LineName[]) {
    const l = await Line.open(w.port, LINES[line]);
    await r.do('look', { edge: 1280, quality: 60, fps: 15 });
    await r.do('play', 'scroll');
    app('launch', '--terminate-running-process', device, 'dev.spike.e16', `ws://127.0.0.1:${l.port}/view?code=${w.code}&window=2`);
    const first = await shown(r, 60);
    for (const scene of ['scroll', 'photos', 'typing'] as Scene[]) {
      await r.do('play', scene);
      await sleep(1500);
      const { stats, told } = await watch(r, SHORT);
      say('phone', { line, scene, first, ...seenOf(told[0]), dropped: stats.viewers[0]?.dropped, trip50: at(stats.viewers[0]?.trips ?? [], 0.5) });
    }
    await r.do('play', 'still');
    await sleep(1500);
    say('phone', { line, ...(await tapping(r, LINES[line].trip * 2 + 700)) });
    app('terminate', device, 'dev.spike.e16');
    l.close();
    await sleep(500);
  }
}
/** Q3, Q4 and Q7 with a real phone. `E16_HOST` is the address of this Mac that the phone reaches. */
async function owner(r: Remote, w: Where): Promise<void> {
  const host = process.env['E16_HOST'];
  if (host === undefined) throw new Error('E16_HOST is not set');
  const way = await share(w.port, host);
  const minutes = Number(process.env['MINUTES'] ?? 10);
  try {
    for (const line of (process.env['E16_LINES'] ?? 'home,mobile').split(',')) {
      console.log(`OWNER: on the phone, on ${line === 'home' ? 'the home network' : 'mobile data'}, open`);
      console.log(`OWNER:   http://${host}:${way.port}/viewer?code=${w.code}&window=2`);
      await r.do('look', { edge: 1280, quality: 60, fps: 15 });
      await r.do('play', 'scroll');
      await shown(r, 900);
      console.log('OWNER: seen. Leave the page open and the phone unlocked; this takes about three minutes');
      for (const scene of ['scroll', 'photos', 'typing'] as Scene[]) {
        await r.do('play', scene);
        await sleep(1500);
        const { stats, told } = await watch(r, SHORT);
        say('owner', { line, scene, ...seenOf(told[0]), dropped: stats.viewers[0]?.dropped, trip50: at(stats.viewers[0]?.trips ?? [], 0.5) });
      }
      await r.do('play', 'still');
      await sleep(1500);
      say('owner', { line, ...(await tapping(r, 900)) });
      if (line === 'home' && minutes > 0) {
        await r.do('look', { fps: 10 });
        await r.do('play', 'scroll');
        console.log(`OWNER: note the battery's percentage now. ${minutes} minutes of watching begin`);
        await r.do('clear');
        await sleep(minutes * 60_000);
        const s = (await r.do<Stats>('stats')).viewers[0];
        say('owner', { line, minutes, frames: s?.frames, bytes: s?.bytes });
        console.log("OWNER: note the battery's percentage again");
      }
      console.log('OWNER: close the page on the phone');
      for (let i = 0; i < 1200 && (await r.do<Stats>('stats')).viewers.length > 0; i++) await sleep(500);
    }
  } finally {
    way.close();
  }
}

const which = process.argv[2] ?? 'all';
const parts: Record<string, (r: Remote, w: Where) => Promise<void>> = { q1, q2, q3, q4, q5, q6, phone, owner };
// The last two need something that not every Mac has.
const chosen = Object.entries(parts).filter(([name]) =>
  which === 'all' ? name.startsWith('q') : which.split(',').includes(name),
);
const r = await Remote.start();
let bad = false;
try {
  await r.do('wake');
  for (const [name, part] of chosen) {
    const began = performance.now();
    try {
      await part(r, await r.do<Where>('where'));
    } catch (e) {
      bad = true;
      console.log(`${name} failed`, e);
    }
    console.log(`${name} took ${Math.round((performance.now() - began) / 1000)} s`);
    await writeFile(join(OUT, 'e16.json'), JSON.stringify(results, null, 1));
  }
} finally {
  await r.end().catch((e: unknown) => {
    bad = true;
    console.log(e);
  });
}
await sleep(1000);
const left = (await processes()).filter((p) => /e16-/.test(p.command) && p.pid !== process.pid);
say('end', { left: left.length });
await writeFile(join(OUT, 'e16.json'), JSON.stringify(results, null, 1));
process.exit(bad || left.length > 0 ? 1 : 0);
