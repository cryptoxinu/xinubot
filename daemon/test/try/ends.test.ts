import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs, { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import type { JsonObject, Snapshot } from '@xinu/proto';
import type { Engine } from '../../src/engine/engine.ts';
import type { HostMemory } from '../../src/engine/types.ts';
import { openOf } from '../../src/store/index.ts';
import { TryFolder, type TryNote } from '../../src/try/folder.ts';
import { TRY_WANTED } from '../../src/try/wanted.ts';
import { failsWith, instead, tryRuns } from '../support/instead.ts';
import { until } from '../support/model-lab.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import { tempRoot } from '../support/temp-store.ts';
import { TRIES, copyOf, inTry, refused, tryIsGone, tryIsOn, tryOut, tryStatus } from '../support/try-out.ts';
import { WORD, again, gone, used } from '../support/try-used.ts';
import { says } from '../support/used-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

/* A try-out ends whatever goes wrong meanwhile, and its end costs the real bots nothing. Each through the whole daemon. */

const GB = 1024 ** 3;
const noteOf = (d: WholeDaemon): TryNote => new TryFolder(d.root).note() ?? assert.fail('there is no copy');
const wanted = (d: WholeDaemon): unknown[] =>
  d.rows('SELECT value FROM meta WHERE key = ? AND value IS NOT NULL', TRY_WANTED);
const left = (d: WholeDaemon): string[] => readdirSync(join(d.root, 'try'));
const has = (d: WholeDaemon, word: string): boolean => d.lines.some((l) => l.includes(word));
/** What the owner asks a bot of the copy. */
const asks = (d: WholeDaemon, thread: string, text: string): Promise<JsonObject> =>
  d.phone.change('POST', inTry(d, `/threads/${thread}/messages`), {
    blocks: [{ type: 'text', text, inputKind: 'typed' }],
  });
/** A disk whose room the test says. */
const disk = (): { free: number; tries: typeof TRIES } => {
  const own = { free: 200 * GB };
  return Object.assign(own, { tries: { ...TRIES, free: () => Promise.resolve(own.free) } });
};

test('try.ends: on a disk with no byte left what runs is stopped first, and the store hears of it afterwards', async (t) => {
  const room = disk();
  const d = await used(t, { tries: room.tries });
  const sql = (text: string): void => d.store.tx((x) => openOf(x).db.exec(text));
  const kinds = ['INSERT', 'UPDATE', 'DELETE'];
  for (const kind of kinds)
    sql(`CREATE TRIGGER full_${kind} BEFORE ${kind} ON meta
         WHEN ${kind === 'DELETE' ? 'OLD' : 'NEW'}.key = '${TRY_WANTED}'
         BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`);
  room.free = GB;
  await d.waited(1000);
  await gone(d);
  assert.equal(tryRuns(d.root), false);
  const { state, fault } = await tryIsGone(d);
  assert.deepEqual([state, fault, wanted(d).length], ['none', 'no_room', 1]);

  for (const kind of kinds) sql(`DROP TRIGGER full_${kind}`);
  await d.waited(5000);
  await until('the store was told', () => wanted(d).length === 0);
  room.free = 200 * GB;
  assert.equal((await tryOut(d)).state, 'on');
});

test('try.ends: a look at the disk that fails is not the last one', async (t) => {
  const room = disk();
  let fails = false;
  const { free } = room.tries;
  room.tries.free = () => (fails ? Promise.reject(failsWith('EIO')) : free());
  const d = await used(t, { tries: room.tries });
  fails = true;
  await d.waited(1000);
  await until('it was looked in vain', () => has(d, 'try.timer'));
  fails = false;
  room.free = GB;
  await d.waited(1000);
  await gone(d);
  assert.equal((await tryIsGone(d)).fault, 'no_room');
});

test('try.ends: what is kept for the real bots is theirs before the copy is taken away', async (t) => {
  const room = disk();
  const d = await used(t, { tries: room.tries });
  const reserve = join(d.root, 'try', 'reserve');
  assert.equal(fs.statSync(reserve).size, TRIES.reserve);
  const { promise: held, resolve: goesOn } = Promise.withResolvers<undefined>();
  let isHeld = false;
  // The first thing that is done to take it away.
  instead(t, fsp, 'chmod', (real) => async (path, mode) => {
    if (String(path) === join(d.root, 'try')) {
      isHeld = true;
      await held;
    }
    return real(path, mode);
  });
  room.free = GB;
  await d.waited(1000);
  await until('it goes', () => isHeld);
  assert.deepEqual([existsSync(reserve), tryRuns(d.root), wanted(d).length], [false, false, 0]);
  const { state, fault } = await tryStatus(d.phone);
  assert.deepEqual([state, fault], ['removing', 'no_room']);
  goesOn(undefined);
  await gone(d);
});

test('try.ends: folders that nobody may open, and some that no path is long enough for, go like the others', async (t) => {
  const d = await used(t);
  const copy = copyOf(d.root);
  mkdirSync(join(copy, 'shut', 'in'), { recursive: true });
  writeFileSync(join(copy, 'shut', 'in', 'one'), WORD);
  const deep = `chdir shift or die; for (1..60) { my $n = "d" x 100; mkdir $n or die; chdir $n or die }
    open my $f, ">", "last" or die; mkdir "shut", 0 or die`;
  execFileSync('perl', ['-e', deep, copy]);
  chmodSync(join(copy, 'shut', 'in'), 0);
  chmodSync(join(copy, 'shut'), 0);
  await d.phone.change('DELETE', '/try');
  await tryIsGone(d);
  assert.deepEqual(left(d), []);
  assert.ok(!has(d, 'try.step'));
});

test('try.ends: "Forget" for good does not wait for a copy that will not go, and the copy goes later', async (t) => {
  const d = await used(t);
  const stuck = join(copyOf(d.root), 'stuck');
  writeFileSync(stuck, 'x');
  const letsGo = instead(
    t,
    fsp,
    'unlink',
    (real) => (path) => (String(path).endsWith('/stuck') ? Promise.reject(failsWith('EBUSY')) : real(path)),
  );
  const { id } = (await d.phone.change('POST', '/memory/facts', {
    ...{ space: 'personal', bot: 'primary', text: 'The umbrella is behind the door.', to: 'all' },
  })) as { id: string };
  // Asked after the try-out and before any row goes.
  let ranStill: boolean | null = null;
  d.host.port('purger').place({
    ...{ name: 'whoever comes next', find: () => Promise.resolve([]) },
    remove() {
      ranStill = tryRuns(d.root);
      return Promise.resolve();
    },
  });
  const authority = d.phone.own({ kind: 'purge', refs: [id] }) as unknown as JsonObject;
  await d.phone.change('POST', '/memory/purge', { refs: [id], authority });
  await d.host.port('purger').idle();
  // Nothing says it any more: not the real data, and nobody who runs on the copy.
  assert.equal(ranStill, false);
  assert.deepEqual(d.rows('SELECT 1 FROM facts'), []);
  assert.equal(tryRuns(d.root), false);
  await until('all else is gone', () => new TryFolder(d.root).note() === null && left(d).length === 1);
  assert.ok(existsSync(stuck));
  assert.equal((await tryStatus(d.phone)).state, 'removing');
  assert.deepEqual(wanted(d), []);
  // It is tried again, and also the next try is not the last one.
  await d.waited(5000);
  assert.ok(existsSync(stuck));
  letsGo();
  for (const end = performance.now() + 20_000; left(d).length > 0; await setTimeout(20)) {
    if (performance.now() > end) assert.fail('nobody tries it again');
    await d.waited(5000);
  }
  await gone(d);
  await tryIsGone(d);
});

test('try.ends: when only its note cannot go it is still being removed, and that is tried until it is gone', async (t) => {
  const d = await used(t);
  const isNote = (path: unknown): boolean => String(path) === join(d.root, 'try', 'note.json');
  const backs = [
    instead(t, fs, 'rmSync', (real) => (path, o) => {
      if (isNote(path)) throw failsWith('EPERM');
      real(path, o);
    }),
    instead(
      t,
      fsp,
      'unlink',
      (real) => (path) => (isNote(path) ? Promise.reject(failsWith('EPERM')) : real(path)),
    ),
  ];
  await d.phone.change('DELETE', '/try');
  await until('all else is gone', () => left(d).join() === 'note.json');
  await until('it was told', () => has(d, 'EPERM'));
  assert.equal((await tryStatus(d.phone)).state, 'removing');
  for (const back of backs) back();
  await d.waited(5000);
  await until('it was tried again', () => left(d).length === 0);
  await tryIsGone(d);
});

test('try.ends: a bill that could not be written down stays held, holds up no other question, and counts at the next start', async (t) => {
  const d = await wholeDaemon(t, () => says('By train then.'), { tries: TRIES });
  const thread = await d.thread();
  await d.ask(thread, 'How do I get to Lisbon?');
  await tryOut(d, true);
  let lost = 0;
  instead(t, fs, 'renameSync', (real) => (from, to) => {
    if (String(to) === join(d.root, 'try', 'note.json') && lost === 0) {
      const next = JSON.parse(readFileSync(from, 'utf8')) as TryNote;
      if (next.heldMicro < noteOf(d).heldMicro) {
        lost = noteOf(d).heldMicro;
        throw failsWith('ENOSPC');
      }
    }
    real(from, to);
  });
  await asks(d, thread, 'And by bus?');
  await until('a bill was not written', () => lost > 0, 30_000);
  assert.equal(noteOf(d).spentMicro, 0);
  await asks(d, thread, 'And by boat?');
  await until('a later one was', () => noteOf(d).spentMicro > 0, 30_000);
  assert.ok(noteOf(d).heldMicro >= lost);
  await d.stop();
  const { spentMicro, heldMicro } = noteOf(d);
  const next = await again(t, d);
  // Not equal: the question that got no answer may be asked again by now, and costs anew.
  assert.ok(((await tryIsOn(next)).spentMicro ?? 0) >= spentMicro + heldMicro);
});

test('try.ends: an app that is still in a copy that is gone gets nothing from the next one, and nothing into it', async (t) => {
  const d = await used(t);
  const { id: old = '' } = await tryStatus(d.phone);
  const { threads } = (await d.phone.call('GET', inTry(d, '/snapshot'))) as unknown as Snapshot;
  const thread = threads[0]?.id ?? '';
  await d.phone.change('DELETE', '/try', { id: old });
  await tryIsGone(d);
  const { id: next = '' } = await tryOut(d);
  assert.notEqual(next, old);
  await refused(d.phone.call('GET', inTry(d, '/snapshot', old)), 'not_found', 'no_try');
  const late = d.phone.change('POST', inTry(d, '/threads', old), { bot: 'primary', space: 'personal' });
  await refused(late, 'not_found', 'no_try');
  const more = d.phone.change('POST', inTry(d, `/threads/${thread}/messages`, old), {
    blocks: [{ type: 'text', text: WORD, inputKind: 'typed' }],
  });
  await refused(more, 'not_found', 'no_try');
  await assert.rejects(d.phone.connect({ path: inTry(d, '/stream', old) }));
  // Without a name there is no way in at all.
  assert.equal((await d.phone.raw('GET', '/try/on/snapshot')).status, 404);
  const now = JSON.stringify(await d.phone.call('GET', inTry(d, '/snapshot')));
  assert.ok(!now.includes(WORD));
});

test('try.ends: "Start it again" for a copy that another device has deleted makes no new one', async (t) => {
  const d = await used(t);
  const { id = '' } = await tryStatus(d.phone);
  execFileSync('pkill', ['-KILL', '-f', `data .*${copyOf(d.root)}`]);
  for (const end = performance.now() + 10_000; (await tryStatus(d.phone)).state !== 'stopped';)
    if (performance.now() > end) assert.fail('nobody has seen it fall');
  // The same one goes on, with what it has cost.
  await d.phone.change('POST', '/try', { model: false, id });
  assert.equal((await tryIsOn(d)).id, id);

  const other = await d.device('phone').pair(d.host.port('pairing').begin().qr);
  await other.change('DELETE', '/try', { id });
  await tryIsGone(d);
  await refused(d.phone.change('POST', '/try', { model: true, id }), 'not_found', 'no_try');
  assert.deepEqual([(await tryStatus(d.phone)).state, left(d), wanted(d)], ['none', [], []]);

  // There is a new one by now, which is not the one that the page shows.
  const { id: next } = await tryOut(d);
  await refused(d.phone.change('POST', '/try', { model: true, id }), 'not_found', 'no_try');
  const now = await tryStatus(d.phone);
  assert.deepEqual([now.id, now.model], [next, false]);
});

test('try.ends: no folder of the owner is measured, and none is taken away, while the real bots wait', async (t) => {
  const d = await wholeDaemon(t, () => says('Yes.'), { tries: TRIES });
  const waits: string[] = [];
  // Whoever reads or removes itself: a part of the real bots that is asked for something works as it always does.
  const ours = (): boolean => {
    const by = (new Error().stack ?? '').split('\n').find((line) => line.includes('/daemon/src/')) ?? '';
    return /src\/(?:try\/|update\/folders\.ts)/.test(by);
  };
  const reads =
    (real: typeof fs.readdirSync): unknown =>
    (path: string, ...more: []): unknown => {
      if (ours() && path.startsWith(join(d.root, 'home'))) waits.push(`reads ${path}`);
      return real(path, ...more);
    };
  instead(t, fs, 'readdirSync', (real) => reads(real) as typeof real);
  instead(t, fs, 'rmSync', (real) => (path, o) => {
    if (ours() && o?.recursive === true) waits.push(`removes ${String(path)}`);
    real(path, o);
  });
  // What a kill in the middle has left.
  const half = join(d.root, 'try', '0a1b2c3d');
  mkdirSync(half, { recursive: true });
  writeFileSync(join(half, 'xinu.db'), 'x');
  await tryOut(d);
  await d.phone.change('DELETE', '/try');
  await tryIsGone(d);
  // One that begins again, as a file was swept away meanwhile.
  const folder = new TryFolder(d.root);
  writeFileSync(join(await folder.begin('0a1b2c3d'), 'xinu.db'), 'x');
  assert.deepEqual(readdirSync(await folder.begin('0a1b2c3d')), []);
  await folder.remove();
  assert.deepEqual(waits, []);
});

test('try.ends: it runs in no memory that others need, and the copy stays for later', async (t) => {
  const d = await used(t);
  const { id = '' } = await tryStatus(d.phone);
  const sees = async (memory: HostMemory): Promise<void> => {
    const sample = { loadPerCore: 0, freeDiskBytes: 200 * GB, memory };
    Object.assign(d.host.port('hostProbe'), { sample: () => Promise.resolve(sample) });
    await (d.host.port('engine') as unknown as Engine).host.look();
  };
  const calm = { freeBytes: 64 * GB, pressure: 1, swappedOutBytes: 0 };
  await sees(calm);
  assert.equal((await tryStatus(d.phone)).state, 'on');
  await sees({ ...calm, pressure: 4 });
  let now = await tryStatus(d.phone);
  for (const end = performance.now() + 20_000; now.fault === undefined; now = await tryStatus(d.phone))
    if (performance.now() > end) assert.fail('it goes on');
  assert.equal(tryRuns(d.root), false);
  assert.deepEqual([now.state, now.fault, now.id], ['stopped', 'no_memory', id]);
  // Not while it is short.
  await d.phone.change('POST', '/try', { model: false, id });
  for (const end = performance.now() + 20_000; (await tryStatus(d.phone)).state === 'making';)
    if (performance.now() > end) assert.fail('it does not come to rest');
  assert.deepEqual([(await tryStatus(d.phone)).fault, tryRuns(d.root)], ['no_memory', false]);
  assert.equal(noteOf(d).id, id);
  d.later(20 * 60_000);
  await sees(calm);
  // The copy goes by the time of day of this computer, and would not believe a request from later on.
  d.setClock(-20 * 60_000);
  await d.phone.change('POST', '/try', { model: false, id });
  assert.equal((await tryIsOn(d)).id, id);
});

test('try.ends: the copy tells the search of the Mac and its backups to leave it alone', async (t) => {
  const root = tempRoot(t);
  const folder = new TryFolder(root);
  await folder.begin('0a1b2c3d');
  assert.ok(existsSync(join(root, 'try', '.metadata_never_index')));
  await folder.remove();
  assert.ok(folder.isEmpty());
});
test('try.ends: Time Machine leaves the folder of the copies out', ON_MAC, async (t) => {
  const root = tempRoot(t);
  await new TryFolder(root).begin('0a1b2c3d');
  const names = execFileSync('/usr/bin/xattr', [join(root, 'try')], { encoding: 'utf8' });
  assert.match(names, /com_apple_backup_excludeItem/);
});
