import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { type Claim, readClaim } from '../../src/backup/manifest.ts';
import { SealedPlace, emptyFolders } from '../../src/backup/place.ts';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { WorkerLink } from '../../src/backup/worker-link.ts';
import { readCopy, writeCopy } from '../../src/ledger/copy.ts';
import { takeNewestLedger } from '../../src/restore/newest.ts';
import { sessionAt, sessionPlace } from '../../src/restore/session.ts';
import { bytesIn } from '../support/copy-back.ts';
import { FolderDestination } from '../support/folder-destination.ts';
import { tempRoot } from '../support/temp-store.ts';

const SESSION = '0123456789abcdef';
const NOW = 1_000_000;
/** The lines of a ledger that stopped these things, one after the other. */
const lines = (...ids: string[]): string =>
  ids
    .map((id, i) => {
      const line = { n: i + 1, prev: 'none', v: 1, at: i, kind: 'stopped', thing: 'lamp', id };
      return `${JSON.stringify(line)}\n`;
    })
    .join('');

interface Side {
  claim?: Claim;
  /** What it has stopped. */
  ledger?: string[];
  keys?: string[];
}
async function sides(t: TestContext, ours: Side, theirs: Side | null) {
  const root = tempRoot(t);
  const disk = join(dirname(root), 'disk');
  const { copy } = sessionAt(root, SESSION);
  for (const folder of [disk, copy]) mkdirSync(folder, { recursive: true });
  const worker = new WorkerLink();
  t.after(() => worker.end());
  const key = await deriveBundle(randomBytes(32));
  const backup = join(root, 'backup');
  emptyFolders(backup);
  const here = sessionPlace({ root, id: SESSION, key, worker });
  const there = new SealedPlace({
    ...{ to: new FolderDestination({ root: disk, dataDir: root }), worker, key, backup },
  });
  for (const [place, side] of [
    [here, ours],
    [there, theirs],
  ] as const) {
    if (side === null) continue;
    await place.checkFormat({ write: true });
    if (side.claim !== undefined) await place.putText('claim.age', JSON.stringify(side.claim));
    if (side.ledger !== undefined)
      await place.putText('ledger.age', writeCopy(side.keys ?? ['ours'], lines(...side.ledger)));
  }
  return {
    ...{ disk, copy },
    take: () => takeNewestLedger(here, there, NOW),
    async now() {
      const [claim, ledger] = [await here.getText('claim.age'), await here.getText('ledger.age')];
      const read = readCopy(ledger ?? assert.fail('no ledger'));
      return {
        claim: readClaim(claim ?? assert.fail('no claim')),
        keys: read.keys,
        ledger: read.lines.map((l) => (l.kind === 'stopped' ? l.id : l.kind)),
      };
    },
  };
}
const claim = (installId: string, epoch: number, ledger: number): Claim => ({
  ...{ installId, epoch, at: 5, ledger },
});

test('put_back.newest: the ledger that knows more goes along, with the highest epoch, and the place is only read', async (t) => {
  // The bot went on after the copy was made, and stopped one thing more.
  const x = await sides(
    t,
    { claim: claim('one', 2, 2), ledger: ['a', 'b'] },
    { claim: claim('two', 5, 3), ledger: ['a', 'b', 'c'], keys: ['theirs'] },
  );
  const was = bytesIn(x.disk);
  await x.take();
  assert.deepEqual(await x.now(), {
    ...{ claim: claim('two', 5, 3), keys: ['ours', 'theirs'], ledger: ['a', 'b', 'c'] },
  });
  assert.deepEqual(bytesIn(x.disk), was);

  // What lies there is older than the copy.
  const y = await sides(
    t,
    { claim: claim('one', 4, 3), ledger: ['a', 'b', 'c'] },
    { claim: claim('two', 3, 1), ledger: ['a'] },
  );
  await y.take();
  const after = await y.now();
  assert.deepEqual([after.claim, after.ledger], [claim('one', 4, 3), ['a', 'b', 'c']]);
});

test('put_back.newest: where the two do not agree the longer one goes, and says that it may lack something', async (t) => {
  const x = await sides(
    t,
    { claim: claim('one', 2, 3), ledger: ['a', 'b', 'c'] },
    { claim: claim('two', 3, 2), ledger: ['a', 'other'] },
  );
  await x.take();
  assert.deepEqual(await x.now(), {
    ...{ claim: { ...claim('two', 3, 4), lacks: true }, keys: ['ours'], ledger: ['a', 'b', 'c', 'other'] },
  });

  // Nobody can read what lies there.
  const y = await sides(
    t,
    { claim: claim('one', 2, 1), ledger: ['a'] },
    { claim: claim('two', 1, 2), ledger: ['a', 'b'] },
  );
  writeFileSync(join(y.disk, 'ledger.age'), 'no ledger');
  const was = bytesIn(y.disk);
  await y.take();
  const after = await y.now();
  assert.deepEqual(after.claim, { ...claim('one', 2, 2), lacks: true });
  assert.deepEqual([after.ledger, bytesIn(y.disk)], [['a'], was]);
});

test('put_back.unmarked: without a format file only an empty destination counts as new', async (t) => {
  const x = await sides(
    t,
    { claim: claim('one', 1, 1), ledger: ['a'] },
    { claim: claim('two', 4, 2), ledger: ['a', 'b'] },
  );
  rmSync(join(x.disk, 'format.json'));
  const was = bytesIn(x.disk);
  await x.take();
  assert.deepEqual(
    (await x.now()).ledger,
    ['a', 'b'],
    'the unmarked destination still knows the later entry',
  );
  assert.deepEqual(bytesIn(x.disk), was);
  const y = await sides(t, { claim: claim('one', 1, 1), ledger: ['a'] }, null);
  const folder = join(y.disk, 'sets', '20261224T033000Z-e7-s1200');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'manifest.age'), 'cannot open');
  await assert.rejects(y.take(), { details: { reason: 'place_unmarked' } });
});

test('put_back.newest: an empty place changes nothing, and one that is away is no empty one', async (t) => {
  const x = await sides(t, { claim: claim('one', 2, 1), ledger: ['a'] }, null);
  const was = bytesIn(x.copy);
  await x.take();
  assert.deepEqual([bytesIn(x.copy), bytesIn(x.disk)], [was, {}]);

  const y = await sides(t, { claim: claim('one', 2, 1), ledger: ['a'] }, null);
  rmSync(y.disk, { recursive: true });
  await assert.rejects(y.take(), (e: { details?: { reason?: string } }) => {
    assert.equal(e.details?.reason, 'destination_missing');
    return true;
  });
});
