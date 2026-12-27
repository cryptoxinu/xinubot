import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { ownerZone } from '../../src/engine/zone.ts';
import { listParts, tableOf } from '../../src/trackers/list-job.ts';
import { codeIs } from '../support/temp-store.ts';
import { type TrackerLab, byHand, shippedTracker, trackerLab } from './support/lab.ts';

const DAY = 24 * 60 * 60_000;
const BILLS = `
fields:
  - { name: number, type: text }
  - { name: firm, type: text }
  - { name: amount, type: money }
  - { name: due, type: date }
  - { name: status, type: select, options: [open, paid] }
key: [number]
writers: [primary]
`;
const OVERDUE: JsonObject = {
  ...{ collection: 'bills', columns: ['firm', 'amount', 'due'], title: 'Overdue bills' },
  where: [
    { field: 'due', op: 'lt', value: 'today' },
    { field: 'status', op: 'ne', value: 'paid' },
  ],
  sort: [{ field: 'due' }],
};
const at = (x: TrackerLab, bot = 'primary') => ({ space: 'work', bot, now: x.clock.now() });
const listed = (x: TrackerLab, params: JsonObject = OVERDUE) =>
  x.store.readTx((r) => tableOf(r, params, at(x)));

test('list.overdue: what fits on the day of the look stands on the card, and with nothing that fits there is none', async (t) => {
  const x = await trackerLab(t);
  x.tracker('bills', BILLS);
  const day = (days: number): string =>
    Temporal.Instant.fromEpochMilliseconds(x.clock.now() + days * DAY)
      .toZonedDateTimeISO(x.store.readTx(ownerZone))
      .toPlainDate()
      .toString();
  const [first, second] = [day(0), day(1)];
  const add = (number: string, firm: string, due: string, status = 'open'): Promise<JsonObject> =>
    x.edit(byHand({ number, firm, due, status, amount: { minor: 12_050, currency: 'EUR' } }), 'work/bills');
  await add('1', 'Birch', second);
  await add('2', 'Ash', first);
  await add('3', 'Cedar', day(-9), 'paid');
  await add('4', 'Dogwood', day(40));
  assert.equal(listed(x), null, 'one that is due today is not late');
  await x.away(2 * DAY);
  const { card, labels } = listed(x) ?? assert.fail('two are late');
  assert.deepEqual(
    [card.title, card.columns, card.rows],
    [
      'Overdue bills',
      ['firm', 'amount', 'due'],
      [
        ['Ash', '120.50 EUR', first],
        ['Birch', '120.50 EUR', second],
      ],
    ],
  );
  assert.equal(card.records?.length, 2);
  assert.deepEqual([labels.private, labels.spaces, labels.untrusted], [true, ['work'], false]);

  // More than a card holds: it says how many there are.
  for (let i = 10; i < 70; i++) await add(String(i), `Firm ${i}`, first);
  const full = listed(x)?.card;
  assert.deepEqual([full?.rows.length, full?.title], [50, 'Overdue bills (50 of 62)']);
});

test('list.check: what could never be answered is refused before the owner signs it, and the words say what it lists', async (t) => {
  const x = await trackerLab(t);
  x.tracker('bills', BILLS);
  x.put(shippedTracker('work', 'answers'));
  const parts = listParts(() => x.clock.now());
  const check = (params: JsonObject, bot = 'primary'): void =>
    x.store.readTx((r) => parts.check?.(params, { r, bot, space: 'work' }));
  check(OVERDUE);
  for (const wrong of [
    { ...OVERDUE, collection: 'nowhere' },
    { ...OVERDUE, columns: ['firm', 'owner'] },
    { ...OVERDUE, where: [{ field: 'late', op: 'eq', value: 'yes' }] },
    { ...OVERDUE, where: [{ field: 'firm', op: 'lt' }] },
    { ...OVERDUE, where: [{ field: 'due', op: 'before', value: 'today' }] },
    { ...OVERDUE, script: 'rm' },
    {},
  ])
    assert.throws(
      () => check(wrong as JsonObject),
      (e) => codeIs('invalid_argument')(e) || codeIs('not_found')(e),
      JSON.stringify(wrong),
    );
  assert.equal(
    parts
      .describe?.(OVERDUE)
      .map((s) => ('text' in s ? s.text : s.name))
      .join(''),
    'Lists the rows of your tracker bills in which due is before or below today and status is not paid. ' +
      'It asks no model, and says nothing when there are none.',
  );
  // Of a tracker with drafts only what the owner has approved is told.
  await x.edit(byHand({ topic: 'team size', variant: 'short', text: '14 people' }), 'work/answers');
  assert.equal(listed(x, { collection: 'answers' }), null);
});
