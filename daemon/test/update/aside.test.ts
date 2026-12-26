import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs, {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import { WorkerLink } from '../../src/backup/worker-link.ts';
import { Repository } from '../../src/bots/git/branch.ts';
import { watchFaults } from '../../src/engine/fault.ts';
import { RestoreFiles } from '../../src/restore/journal.ts';
import { place } from '../../src/restore/place.ts';
import { leftWords } from '../../src/update/hand-words.ts';
import { asideOf, asidesIn, dropAside, handWorkIn, notePurge, writeAside } from '../../src/update/aside.ts';
import { UpdateFiles } from '../../src/update/journal.ts';
import { makeSnapshot, snapshotNote } from '../../src/update/snapshot.ts';
import { onEnd } from '../support/on-end.ts';
import { gitIn } from '../support/real-git.ts';
import { says } from '../support/used-daemon.ts';
import { tempRoot } from '../support/temp-store.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const AT = 1_800_000_000_000;
const messages = (path: string): number => {
  const db = new DatabaseSync(path);
  try {
    return Number(db.prepare('SELECT count(*) AS n FROM messages').get()?.['n']);
  } finally {
    db.close();
  }
};

test('R-542: a stop between any two files of a way back leaves the newer data aside, whole and once', async (t) => {
  const d = await wholeDaemon(t, [says('It is read.'), says('It is noted.')]);
  const { root } = d;
  const house = join(root, 'house');
  const thread = await d.thread();
  const shared = 'a file that both times know';
  const known = createHash('sha256').update(shared).digest('hex');
  await d.phone.raw('POST', '/blobs', new Uint8Array(Buffer.from(shared)), {
    headers: { 'content-type': 'text/plain' },
  });
  const file = { type: 'attachment', blob: known, name: 'both.txt', mediaType: 'text/plain' };
  const { runId } = await d.phone.change('POST', `/threads/${thread}/messages`, {
    blocks: [{ ...file, size: shared.length, inputKind: 'attached' }],
  });
  await d.settled(runId as string);
  assert.equal(readFileSync(join(root, 'blobs', known), 'utf8'), shared);
  mkdirSync(house, { recursive: true });
  writeFileSync(join(house, 'matter.json'), 'before');
  await d.host.need('bots');
  const history = (commit: string): Promise<Uint8Array> => d.host.port('homeRepo').exportAt(commit);
  const blobs = join(root, 'blobs');
  const rules = join(root, 'home', 'rules');
  mkdirSync(rules, { recursive: true });
  for (const file of ['rules.yaml', 'grants.yaml']) writeFileSync(join(rules, file), `${file} of before`);
  await makeSnapshot({ root, blobs, store: d.store, history, now: AT, version: '1.0.0' });
  await d.ask(thread, 'And this came later.');
  await d.stop();
  const later = 'a file that came later';
  const name = createHash('sha256').update(later).digest('hex');
  writeFileSync(join(blobs, name), later);
  writeFileSync(join(house, 'matter.json'), 'after');
  writeFileSync(join(house, 'simulated-secrets.json'), 'a key');
  for (const file of ['rules.yaml', 'grants.yaml']) writeFileSync(join(rules, file), `my ${file}`);
  const soul = 'bots/primary/SOUL.md';
  const before = readFileSync(join(root, 'home', soul), 'utf8');
  writeFileSync(join(root, 'home', soul), 'by hand\n');
  const count = messages(join(root, 'xinu.db'));
  const whole = readdirSync(blobs).sort();
  assert.ok(whole.includes(known) && whole.includes(name));
  const files = new RestoreFiles(root);
  mkdirSync(join(root, 'restore'), { recursive: true });
  files.write({
    ...{ v: 1, kind: 'rollback', set: 'before 2.0.0', step: 'begun', minEpoch: 2, startedAt: AT + 1 },
    ...{ accounts: null, edits: ['rules.yaml'] },
  });

  const worker = new WorkerLink();
  t.after(() => worker.end());
  t.after(() => watchFaults(null));
  const parts = { worker, open: () => Promise.reject(new Error('no disk')) };
  /** In a copy of that folder: stopped at this step from one file to the next, and then once more. */
  const stopped = async (step: number): Promise<number> => {
    const copy = join(dirname(tempRoot(t)), `copy-${step}`);
    cpSync(root, copy, { recursive: true });
    // macOS moves no folder that its own user may not write in.
    if (step === 0) chmodSync(join(copy, 'home'), 0o500);
    let seen = 0;
    watchFaults((point) => {
      if (!point.endsWith('_restore_file')) return;
      seen += 1;
      if (seen === step) throw new Error('the power is gone');
    });
    if (step > 0) await assert.rejects(place(new RestoreFiles(copy), parts), /the power is gone/);
    watchFaults((point) => {
      if (point.endsWith('_restore_file')) seen += 1;
    });
    await place(new RestoreFiles(copy), parts);
    watchFaults(null);

    const aside = asideOf(copy, String(AT + 1));
    const read = (...path: string[]): string => readFileSync(join(...path), 'utf8');
    const where = `stopped at ${step}`;
    assert.equal(messages(join(aside, 'xinu.db')), count, where);
    assert.ok(messages(join(copy, 'xinu.db')) < count, where);
    assert.deepEqual(
      [read(copy, 'house', 'matter.json'), read(aside, 'house', 'matter.json')],
      ['before', 'after'],
    );
    assert.ok(existsSync(join(aside, 'home', '.git')) && existsSync(join(copy, 'home', '.git')), where);
    // The one with an edit that fits comes along, and of the other one that of before.
    assert.deepEqual(readdirSync(join(copy, 'home', 'rules')).sort(), ['grants.yaml', 'rules.yaml'], where);
    assert.equal(read(copy, 'home', 'rules', 'rules.yaml'), 'my rules.yaml');
    assert.equal(read(copy, 'home', 'rules', 'grants.yaml'), 'grants.yaml of before');
    // What was changed by hand is kept to be asked about, once, and the file says what is in force.
    const [asked = '', ...more] = new Repository(join(copy, 'home', '.git')).kept().keys();
    assert.deepEqual(more, [], where);
    assert.equal(gitIn(join(copy, 'home'), 'show', `${asked}:${soul}`), 'by hand', where);
    assert.equal(read(copy, 'home', soul), before, where);
    assert.deepEqual(handWorkIn(aside)?.waits, [soul], where);
    assert.deepEqual(readdirSync(join(aside, 'home', 'rules')).sort(), ['grants.yaml', 'rules.yaml']);
    assert.equal(read(aside, 'blobs', name), later);
    // The data of before lets go of it one day. What lies aside does not lose it with that.
    rmSync(join(copy, 'blobs', known));
    assert.equal(read(aside, 'blobs', known), shared, where);
    assert.deepEqual(readdirSync(join(aside, 'blobs')).sort(), whole, where);
    assert.equal(existsSync(join(copy, 'blobs', name)), false, where);
    // The key was at its place all the time, and lies nowhere else.
    assert.equal(read(copy, 'house', 'simulated-secrets.json'), 'a key');
    assert.deepEqual(readdirSync(join(aside, 'house')), ['matter.json']);
    rmSync(copy, { recursive: true, force: true });
    return seen;
  };
  const steps = await stopped(0);
  assert.ok(steps >= 14, `${steps}`);
  for (let step = 1; step <= steps; step += 1) await stopped(step);
});

test('R-542: what lies aside is told also without a readable note, is marked by a purge once, and goes by its name alone', (t) => {
  const root = tempRoot(t);
  assert.deepEqual([asidesIn(root), notePurge(root)], [[], false]);
  writeAside(root, { v: 1, id: '7', from: '2.0.0', dataFrom: 3, added: { messages: 4 }, size: 9 });
  mkdirSync(asideOf(root, '12'));
  writeFileSync(join(asideOf(root, '12'), 'xinu.db'), 'four');
  assert.deepEqual(
    asidesIn(root).map((a) => [a.id, a.size, a.added]),
    [
      ['12', 4, {}],
      ['7', 9, { messages: 4 }],
    ],
  );
  assert.deepEqual([notePurge(root), notePurge(root)], [true, false]);
  assert.deepEqual(
    asidesIn(root).map((a) => a.holdsPurged),
    [true, true],
  );
  for (const id of ['..', '', '7/..', '../../home']) assert.throws(() => dropAside(root, id), TypeError);
  assert.deepEqual([dropAside(root, '8'), dropAside(root, '7'), dropAside(root, '12')], [null, [], []]);
  assert.equal(existsSync(join(root, 'previous', 'aside')), false);
});

/** As a folder of another user of the Mac: nobody here may open it, and nobody may change that. */
function ofAnother(t: TestContext, folder: string): () => void {
  const real = fs.chmodSync;
  real(folder, 0o000);
  fs.chmodSync = (path, mode) => {
    if (path === folder) throw Object.assign(new Error('not yours'), { code: 'EPERM' });
    real(path, mode);
  };
  syncBuiltinESMExports();
  const isOurs = (): void => {
    fs.chmodSync = real;
    syncBuiltinESMExports();
    if (existsSync(folder)) real(folder, 0o700);
  };
  onEnd(t, isOurs);
  return isOurs;
}

test('R-542: what lies aside goes with a folder that nobody may open, and what must stay is named and holds up nothing', (t) => {
  const root = tempRoot(t);
  const outside = join(dirname(root), 'outside.txt');
  const folder = asideOf(root, '7');
  const closed = join(folder, 'home', 'bots', 'ada', 'closed');
  const fill = (): void => {
    writeAside(root, { v: 1, id: '7', from: '2.0.0', added: { messages: 4 }, size: 900 });
    mkdirSync(closed, { recursive: true });
    writeFileSync(join(closed, 'a'), 'text');
    writeFileSync(join(folder, 'xinu.db'), 'rows');
    symlinkSync(outside, join(folder, 'home', 'link'));
  };
  writeFileSync(outside, 'mine');
  fill();
  fs.chmodSync(closed, 0o000);
  assert.deepEqual([dropAside(root, '7'), existsSync(folder)], [[], false]);

  fill();
  const isOurs = ofAnother(t, closed);
  const left = ['home/bots/ada/closed'];
  assert.deepEqual(dropAside(root, '7'), left);
  assert.deepEqual(readdirSync(folder).sort(), ['aside.json', 'home']);
  const [stays] = asidesIn(root);
  assert.deepEqual([stays?.added, stays?.from, stays?.size], [{}, '2.0.0', 0], 'it stays on the page');
  isOurs();
  assert.deepEqual([dropAside(root, '7'), existsSync(folder)], [[], false]);
  assert.equal(readFileSync(outside, 'utf8'), 'mine');

  const words = (may: boolean): string => leftWords('7', left, () => may);
  assert.match(words(true), /no right to delete home\/bots\/ada\/closed\. .* previous\/aside\/7 /);
  assert.doesNotMatch(words(false), /ada/);
});

test('R-542: the owner hears in the chat what of the data aside could not be deleted, and deletes it once more', async (t) => {
  const d = await wholeDaemon(t, []);
  await d.host.need('bots');
  await d.thread();
  const folder = asideOf(d.root, '7');
  const closed = join(folder, 'house', 'closed');
  writeAside(d.root, { v: 1, id: '7', from: '2.0.0', added: {}, size: 9 });
  mkdirSync(closed, { recursive: true });
  writeFileSync(join(closed, 'a'), 'text');
  const told = (): string =>
    d
      .rows("SELECT body FROM cards WHERE body LIKE '%update_aside_left%'")
      .map((row) => String(row['body']))
      .join();
  const isOurs = ofAnother(t, closed);
  await d.phone.change('DELETE', '/update/aside/7');
  assert.match(told(), /no right to delete house\/closed\./);
  assert.equal(asidesIn(d.root).length, 1, 'it stays on the page');
  isOurs();
  await d.phone.change('DELETE', '/update/aside/7');
  assert.equal(existsSync(folder), false);
});

test('R-542: a purge in the very moment in which an update ends still takes the copy with it', async (t) => {
  const d = await wholeDaemon(t, []);
  const { root } = d;
  await d.host.need('bots');
  const history = (commit: string): Promise<Uint8Array> => d.host.port('homeRepo').exportAt(commit);
  // The way back of an earlier update, and a later update that was given up before it changed anything.
  await makeSnapshot({
    ...{ root, blobs: join(root, 'blobs'), store: d.store, history, now: AT, version: '0.9.0' },
  });
  const files = new UpdateFiles(root);
  const journal = { v: 1 as const, startedAt: AT, digest: 'd', migrations: 1, off: [], allowed: [] };
  files.keep({ ...journal, step: 'trial', from: '0.9.0', to: '1.0.0' });
  files.write({ ...journal, step: 'preparing', from: '1.0.0', to: '1.1.0' });
  const updates = d.host.port('updates');
  const pause = d.host.port('pauseSwitch');
  const after = pause.after.bind(pause);
  let held = false;
  pause.after = async () => {
    await after();
    held = snapshotNote(root) !== null;
    updates.purged('tomb_00000000000000000000000001');
  };
  await updates.settle();
  assert.equal(held, true, 'the way back of the earlier update stays until then');
  assert.equal(snapshotNote(root), null);
  assert.deepEqual([files.journal(), files.owesPurge()], [null, false]);
});
