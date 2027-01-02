import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  renameSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
import type { DaemonModule } from '../../src/host.ts';
import { HostSpace } from '../../src/host/room.ts';
import type { Clock } from '../../src/ports.ts';
import type { BlobStore } from '../../src/store/blobs.ts';
import { killOnEnd } from '../support/on-end.ts';
import { until } from '../support/model-lab.ts';
import { DEVICE, type TempStore, tempStore, typed } from '../support/temp-store.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const MB = 1024 ** 2;

/** A file in the data folder that nobody has touched for so long. */
function put(d: WholeDaemon, name: string, ageMs: number, bytes = 10): string {
  const path = join(d.root, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, Buffer.alloc(bytes, 1));
  const at = new Date(d.host.clock.now() - ageMs);
  utimesSync(path, at, at);
  return path;
}
/** A page that was read, as the cache of the web keeps it. */
function keepPage(d: WholeDaemon): void {
  const labels = { spaces: ['personal'], private: false, untrusted: true, privateSources: [] };
  d.store.tx((t) => {
    const blobs = d.host.port('blobs');
    const { sha256 } = blobs.putIn(t, Buffer.from('a page'), {
      ...{ mediaType: 'text/plain', origin: 'untrusted' as const, labels },
    });
    blobs.addRef(t, sha256);
    const at = d.host.clock.now();
    t.prepare(
      `INSERT INTO cache (key, space, kind, blob, labels, fetched_at, ttl, created_at)
       VALUES ('page', 'personal', 'fetch', ?, ?, ?, ?, ?)`,
    ).run([sha256, JSON.stringify(labels), at, DAY, at]);
  });
}
const notices = (d: WholeDaemon): string[] =>
  d
    .rows("SELECT body FROM cards WHERE kind = 'notice' ORDER BY id")
    .map((c) => JSON.parse(String(c['body'])) as { code: string; text: string })
    .filter((body) => body.code === 'disk_low')
    .map((body) => body.text);

test('disk.makes_room: what can be made again goes first, and when that is enough the owner hears nothing', async (t) => {
  const d = await wholeDaemon(t, []);
  await d.thread();
  const old = put(d, 'logs/runs/old.log', 2 * DAY);
  const mine = put(d, 'workspaces/kept/files/plan.txt', 40 * DAY);
  const today = put(d, 'logs/runs/today.log', MINUTE);
  keepPage(d);
  // The disk of this Mac has room again as soon as the old log is gone.
  Object.defineProperty(d.mac, 'freeDisk', { get: () => (existsSync(old) ? 4e9 : 1e11) });
  await d.waited(MINUTE);
  await until('the old log is gone', () => !existsSync(old));
  await until('the pages are gone', () => d.rows('SELECT key FROM cache').length === 0);
  // The second look has been made, as the disk has no row any more.
  const states = () =>
    d
      .rows("SELECT payload FROM events WHERE type = 'health.changed' ORDER BY seq")
      .map((e) => JSON.parse(String(e['payload'])) as JsonObject)
      .filter((p) => p['component'] === 'disk')
      .map((p) => p['state']);
  await until('there is room again', () => states().at(-1) === 'ok');
  assert.deepEqual(states(), ['degraded', 'ok']);
  assert.deepEqual(notices(d), []);
  assert.ok(existsSync(mine) && existsSync(today), 'nothing of the owner goes unasked');
});

test('disk.makes_room: when that is not enough, one notice names what takes the most room', async (t) => {
  const d = await wholeDaemon(t, []);
  await d.thread();
  put(d, 'vm/disk.img', DAY, 130 * MB);
  put(d, 'runtimes/program', DAY, 101 * MB);
  put(d, 'previous/app', DAY, MB);
  d.mac.freeDisk = 4e9;
  await d.waited(MINUTE);
  await until('the owner hears it', () => notices(d).length > 0);
  await d.waited(MINUTE);
  const [text, ...more] = notices(d);
  assert.deepEqual(more, []);
  assert.deepEqual(text?.split('\n').slice(1), [
    'What was not needed any more is gone already. This takes the most room:',
    'The Macs of your bots: 130 MB',
    'Programs of the model providers: 101 MB',
  ]);
  assert.match(text ?? '', /^The disk is nearly full\. Xinu Bot answers your questions/);
});

test('disk.first_words: without room for the homes of the bots the owner hears of the disk, and not of the model', async (t) => {
  const full = (): Promise<never> => Promise.reject(new XinuError('disk_low', 'the disk is nearly full'));
  const swap = (m: DaemonModule): DaemonModule => (m.name === 'bots' ? { ...m, work: full } : m);
  const d = await wholeDaemon(t, [], { swap });
  assert.equal(await d.ask(await d.thread(), 'Hello'), 'failed');
  const said = d.rows("SELECT blocks FROM messages WHERE role <> 'owner'").map((m) => String(m['blocks']));
  assert.match(said.join(), /because the disk of the Mac that Xinu Bot runs on is nearly full/);
  assert.doesNotMatch(said.join(), /the model did not answer/);
  assert.equal(d.rows('SELECT state_reason FROM runs')[0]?.['state_reason'], 'disk_low');
  assert.equal(d.script.seen.length, 0, 'nobody is asked in the name of a bot that is not there');
});

