import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Scene } from './scenes.ts';
import { type Look, ViewServer } from './server.ts';

// The server in a process of its own, so that what it costs can be read apart. `lab.ts` tells it what to do.

const profile = await mkdtemp(join(tmpdir(), 'e16-'));
const s = new ViewServer(profile);
await s.listen();
let list: { timer: NodeJS.Timeout; bytes: number; n: number } | null = null;
let feed: Promise<void> = Promise.resolve();

const doings: Record<string, (a: never) => unknown> = {
  where: () => ({ port: s.port, code: s.code, pid: process.pid, chrome: s.chrome?.pid ?? 0 }),
  wake: () => s.wake(),
  sleep: () => s.sleep(),
  play: (name: Scene) => s.play(name),
  look: (l: Partial<Look>) => s.setLook(l),
  clear: () => s.clear(),
  stats: () => ({ viewers: s.stats(), counts: s.counts, own: process.cpuUsage(), rss: process.memoryUsage().rss }),
  ask: () => s.ask(),
  tap: (at: { x: number; y: number }) => s.tell({ kind: 'tap', ...at }),
  /** The first picture of the scene at this size, as the phone would get it. */
  picture: async ({ edge, quality, file }: { edge: number; quality: number; file: string }) => {
    const chrome = s.chrome;
    if (chrome === null) throw new Error('asleep');
    const got = Promise.withResolvers<Buffer>();
    const off = chrome.on((e) => {
      if (e.method === 'Page.screencastFrame') got.resolve(Buffer.from(String(e.params['data']), 'base64'));
    });
    await s.setLook({ edge, quality });
    await s.capture(true);
    const data = await got.promise;
    off();
    await s.capture(false);
    await writeFile(file, data);
    return data.length;
  },
  /** The list alone: one small picture every so often, and nothing else. */
  list: (every: number) => {
    if (list !== null) clearInterval(list.timer);
    const done = list;
    list = null;
    if (every > 0) {
      const l = { n: 0, bytes: 0 };
      const timer = setInterval(() => {
        feed = feed.then(async () => {
          l.bytes += (await s.small(320, 60)).length;
          l.n++;
        });
      }, every);
      list = Object.assign(l, { timer });
    }
    return done === null ? null : { n: done.n, bytes: done.bytes };
  },
  end: async () => {
    await s.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  },
};

process.on('message', (m: { id: number; what: string; with: never }) => {
  void (async () => {
    try {
      const value = await doings[m.what]?.(m.with);
      process.send?.({ id: m.id, value: value ?? null });
    } catch (e) {
      process.send?.({ id: m.id, error: String(e) });
    }
    if (m.what === 'end') process.disconnect?.();
  })();
});
process.send?.({ id: 0, value: 'ready' });
