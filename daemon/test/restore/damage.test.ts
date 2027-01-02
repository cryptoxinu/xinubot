import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { reasonOf } from '../../src/backup/destination.ts';
import { sealBytes, withTag } from '../../src/backup/seal.ts';
import type { Whereabouts } from '../../src/backup/whereabouts.ts';
import { XinuError } from '../../src/errors.ts';
import { writeCopy } from '../../src/ledger/copy.ts';
import { LedgerFile } from '../../src/ledger/file.ts';
import { partsOf } from '../../src/restore/fetch.ts';
import { type BackupLab, backupLab, flip } from '../support/backup-lab.ts';
import { DAY } from '../support/jobs-lab.ts';
import { tryRestore } from '../support/used-daemon.ts';
import { type NewMac, newMac, step3 } from '../support/new-mac.ts';

test('restore.verified: a restart checks attachments both before and after their move', async (t) => {
  const lab = await backupLab(t);
  const name = String(await lab.say('the harbour', 3000));
  await lab.runner.run('nightly');
  const [set = ''] = lab.sets();
  const mac = newMac(t, { disk: lab.to.root, key: lab.key, set });
  const killed = await tryRestore(t, mac, { XINU_FAULT: 'before_restore_placed:1' });
  assert.equal(killed.signal, 'SIGKILL');
  assert.equal(mac.files.journal()?.step, 'verified');
  const staged = join(partsOf(mac.files.staging).blobs, name);
  const moved = join(mac.root, 'blobs', name);
  flip(staged, -1);
  await assert.rejects(step3(mac), (e) => reasonOf(e) === 'blob_missing');
  assert.equal(mac.files.journal()?.step, 'verified');
  renameSync(staged, moved);
  await assert.rejects(step3(mac), (e) => reasonOf(e) === 'blob_missing');
  assert.equal(mac.files.journal()?.step, 'verified');
  flip(moved, -1);
  await step3(mac);
  assert.equal(mac.files.journal()?.step, 'placed');
});

const filesLost = (e: unknown): boolean => e instanceof XinuError && e.details?.['reason'] === 'files_lost';
const lostIn = (mac: NewMac): Whereabouts[] =>
  JSON.parse(readFileSync(partsOf(mac.files.staging).lost, 'utf8')) as Whereabouts[];
/** What Xinu Host writes when the owner says to go on without what it has shown. */
function goOnWithout(mac: NewMac, files: string[]): void {
  const j = mac.files.journal();
  assert.ok(j !== null);
  mac.files.write({ ...j, without: files });
}
async function storedAt(lab: BackupLab, set: string, plain: string): Promise<string> {
  const { manifest } = await lab.open(set);
  const stored = manifest.blobs.find((b) => b.plain === plain)?.stored;
  return join(lab.to.root, 'blobs', `${stored}.age`);
}

test('restore.files_lost: it stops before anything is in place, says which file it is, and goes on without it on the word of the owner', async (t) => {
  const lab = await backupLab(t);
  const kept = String(await lab.say('the harbour', 3000));
  const first = String(await lab.say('the mill', 3000));
  const second = String(await lab.say('the bridge', 3000));
  await lab.runner.run('nightly');
  const [set = ''] = lab.sets();
  const paths = [await storedAt(lab, set, first), await storedAt(lab, set, second)];
  flip(paths[0] ?? '', -100);

  const mac = newMac(t, { disk: lab.to.root, key: lab.key, set });
  await assert.rejects(step3(mac), filesLost);
  assert.deepEqual([mac.files.journal()?.step, mac.files.journal()?.error], ['begun', 'files_lost']);
  const [title] = lab.store.readTx((r) => r.prepare('SELECT title FROM threads').all());
  const [lost, ...more] = lostIn(mac);
  assert.deepEqual(more, []);
  assert.deepEqual(
    [lost?.sha256, lost?.kind, lost?.name, lost?.talk],
    [first, 'picture', 'a.png', title?.['title']],
  );
  assert.equal(readdirSync(join(mac.root, 'blobs')).length, 0);
  const there = join(partsOf(mac.files.staging).blobs, kept);
  const { ino } = statSync(there);

  // The word is for the files that were shown, and one that is damaged since then is shown too.
  goOnWithout(mac, [first]);
  rmSync(paths[1] ?? '');
  // It lies in staging already, so its loss over there matters to nobody.
  await step3(mac);
  assert.equal(statSync(join(mac.root, 'blobs', kept)).ino, ino, 'nothing was fetched twice');
  assert.deepEqual(readdirSync(join(mac.root, 'blobs')).sort(), [kept, second].sort());
  assert.deepEqual(
    mac.files.found().lost.map((l) => l.plain),
    [first],
  );

  const other = newMac(t, { disk: lab.to.root, key: lab.key, set });
  goOnWithout(other, [first]);
  await assert.rejects(step3(other), filesLost);
  assert.deepEqual(new Set(lostIn(other).map((l) => l.sha256)), new Set([first, second]));
  goOnWithout(other, [first, second]);
  await step3(other);
  assert.deepEqual(readdirSync(join(other.root, 'blobs')), [kept]);
});

