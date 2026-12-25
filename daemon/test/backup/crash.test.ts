import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { faultPoints } from '../../src/engine/fault.ts';
import type { ChildLab } from '../support/backup-child.ts';
import {
  type BackupLab,
  backupLab,
  flip,
  newIdentity,
  openSet,
  plainFiles,
  setsIn,
} from '../support/backup-lab.ts';
import { inLanes } from '../support/fault-harness.ts';

const DAY = 24 * 60 * 60 * 1000;
const CHILD = join(import.meta.dirname, '..', 'support', 'backup-child.ts');

interface Ended {
  killed: boolean;
  said: { set: string; calls: number } | null;
  errors: string;
}
async function runChild(parent: string, more: Record<string, string> = {}): Promise<Ended> {
  const env: NodeJS.ProcessEnv = { ...process.env, ...more };
  delete env['NODE_TEST_CONTEXT'];
  env['NODE_COMPILE_CACHE'] ??= join(dirname(parent), 'compiled');
  const p = spawn(process.execPath, [CHILD, parent], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let [said, errors] = ['', ''];
  p.stdout.on('data', (d) => (said += String(d)));
  p.stderr.on('data', (d) => (errors += String(d)));
  await once(p, 'close');
  const killed = p.signalCode === 'SIGKILL';
  return { killed, said: said === '' ? null : (JSON.parse(said) as Ended['said']), errors };
}

/** Two sets with purged words, and what a week brought since. */
async function before(t: TestContext): Promise<{ lab: BackupLab; copy: (name: string) => string }> {
  const lab = await backupLab(t);
  const gone = await lab.say('the word damson', 2000);
  await lab.runner.run('nightly');
  await lab.clock.advance(DAY);
  await lab.say('one more', 2000);
  await lab.runner.run('nightly');
  lab.store.tx((tx) => lab.blobs.dropRef(tx, String(gone)));
  lab.purge('tmb_1');
  await lab.clock.advance(8 * DAY);
  await lab.say('tonight', 2000);
  await lab.say('and this', 70_000);
  await lab.edit({ path: 'bots/ada/SOUL.md', text: 'another soul\n' });
  return { lab, copy: copies(lab) };
}
/** Closes a lab, and makes as many copies of its folders as there are cases. */
function copies(lab: BackupLab): (name: string) => string {
  const parent = dirname(lab.dir.root);
  const { list: purges } = lab.ledger;
  const told: ChildLab = { now: lab.clock.now(), key: lab.key, identity: newIdentity(), purges };
  lab.close();
  let n = 0;
  return (name) => {
    const to = join(parent, `case-${++n}-${name.replaceAll(/\W/g, '-')}`);
    for (const part of ['data', 'outside']) cpSync(join(parent, part), join(to, part), { recursive: true });
    writeFileSync(join(to, 'lab.json'), JSON.stringify(told), { mode: 0o600 });
    return to;
  };
}

test('backup.crash_matrix: killed at every step and at every change at the destination', async (t) => {
  const { lab, copy } = await before(t);
  const old = setsIn(lab.to.root);
  assert.equal(old.length, 2);
  const whole = await runChild(copy('whole'));
  assert.ok(whole.said !== null, whole.errors);
  const points = faultPoints().filter((p) =>
    /^(before|after)_(snapshot|home_pack|blob_put|db_put|manifest_put|verify|mend|prune)$/.test(p),
  );
  assert.equal(points.length, 16);
  const cases: Record<string, string>[] = [
    ...points.map((p) => ({ XINU_FAULT: `${p}:1` })),
    { XINU_FAULT: 'after_blob_put:2' },
    ...Array.from({ length: whole.said.calls }, (_, i) => [
      { XINU_CHILD_CALL: `before ${i + 1}` },
      { XINU_CHILD_CALL: `after ${i + 1}` },
    ]).flat(),
  ];
  let kills = 0;
  await inLanes(3, cases, async (fault) => {
    const name = Object.values(fault).join();
    const root = copy(name);
    const outside = join(root, 'outside');
    const first = await runChild(root, fault);
    assert.ok(first.killed, `${name}: ${first.errors}`);
    kills += 1;
    // Whatever has a manifest is whole, and the old sets are there until a new one is.
    const left = setsIn(outside).filter((s) =>
      readdirSync(join(outside, 'sets', s)).includes('manifest.age'),
    );
    for (const s of left) await openSet(t, outside, lab.key, s);
    if (!left.some((s) => !old.includes(s))) assert.deepEqual(left, old, name);

    const second = await runChild(root);
    assert.ok(second.said !== null, `${name}: ${second.errors}`);
    assert.deepEqual(plainFiles(join(root, 'data')), [], name);
    const last = await openSet(t, outside, lab.key, second.said.set);
    assert.equal(last.manifest.blobs.length, 3, name);
    for (const s of setsIn(outside)) {
      assert.ok(!old.includes(s), `${name}: an old set stayed`);
      if (readdirSync(join(outside, 'sets', s)).includes('manifest.age'))
        await openSet(t, outside, lab.key, s);
    }
    // One sealed file for each blob, and none of what was purged.
    const index = JSON.parse(readFileSync(join(root, 'data', 'backup-index.json'), 'utf8')) as object;
    assert.ok('blobs' in index);
    assert.equal(readdirSync(join(outside, 'blobs')).length, 3, name);
  });
  assert.equal(kills, cases.length);
  t.diagnostic(`${kills} kills`);
});

test('backup.crash_matrix: killed while older sets are mended, each of them opens or is known to be damaged', async (t) => {
  const lab = await backupLab(t);
  const shared = await lab.say('in every set', 2000);
  for (const night of [1, 2, 3]) {
    await lab.say(`night ${night}`, 1000);
    await lab.runner.run('nightly');
    await lab.clock.advance(DAY);
  }
  const old = setsIn(lab.to.root);
  assert.equal(old.length, 3);
  const { manifest } = await lab.open(old[0] ?? '');
  const stored = manifest.blobs.find((b) => b.plain === shared)?.stored;
  flip(join(lab.to.root, 'blobs', `${stored}.age`), -100);
  await lab.readBack();
  const copy = copies(lab);
  const whole = await runChild(copy('whole'));
  assert.ok(whole.said !== null, whole.errors);
  const cases = Array.from({ length: whole.said.calls }, (_, i) => [
    { XINU_CHILD_CALL: `before ${i + 1}` },
    { XINU_CHILD_CALL: `after ${i + 1}` },
  ]).flat();
  // The file, the database and home/ of the new set with its manifest, three older manifests, and what goes.
  assert.ok(whole.said.calls >= 7, String(whole.said.calls));
  await inLanes(3, cases, async (fault) => {
    const name = fault.XINU_CHILD_CALL;
    const root = copy(name);
    const outside = join(root, 'outside');
    const first = await runChild(root, fault);
    assert.ok(first.killed, `${name}: ${first.errors}`);
    const withManifest = setsIn(outside).filter((s) =>
      readdirSync(join(outside, 'sets', s)).includes('manifest.age'),
    );
    for (const s of old) assert.ok(withManifest.includes(s), `${name}: an old set is gone`);
    const second = await runChild(root);
    assert.ok(second.said !== null, `${name}: ${second.errors}`);
    for (const s of setsIn(outside))
      if (readdirSync(join(outside, 'sets', s)).includes('manifest.age'))
        await openSet(t, outside, lab.key, s);
    const index = JSON.parse(readFileSync(join(root, 'data', 'backup-index.json'), 'utf8')) as {
      sets: Record<string, { bad: string[] }>;
    };
    assert.ok(
      Object.values(index.sets).every((s) => s.bad.length === 0),
      name,
    );
    assert.equal(
      readdirSync(join(outside, 'blobs')).length,
      4,
      `${name}: each file once, and no damaged one`,
    );
  });
  t.diagnostic(`${cases.length} kills`);
});

test('backup.crash_matrix: killed while damaged files are put back, each is whole or still known to be damaged', async (t) => {
  const lab = await backupLab(t);
  const names = [String(await lab.say('one', 2000)), String(await lab.say('two', 2000))];
  const right = names.map((name) => readFileSync(join(lab.dir.blobs, name)));
  await lab.runner.run('nightly');
  rmSync(join(lab.dir.blobs, names[0] ?? ''));
  writeFileSync(join(lab.dir.blobs, names[1] ?? ''), 'short');
  await lab.clock.advance(DAY);
  const copy = copies(lab);
  const cases = ['before', 'after'].flatMap((when) => [1, 2].map((n) => `${when}_put_back:${n}`));
  await inLanes(2, cases, async (at) => {
    const root = copy(at);
    const first = await runChild(root, { XINU_FAULT: at });
    assert.ok(first.killed, `${at}: ${first.errors}`);
    const second = await runChild(root);
    assert.ok(second.said !== null, `${at}: ${second.errors}`);
    for (const [i, name] of names.entries())
      assert.ok(readFileSync(join(root, 'data', 'blobs', name)).equals(right[i] ?? Buffer.of()), at);
    assert.deepEqual(plainFiles(join(root, 'data')), [], at);
    const { manifest } = await openSet(t, join(root, 'outside'), lab.key, second.said.set);
    assert.deepEqual([manifest.blobs.length, manifest.lost], [2, undefined], at);
  });
  t.diagnostic(`${cases.length} kills`);
});
