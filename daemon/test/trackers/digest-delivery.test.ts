import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sourceRef } from '../../src/connections/registry.ts';
import { watchFaults } from '../../src/engine/fault.ts';
import { deadlinesOf } from '../../src/trackers/deadlines.ts';
import { momentOf } from '../../src/trackers/values.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { booking, tripsDaemon } from '../support/trips-daemon.ts';
import { byHand, trackerLab } from './support/lab.ts';

test('reminders.delivery: cancelling one of two folded pickups leaves just the other on the card', async (t) => {
  const x = await tripsDaemon(t);
  const start = x.at(60);
  const end = x.at(100);
  const rent = (reference: string) =>
    x.comes(
      booking(
        { kind: 'car', provider: 'Sun Cars', reference, start, end, startPlace: 'Lisbon Airport' },
        'desk@suncars.example',
      ),
    );
  const first = rent('SC9921');
  const second = rent('SC7000');
  await x.looked();
  const rows = await x.rowsOf();
  const cancelled = rows.find((r) => r.data['reference'] === 'SC9921') ?? assert.fail();
  const kept = rows.find((r) => r.data['reference'] === 'SC7000') ?? assert.fail();
  assert.equal(x.nextDue(), momentOf(start) - 24 * 60 * 60_000);
  t.after(() => watchFaults(null));
  let changed = false;
  watchFaults((point) => {
    if (point !== 'before_occ_answer' || !x.states('car-reminders').includes('coalesced')) return;
    watchFaults(null);
    // After the scheduler has read both events, without starting another job.
    x.d.store.tx((tx) =>
      tx
        .prepare("UPDATE records SET data = json_set(data, '$.status', 'cancelled') WHERE id = ?")
        .run([cancelled.id]),
    );
    changed = true;
  });
  await x.to(x.nextDue());
  await x.hasTold(1);
  assert.ok(changed);
  const [card, ...others] = x.digests();
  assert.ok(card);
  assert.deepEqual(others, []);
  assert.deepEqual(
    card.items.map((i) => i.source.ref),
    [kept.id],
  );
  assert.equal(card.title, card.items[0]?.title);
  assert.ok(card.labels.privateSources.includes(sourceRef(x.account, second.thread)));
  assert.ok(!card.labels.privateSources.includes(sourceRef(x.account, first.thread)));
  assert.match(card.items[0]?.summary ?? '', /SC7000/);
  assert.doesNotMatch(JSON.stringify(card), /SC9921/);
});

test('records.purge: a Work pipeline row takes the combined morning digest but leaves unrelated cards', async (t) => {
  const x = await trackerLab(t);
  x.tracker('pipeline');
  x.tracker('pipeline', undefined, 'personal');
  const step = (firm: string) => byHand({ firm, next_step: `Call ${firm}`, next_step_due: '2026-01-01' });
  const { id } = await x.edit(step('Birch'));
  assert.ok(typeof id === 'string');
  await x.edit(step('Ash'), 'personal/pipeline');
  const threadId = x.chat({ space: 'personal' });
  const now = Date.parse('2027-05-07T07:00:00Z');
  const morning = (...spaces: string[]) =>
    x.tx((tx) => {
      const items = spaces.flatMap((space) => deadlinesOf(tx, space, now, now - 1).items);
      return tx.putCard({
        ...{ kind: 'digest', threadId, createdBy: 'engine', labels: NO_LABELS },
        fallback: items.map((i) => i.title).join(', '),
        body: { title: 'Friday', range: { from: now - 1, to: now, gaps: [] }, leftOut: 0, items },
      });
    });
  const mixed = morning('personal', 'work');
  const other = morning('personal');
  const card = (key: string) => x.openCards('digest').find((c) => c.id === key);
  assert.match(JSON.stringify(card(mixed)), /Call Birch/);
  assert.match(JSON.stringify(card(mixed)), /Call Ash/);
  const purger = x.port('purger');
  const gathered = await purger.gather([id]);
  await purger.written(x.tx((tx) => purger.begin(tx, gathered, false)));
  await purger.idle();
  assert.equal(
    x.count(
      "SELECT count(*) FROM cards WHERE id = ? AND body ->> 'purged' IS NOT NULL AND fallback IS NULL",
      mixed,
    ),
    1,
  );
  assert.match(JSON.stringify(card(other)), /Call Ash/);
});