test('restore.files_lost: what was damaged before the set was made is asked for in the same way', async (t) => {
  const lab = await backupLab(t);
  const kept = String(await lab.say('the harbour', 3000));
  const lost = String(await lab.say('the mill', 3000));
  rmSync(join(lab.dir.blobs, lost));
  await lab.runner.run('nightly');
  const mac = newMac(t, { disk: lab.to.root, key: lab.key, set: lab.sets()[0] ?? '' });
  await assert.rejects(step3(mac), filesLost);
  assert.deepEqual(
    lostIn(mac).map((l) => l.sha256),
    [lost],
  );
  goOnWithout(mac, [lost]);
  await step3(mac);
  assert.deepEqual(readdirSync(join(mac.root, 'blobs')), [kept]);
  const { lost: broken, lostBefore, checks } = mac.files.found();
  assert.deepEqual([broken, lostBefore], [[], [lost]], 'the set keeps what it promises');
  const files = checks.find((c) => c.name === 'blobs');
  assert.deepEqual([files?.ok, files?.detail], [true, '1 of 1 opened, 1 lost before it was made']);
});

/** `ledger.age` with purges under these numbers. */
async function ledgerThere(
  t: TestContext,
  lab: BackupLab,
  lines: readonly (readonly [n: number, id: string])[],
) {
  const dir = mkdtempSync(join(dirname(lab.to.root), 'ledger-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = new LedgerFile(join(dir, 'lines'));
  for (const [n, tombstoneId] of lines) {
    file.startAfter(n - 1);
    file.add({
      entry: {
        ...{ v: 1, kind: 'purge', tombstoneId, at: n, refs: [], digests: [], gitObjects: [] },
        keepOldSets: false,
      },
    });
  }
  const path = join(lab.to.root, 'ledger.age');
  rmSync(path, { force: true });
  await sealBytes(Buffer.from(withTag(writeCopy(['a-key'], file.text()), lab.key)), path, lab.key);
}

test('restore.old_ledger: one that lacks what any set there has known counts as missing', async (t) => {
  const lab = await backupLab(t);
  const id = (n: number): string => `tmb_${String(n).padStart(26, '0')}`;
  await lab.say('one', 1000);
  await lab.runner.run('nightly');
  await lab.clock.advance(DAY);
  lab.purge(id(1));
  lab.purge(id(2));
  await lab.say('two', 1000);
  await lab.runner.run('nightly');
  const [older = ''] = lab.sets();
  assert.equal(lab.sets().length, 2);
  for (const [what, lines, wanted] of [
    [
      'whole',
      [
        [1, id(1)],
        [2, id(2)],
      ],
      'ok',
    ],
    [
      'longer than the sets know',
      [
        [1, id(1)],
        [2, id(2)],
        [3, id(3)],
      ],
      'ok',
    ],
    ['of a day before', [[1, id(1)]], 'missing'],
    [
      'as long, but another one',
      [
        [1, id(1)],
        [2, id(9)],
      ],
      'missing',
    ],
    ['empty', [], 'missing'],
    // Made again, so that the numbers are others and every line is there.
    [
      'made again',
      [
        [3, id(2)],
        [4, id(1)],
      ],
      'ok',
    ],
  ] as const) {
    await ledgerThere(t, lab, lines);
    // The set that is restored knows neither of them itself.
    const mac = newMac(t, { disk: lab.to.root, key: lab.key, set: older });
    await step3(mac);
    assert.equal(mac.files.found().ledgerCopy, wanted, what);
  }
});

test('restore.old_ledger: with a newest set that nobody can read, or a claim that knows more, it counts as missing', async (t) => {
  const lab = await backupLab(t);
  const id = (n: number): string => `tmb_${String(n).padStart(26, '0')}`;
  for (const n of [1, 2, 3]) {
    await lab.say(`day ${n}`, 1000);
    lab.purge(id(n));
    await lab.runner.run('nightly');
    await lab.clock.advance(DAY);
  }
  const [first = '', second = '', third = ''] = lab.sets();
  const asks = async (wanted: 'ok' | 'missing', what: string): Promise<void> => {
    const mac = newMac(t, { disk: lab.to.root, key: lab.key, set: first });
    await step3(mac);
    assert.equal(mac.files.found().ledgerCopy, wanted, what);
  };
  const all = [1, 2, 3].map((n) => [n, id(n)] as const);
  await ledgerThere(t, lab, all);
  await asks('ok', 'whole');
  // Lines that no set has seen: only the claim says that there were more.
  for (let n = 4; n <= 5; n++) lab.purge(id(n));
  await lab.runner.copyLedger();
  await ledgerThere(t, lab, all);
  await asks('missing', 'a line after the newest set');
  await ledgerThere(t, lab, [...all, [4, id(4)], [5, id(5)]]);
  await asks('ok', 'with these lines');

  const manifest = (set: string): string => join(lab.to.root, 'sets', set, 'manifest.age');
  flip(manifest(second), -20);
  await asks('ok', 'a newer set says more than one in the middle');
  flip(manifest(third), -20);
  await asks('missing', 'nobody knows what the newest one had known');
});

test('restore.files_unread: a file that cannot be read just now is no damaged one, and another try brings it', async (t) => {
  const lab = await backupLab(t);
  const first = String(await lab.say('the mill', 3000));
  const second = String(await lab.say('the bridge', 3000));
  await lab.runner.run('nightly');
  const [set = ''] = lab.sets();
  const [mill, bridge] = [await storedAt(lab, set, first), await storedAt(lab, set, second)];
  chmodSync(mill, 0);
  flip(bridge, -100);
  const mac = newMac(t, { disk: lab.to.root, key: lab.key, set });
  await assert.rejects(step3(mac), (e: unknown) => reasonOf(e) === 'files_unread');
  assert.deepEqual([mac.files.journal()?.step, mac.files.journal()?.error], ['begun', 'files_unread']);
  const lost = lostIn(mac);
  assert.deepEqual(new Set(lost.map((l) => l.sha256)), new Set([first, second]));
  // Xinu Host reads the same text in its own tests (`RestoreFlowTests`), and tells the two apart by it.
  const shared = JSON.parse(
    readFileSync(new URL('../helper/lost-files.json', import.meta.url), 'utf8'),
  ) as Whereabouts[];
  const shape = (l?: Whereabouts): unknown => [l?.kind, l?.unread, Object.keys(l ?? {})];
  for (const [sha256, i] of [
    [first, 0],
    [second, 1],
  ] as const)
    assert.deepEqual(shape(lost.find((l) => l.sha256 === sha256)), shape(shared[i]));
  // What is damaged is asked about only once the rest is there.
  chmodSync(mill, 0o600);
  await assert.rejects(step3(mac), filesLost);
  assert.deepEqual(
    lostIn(mac).map((l) => l.sha256),
    [second],
  );
  goOnWithout(mac, [second]);
  await step3(mac);
  assert.deepEqual(readdirSync(join(mac.root, 'blobs')), [first]);
});

test('restore.unread_list: a ledger or another set that the disk refuses holds up no restore, and counts as missing', async (t) => {
  const lab = await backupLab(t);
  await lab.runner.run('nightly');
  await lab.clock.advance(DAY);
  await lab.runner.run('nightly');
  const [old = '', set = ''] = lab.sets();
  chmodSync(join(lab.to.root, 'sets', old, 'manifest.age'), 0);
  const mac = newMac(t, { disk: lab.to.root, key: lab.key, set });
  await step3(mac);
  assert.equal(mac.files.found().ledgerCopy, 'missing');
});