test('disk.makes_room: under the last mark too it clears before it tells, and again when it gets worse, at most once an hour', async (t) => {
  const d = await wholeDaemon(t, []);
  await d.thread();
  let clears = 0;
  const said: number[] = [];
  const space = d.host.port('makesRoom');
  space.clear = () => {
    clears += 1;
    said.push(notices(d).length);
    return Promise.resolve();
  };
  space.largest = () => Promise.resolve(['Logs: 200 MB']);
  const looks = async (n: number): Promise<void> => {
    for (let i = 0; i < n; i++) {
      await d.waited(MINUTE);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  // Xinu Host has a moment to answer between two looks, which a clock that only jumps would not give it.
  const tells = async (n: number): Promise<void> => {
    for (let i = 0; i < 20 && notices(d).length < n; i++) await looks(1);
    assert.equal(notices(d).length, n);
  };
  d.mac.freeDisk = 4e9;
  await tells(1);
  assert.deepEqual([clears, said], [1, [0]]);
  await looks(5);
  assert.equal(clears, 1, 'not at each look');
  d.mac.freeDisk = 100 * MB;
  await tells(2);
  assert.deepEqual([clears, said], [2, [0, 1]], 'first it clears, and then it tells');
  assert.match(notices(d)[1] ?? '', /^The disk is full\.[^]+Logs: 200 MB$/);
  await looks(20);
  assert.equal(clears, 2);
  await looks(45);
  assert.equal(clears, 3, 'an hour later');
  assert.equal(notices(d).length, 2, 'and nobody hears the same twice');
});

const HOUR = 60 * MINUTE;
/** The clearing alone, on a folder of its own. */
interface Clearing {
  s: TempStore;
  space: HostSpace;
  /** Writes a file now, in the data folder. */
  file: (name: string) => string;
  /** So much time goes by. When a file was changed cannot be set back, so the clock goes ahead. */
  later: (ms?: number) => void;
  now: () => number;
}
function clearing(t: TestContext): Clearing {
  const s = tempStore(t);
  let ahead = 0;
  const now = (): number => Date.now() + ahead;
  const clock: Clock = { now, elapsed: now, setTimer: (ms, fn) => s.clock.setTimer(ms, fn) };
  const blobs = { dropNow: () => undefined } as unknown as BlobStore;
  const space = new HostSpace({ dir: s.dir, clock, log: s.log, store: () => s.store, blobs: () => blobs });
  space.begin();
  t.after(() => space.stop());
  return {
    ...{ s, space, now },
    file(name) {
      const path = join(s.dir.root, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, 'x');
      return path;
    },
    later: (ms = 30 * HOUR) => void (ahead += ms),
  };
}
const areThere = (paths: readonly string[]): boolean[] => paths.map((path) => existsSync(path));

test('disk.clears: what is old goes, and what nobody can read stays', async (t) => {
  const { space, file, later } = clearing(t);
  const paths = [file('tmp/job/page'), file('logs/runs/a.log'), file('tmp/locked/deep/part')];
  const locked = dirname(paths[2] ?? '');
  chmodSync(locked, 0o000);
  t.after(() => existsSync(locked) && chmodSync(locked, 0o700));
  later();
  await space.clear();
  chmodSync(locked, 0o700);
  assert.deepEqual(areThere(paths), [false, false, true]);
});

test('disk.clears: what a living run may hold stays, however old it is', async (t) => {
  const { s, space, file, later, now } = clearing(t);
  const thread = s.thread();
  s.store.tx((tx) => {
    tx.acceptOwnerMessage({
      ...{ deviceId: DEVICE, clientOpId: 'op-1', threadId: thread, blocks: typed('Tidy up') },
    });
    tx.prepare('UPDATE runs SET created_at = ?').run([now()]);
  });
  const kept = [file('tmp/job/page'), file('logs/runs/a.log')];
  later();
  for (const [state, stays] of [
    ['running', true],
    ['needs_owner', true],
    ['succeeded', false],
  ] as const) {
    s.store.tx((tx) => tx.prepare('UPDATE runs SET state = ?').run([state]));
    await space.clear();
    assert.deepEqual(areThere(kept), [stays, stays], state);
  }
});

test('disk.clears: what a living program of ours may hold stays, until it has ended', async (t) => {
  const { space, file, later } = clearing(t);
  const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], {
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  killOnEnd(t, child);
  await once(child, 'spawn');
  const kept = [file('tmp/job/page'), file('logs/runs/a.log')];
  later();
  await space.clear();
  assert.deepEqual(areThere(kept), [true, true]);
  child.kill();
  await once(child, 'exit');
  await space.clear();
  assert.deepEqual(areThere(kept), [false, false]);
});

test('disk.clears: a tmp or logs that was replaced, by a link or by a folder, loses nothing', async (t) => {
  for (const name of ['tmp', 'logs'])
    for (const how of ['link', 'folder'] as const)
      await t.test(`${name}, by a ${how}`, async (t) => {
        const { s, space, file, later } = clearing(t);
        const place = join(s.dir.root, name);
        file(`${name}/before.log`);
        const theirs = file('workspaces/theirs/runs/a.log');
        renameSync(place, `${place}.before`);
        if (how === 'link') symlinkSync(join(s.dir.root, 'workspaces', 'theirs'), place);
        const kept = how === 'link' ? theirs : file(`${name}/runs/a.log`);
        later();
        await space.clear();
        assert.deepEqual(areThere([kept, theirs]), [true, true]);
      });
});
