import assert from 'node:assert/strict';
import { test } from 'node:test';
import { byHand, eur, shippedTracker, trackerLab } from './support/lab.ts';

test('sums.every_row: code adds up all rows of a tracker for each currency, and says how many have no amount', async (t) => {
  const x = await trackerLab(t);
  x.tracker('pipeline');
  for (let i = 0; i < 30; i++) await x.edit(byHand({ firm: `Firm ${i}`, amount: eur(1010) }));
  await x.edit(byHand({ firm: 'Oak', amount: { minor: 500, currency: 'USD' } }));
  await x.edit(byHand({ firm: 'Elm' }));
  const talk = x.chat();
  await x.tell(talk, 'How much is it?');
  const { value } = await x.use(talk, 'query', { collection: 'pipeline', limit: 5 });
  assert.equal(value.records?.length, 5);
  assert.deepEqual(value['sums'], [
    { field: 'amount', sum: '303.00 EUR', rows: 30, rowsWithoutAmount: 1 },
    { field: 'amount', sum: '5.00 USD', rows: 1, rowsWithoutAmount: 1 },
  ]);
  assert.equal(value['noAmount'], 1);
  // Only the rows that were asked for.
  const some = await x.use(talk, 'query', {
    collection: 'pipeline',
    where: [{ field: 'firm', op: 'in', value: ['Firm 1', 'Firm 2'] }],
  });
  assert.deepEqual(some.value['sums'], [{ field: 'amount', sum: '20.20 EUR', rows: 2 }]);
  const names = await x.use(talk, 'query', { collection: 'pipeline', fields: ['firm'] });
  assert.equal(names.value['sums'], undefined);
});

test('sums.double: a receipt that may be there twice stays in the sum, which says so', async (t) => {
  const x = await trackerLab(t);
  x.put(shippedTracker('work', 'receipts'));
  const put = (values: Parameters<typeof byHand>[0]) => x.edit(byHand(values), 'work/receipts');
  await put({ shop: 'Lamps', date: '2026-12-01', total: eur(4990), number: 'O-5' });
  await put({ shop: 'Lamps', date: '2026-12-03', total: eur(4990), number: 'INV-77' });
  await put({ shop: 'Chairs', date: '2026-12-03', total: eur(2000) });
  await put({ shop: 'Chairs', date: '2026-12-09', total: eur(-2000), number: 'R-1' });
  const talk = x.chat();
  await x.tell(talk, 'How much is it?');
  const { value } = await x.use(talk, 'query', { collection: 'receipts' });
  assert.deepEqual(value['sums'], [
    {
      ...{ field: 'total', sum: '99.80 EUR', rows: 4, belowZero: '-20.00 EUR', aboveZero: '119.80 EUR' },
      includes: 'including 1 that may be a double: 49.90 EUR',
    },
  ]);
  const one = await x.use(talk, 'query', { collection: 'receipts', oneSumIn: 'EUR', limit: 1 });
  assert.deepEqual(one.value['oneSum'], [{ field: 'total', sum: '99.80 EUR' }]);
  assert.deepEqual(one.value['sums'], value['sums'], 'the same rows and warning, even on a single-row page');
  // One of the two alone is counted once, so there is nothing to doubt.
  const day = await x.use(talk, 'query', {
    collection: 'receipts',
    where: [{ field: 'date', op: 'eq', value: '2026-12-01' }],
  });
  assert.deepEqual(day.value['sums'], [{ field: 'total', sum: '49.90 EUR', rows: 1 }]);
});
