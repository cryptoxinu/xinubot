import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sheetKey } from '../../src/policy/sheet-items.ts';
import { type OnlineSheet, putLink } from '../../src/sheet-links/link.ts';
import { endReaders, readersOf } from '../../src/sheet-links/readers.ts';
import { signed } from '../support/engine-start.ts';
import { newMac } from '../support/new-mac.ts';
import { accountRow, insert } from '../support/seed-rows.ts';
import { onNewMac, pairAgain, resume, usedDaemon } from '../support/used-daemon.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

const ACCOUNT = `acc_${'7'.padStart(26, '0')}`;
const sheetOf = (fileId: string): OnlineSheet => ({ account: ACCOUNT, fileId, name: `The ${fileId}` });
const [KEPT, WITHDRAWN] = [sheetOf('orchard'), sheetOf('meadow')];
const PEOPLE = ['dana@example.com'];
const readers = (d: WholeDaemon): (string[] | null)[] =>
  d.store.readTx((r) => [KEPT, WITHDRAWN].map((at) => readersOf(r, at)));

test('restore.sheet_readers: nobody whom the owner had signed for may write in a sheet after a restore, whether that was withdrawn since or not', async (t) => {
  let was: ReturnType<typeof readers> = [];
  let then: ReturnType<typeof readers> = [];
  const used = await usedDaemon(t, {
    before(d) {
      insert(d.store, 'accounts', [accountRow(ACCOUNT, 'files', {})]);
      d.store.tx((tx) => {
        for (const [i, file] of [KEPT, WITHDRAWN].entries()) {
          putLink(
            tx,
            {
              ...{
                space: 'personal',
                collection: `list-${i}`,
                state: 'known',
                why: 'shared',
                next: 'first',
                file,
              },
              ...{ columns: { Company: 'firm' }, tag: '0'.repeat(64), table: { sheet: 'Firms' }, fills: [] },
              ...{ seen: null, last: null, threadId: null, cardId: null, askedBy: null, agreed: null },
              ...{ goes: 'in', wrote: null },
            },
            Date.now(),
          );
          signed(tx, { kind: 'thing_setting', key: sheetKey(file), value: PEOPLE, at: Date.now() });
        }
      });
      was = readers(d);
    },
    after(d) {
      d.store.tx((tx) => endReaders(tx, WITHDRAWN));
      then = readers(d);
      return Promise.resolve();
    },
  });
  assert.deepEqual(
    [was, then],
    [
      [PEOPLE, PEOPLE],
      [PEOPLE, null],
    ],
  );

  const d = await onNewMac(t, newMac(t, used), []);
  await resume(await pairAgain(d, used.d.phone));
  assert.equal(await d.host.need('sheet-links'), 'ready', d.lines.slice(-8).join(''));
  assert.equal(d.rows('SELECT 1 FROM sheet_links').length, 2, 'the set was made before');
  assert.deepEqual(readers(d), [null, null]);
  await d.stop();
});
