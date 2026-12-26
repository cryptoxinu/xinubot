import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, RowCondition, UpcomingFiring } from '@xinu/proto';
import { automationApp } from '../support/automation-app.ts';
import { until } from '../support/model-lab.ts';
import { trackerDay } from '../trackers/support/day.ts';

const MINUTE = 60_000;
const BILLS = `
fields:
  - { name: bill, type: text }
  - { name: status, type: select, options: [open, paid] }
  - { name: amount, type: money }
  - { name: due, type: date }
key: [bill]
writers: [primary]
`;
const row = (o: Partial<RowCondition['row']> = {}): RowCondition => ({
  row: {
    ...{ space: 'personal', tracker: 'bills', key: 'Rent', field: 'status', op: 'is', value: 'paid' },
    ...o,
  },
});

test('daemon.reminder_rows: the form over HTTP, what a phone holds of it, and a row that ends it or keeps it away', async (t) => {
  const d = await trackerDay(t, []);
  for (const part of ['scheduler', 'attention'])
    assert.equal(await d.host.need(part), 'ready', d.lines.slice(-8).join(''));
  const app = automationApp(d.phone);
  d.tracker('bills', BILLS);
  /** The row as it stands is named with it, as in the app. */
  const write = (values: JsonObject): Promise<JsonObject> => {
    const [there] = d.rows('SELECT id, rev FROM records');
    const which = there === undefined ? {} : { recordId: String(there['id']), rev: Number(there['rev']) };
    return d.phone.change('POST', '/trackers/personal/bills/records', {
      op: { type: 'upsert', ...which, values },
    });
  };
  await write({
    bill: 'Rent',
    status: 'open',
    amount: { minor: 90_000, currency: 'EUR' },
    due: '2027-02-01',
  });
  const make = (o: JsonObject) => app.remind({ text: 'Pay the rent', at: '20m', ...o });

  const wrong: [Partial<RowCondition['row']>, RegExp][] = [
    [{ space: 'work' }, /its own space/],
    [{ tracker: 'bill' }, /no tracker/],
    [{ key: 'Power' }, /no row/],
    [{ field: 'state' }, /no field/],
    [{ value: 'payed' }, /cannot be/],
    [{ op: 'above', value: 'paid' }, /no order/],
  ];
  for (const [o, message] of wrong)
    await assert.rejects(make({ unless: row(o) as unknown as JsonObject }), message, JSON.stringify(o));
  assert.deepEqual(await app.upcoming(), [], 'nothing was kept of any');

  const nags = await make({
    ...{ nag: { everyMinutes: 30 }, doneWhen: row() as unknown as JsonObject },
  });
  const away = await make({
    text: 'Move the money',
    unless: row({ field: 'amount', op: 'below', value: 100 }) as unknown as JsonObject,
  });
  const held = async (slug: string): Promise<UpcomingFiring[]> =>
    (await app.upcoming()).filter((f) => f.slug === slug);
  const [first, ...again] = await held(nags.slug);
  assert.equal(first?.nags, undefined);
  assert.ok(again.length > 3, 'the phone rings again by itself while the Mac is away');
  assert.ok(again.every((f) => f.nags === first?.firingId));
  assert.equal(
    again[0]?.firingId,
    `rem:primary/${nags.slug}:g:${first?.firingId.split(`${nags.slug}:`)[1]}:1`,
  );
  assert.match(
    (await held(away.slug))[0]?.unchecked ?? '',
    /^Could not check whether “amount” of “Rent” is below “100”/,
  );

  // The other row condition comes true, so the phone holds nothing of it any more.
  await write({ bill: 'Rent', amount: { minor: 5000, currency: 'EUR' } });
  assert.deepEqual(await held(away.slug), []);
  d.later(21 * MINUTE);
  await app.remind({ text: 'Later', at: '20d' });
  const cards = () => d.rows("SELECT state, body FROM cards WHERE kind = 'reminder'");
  await until('it comes', () => cards().length > 0);
  assert.equal(cards().length, 1, 'the other did not');
  await app.reminder(nags.slug, { state: 'edit', without: ['doneWhen'] });
  await write({ bill: 'Rent', status: 'paid' });
  assert.equal(cards()[0]?.['state'], 'open', 'it was taken out of the form');
  await app.reminder(nags.slug, { state: 'done' });
  assert.deepEqual(await held(nags.slug), []);
});
