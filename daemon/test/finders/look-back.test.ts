import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DigestCard } from '@xinu/proto';
import { morningLines, putEveningCard, putWeekCard, weekLines } from '../../src/finders/look-back.ts';
import { DAY, NINE } from '../support/scheduler-lab.ts';
import { type FindLab, findLab } from './support/lab.ts';

const HOUR = 60 * 60_000;
const MIDNIGHT = NINE - 9 * HOUR;
/** Six days after the Monday of the lab. */
const SUNDAY = 6 * DAY;
const digests = (x: FindLab): { title: string; items: string[] }[] =>
  x.lab.b.cards('digest').map((c) => {
    const { title, items } = c.body as unknown as DigestCard;
    return {
      title,
      items: items.map((i) => (i.section === undefined ? i.title : `${i.section}: ${i.title}`)),
    };
  });

test('look_back.evening: a card at half past six when something is still open, and none on another evening', async (t) => {
  const x = await findLab(t);
  const { b } = x.lab;
  const evening = (): void => b.tx((t2) => putEveningCard(t2, x.finds, b.clock.now()));
  x.offer({ key: 'far', title: 'Pay in ten days' });
  evening();
  assert.deepEqual(digests(x), []);

  x.offer({ key: 'now', title: 'Pay today', clock: MIDNIGHT + 8 * HOUR });
  x.offer({
    key: 'next',
    title: 'Send the plan',
    kind: 'promise',
    clock: MIDNIGHT + DAY + 8 * HOUR,
    fields: { who: 'Dana', checkedAt: NINE },
  });
  x.offer({ key: 'gift', title: 'A parcel', kind: 'delivery', clock: MIDNIGHT + 8 * HOUR });
  const done = x.offer({ key: 'done', title: 'Pay the water' });
  x.sweep();
  b.tx((t2) => x.finds.close(t2, x.all().find((f) => f.id === done.id) ?? done, 'It is paid.'));
  evening();
  const [together, ...cards] = digests(x);
  assert.equal(together?.title, '3 bills, 1 thing you said you would do, 1 parcel');
  assert.ok(together?.items.includes('Settled: Pay the water'));
  assert.ok(!together?.items.includes('Pay the water'));
  assert.deepEqual(cards, [
    {
      title: 'Before the day ends',
      items: ['Still open: Pay today', 'Tomorrow, early: Send the plan', 'Today: Settled today: 1 bill'],
    },
  ]);
  b.tx((tx) => x.finds.act(tx, done.id, { state: 'undo' }, { who: 'owner', deviceId: b.phone.deviceId }));
  assert.ok(digests(x)[0]?.items.includes('Pay the water'));
});

test('look_back.week: what was settled and what comes, on a Sunday alone', async (t) => {
  const x = await findLab(t);
  const { b } = x.lab;
  x.offer({ key: 'a', title: 'Pay the power' });
  const paid = x.offer({ key: 'b', title: 'Pay the water' });
  x.offer({ key: 'c', title: 'Pay in a month', clock: NINE + 30 * DAY, endsAt: NINE + 40 * DAY });
  x.sweep();
  b.tx((t2) => x.finds.close(t2, x.all().find((f) => f.id === paid.id) ?? paid, 'It is paid.'));
  const week = (at: number) => b.read((r) => weekLines(r, 'personal', at)).items.map((i) => i.title);
  assert.deepEqual(week(NINE), []);
  assert.deepEqual(week(NINE + SUNDAY), ['Settled this week: 1 bill', 'Pay the power']);
  b.tx((t2) => putWeekCard(t2, x.finds, NINE + SUNDAY));
  assert.deepEqual(digests(x).at(-1), {
    title: 'Your week',
    items: ['Settled this week: 1 bill', 'Pay the power'],
  });
  assert.deepEqual(
    b.read((r) => weekLines(r, 'work', NINE + SUNDAY)).items,
    [],
    'the other space hears nothing of it',
  );
});

test('look_back.morning: what is due on the day and what is new, and nothing the owner has arranged', async (t) => {
  const x = await findLab(t);
  const { b } = x.lab;
  const lines = (at: number) =>
    b.read((r) => morningLines(r, 'personal', at, NINE - DAY)).items.map((i) => i.title);
  const f = x.offer({ title: 'Pay the power' });
  assert.deepEqual(lines(NINE + HOUR), ['Pay the power'], 'new, and told nowhere else');
  x.sweep();
  assert.deepEqual(lines(NINE + HOUR), [], 'it has a card');
  const due = NINE + 10 * DAY - HOUR;
  assert.deepEqual(lines(due), ['Pay the power']);
  b.tx((t2) =>
    x.finds.act(t2, f.id, { state: 'yes', act: 'remind' }, { who: 'owner', deviceId: b.phone.deviceId }),
  );
  assert.deepEqual(lines(due), []);
});
