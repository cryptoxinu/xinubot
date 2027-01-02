import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dayInWords } from '../../src/backup/whereabouts.ts';
import { ownerZone } from '../../src/engine/zone.ts';
import { exportsWith } from '../../src/export/rows.ts';
import { textAt } from '../../src/tools/files/parts.ts';
import { DAY } from '../support/jobs-lab.ts';
import { memoryStart } from '../support/memory-start.ts';
import { insert } from '../support/seed-rows.ts';
import { DEVICE, NO_LABELS } from '../support/temp-store.ts';

test('export.purge: a wiki line goes with a warning only for saved copies that could hold it', async (t) => {
  const x = await memoryStart(t);
  x.chat({ space: 'work' });
  const page = x.e.newId('wkp');
  const line = x.e.newId('wkl');
  const now = x.clock.now();
  const pageAt = now - 4 * DAY;
  const lineAt = now - 2 * DAY;
  insert(x.store, 'wiki_pages', [
    {
      ...{ id: page, space: 'work', kind: 'project', title_key: 'harbour', title: 'Harbour' },
      ...{ aliases: '[]', rev: 2, state: 'live', labels: JSON.stringify(NO_LABELS), created_at: pageAt },
    },
  ]);
  insert(x.store, 'wiki_lines', [
    {
      ...{ id: line, page_id: page, section: 'Plans', n: 1, text: 'Mend the jetty.' },
      ...{ sources: '[]', written_rev: 2, by_owner: 1, created_at: lineAt },
    },
  ]);
  const saved = (space: string, at: number) => ({
    ...{ id: x.e.newId('exp'), space, device_id: DEVICE, locks: '{}', state: 'saved' },
    ...{ created_at: at, taken_at: at, ended_at: at },
  });
  insert(x.store, 'exports', [
    saved('work', pageAt - DAY),
    saved('work', pageAt),
    saved('work', lineAt),
    saved('personal', now - DAY),
    { ...saved('work', now), state: 'stopped' },
  ]);
  const copies = (ref: string): number[] => x.store.readTx((r) => exportsWith(r, [ref]));
  assert.deepEqual(copies(page), [pageAt, lineAt]);
  assert.deepEqual(copies(line), [lineAt]);

  const purger = x.port('purger');
  const gathered = await purger.gather([line]);
  await purger.written(x.tx((tx) => purger.begin(tx, gathered, false)));
  await purger.idle();
  assert.equal(x.count('SELECT count(*) FROM wiki_lines WHERE id = ?', line), 0);
  const notice = x.openCards('notice').find((c) => c.body['code'] === 'purge_done');
  assert.ok(notice, 'the purge produced a notice in the shared conversation');
  const text = textAt(notice.body, 'text');
  const day = dayInWords(lineAt, x.store.readTx(ownerZone));
  assert.deepEqual(text.match(/An export of [^.]+\./g), [`An export of ${day} may still have this.`]);
});
