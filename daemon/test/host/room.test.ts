import assert from 'node:assert/strict';
import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
import type { DaemonModule } from '../../src/host.ts';
import { until } from '../support/model-lab.ts';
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
});
