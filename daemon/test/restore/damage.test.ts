import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { sealBytes, withTag } from '../../src/backup/seal.ts';
import type { Whereabouts } from '../../src/backup/whereabouts.ts';
import { XinuError } from '../../src/errors.ts';
import { writeCopy } from '../../src/ledger/copy.ts';
import { LedgerFile } from '../../src/ledger/file.ts';
import { partsOf } from '../../src/restore/fetch.ts';
import { type BackupLab, backupLab, flip } from '../support/backup-lab.ts';
import { DAY } from '../support/jobs-lab.ts';
import { type NewMac, newMac, step3 } from '../support/new-mac.ts';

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
