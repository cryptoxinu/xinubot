import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { doublesIn, extrasIn, likenessOf } from '../../src/trackers/same-purchase.ts';
import type { Values } from '../../src/trackers/types.ts';
import { fakeTool, words } from '../support/tool-start.ts';
import { type TrackerLab, eur, trackerLab } from './support/lab.ts';

const bought = (o: Values = {}): Values => ({ shop: 'Lamps', date: '2026-12-01', total: eur(4990), ...o });

test('purchase.alike: a number of the shop makes two the same, all else makes them perhaps the same', () => {
  const is = (a: Values, b: Values) => likenessOf(bought(a), bought(b));
  assert.equal(is({ number: 'INV-77' }, { number: 'Invoice no. inv 77', date: '2027-01-02' }), 'same');
  assert.equal(is({ number: 'INV-77' }, { number: 'INV-77', total: eur(4500), shop: 'LAMPS GmbH' }), 'same');
  // The number of an order is not that of its invoice.
  assert.equal(is({ number: 'O-5' }, { number: 'INV-77', date: '2026-12-04' }), 'perhaps');
  assert.equal(is({}, { shop: 'Lamps Outlet' }), 'perhaps');
  for (const other of [
    { shop: 'Chairs' },
    { total: eur(4991) },
    { total: { minor: 4990, currency: 'USD' } },
    { date: '2026-12-08' },
    // Money that came back is no copy of what was paid, and names the same number.
    { number: 'INV-77', total: eur(-4990) },
  ])
    assert.equal(is({ number: 'INV-77' }, other), null, JSON.stringify(other));
  // The next year, and a till that counts from one each morning.
  assert.equal(is({ number: 'INV-77' }, { number: 'INV-77', date: '2027-12-01' }), null);
  assert.equal(is({ number: '12' }, { number: '12', date: '2026-12-02', total: eur(300) }), 'perhaps');
});

test('purchase.extras: of those that belong together all but one may be too many, and a daily coffee is a habit', () => {
  const row = (id: string, o: Values) => ({ id, data: bought(o) });
  const three = [row('a', {}), row('b', { date: '2026-12-03' }), row('c', { total: eur(1) }), row('d', {})];
  assert.deepEqual(
    extrasIn(three).map((x) => x.id),
    ['b', 'd'],
  );
  assert.deepEqual(doublesIn(three).get('a')?.toSorted(), ['b', 'd']);
  const coffee = Array.from({ length: 9 }, (_, i) => row(`k${i}`, { date: `2026-12-0${i + 1}` }));
  assert.deepEqual(extrasIn(coffee), []);
  assert.deepEqual(
    extrasIn([...coffee, row('again', { date: '2026-12-04' })]).map((x) => x.id),
    ['again'],
  );
});

const MAILS: Record<string, string> = {
  order: '2026-12-01T09:00:00Z',
  invoice: '2026-12-02T09:00:00Z',
  corrected: '2026-12-05T09:00:00Z',
  reminder: '2026-12-20T09:00:00Z',
  refund: '2026-12-22T09:00:00Z',
};
/** A mailbox in which each mail says each figure of these tests. */
const mailbox = () =>
  fakeTool('mail', {
    search: {
      labels: { readsPrivate: true, returnsUntrusted: true },
      does: () =>
        words(
          JSON.stringify({
            mails: Object.entries(MAILS).map(([messageId, date]) => ({
              ref: { channel: 'mail', account: 'A', threadId: 'thread', messageId },
              ...{ date, snippet: 'EUR 49.90, EUR 45.00, EUR 52.90, refund of EUR 49.90' },
            })),
          }),
          { origin: 'untrusted' },
        ),
    },
  });
async function put(x: TrackerLab, source: string, values: JsonObject) {
  const [, got] = await x.does(
    x.chat(),
    'Save the receipt.',
    ['mail', { op: 'search' }],
    ['tracker', { op: 'upsert', collection: 'receipts', values: bought(values), source }],
  );
  assert.ok(got);
  return { ...got, row: got.value.records?.[0] ?? assert.fail(got.text) };
}
const shown = (x: TrackerLab) =>
  x
    .records('receipts')
    .filter((r) => r.deletedAt === null)
    .map(({ data }) => [data['date'], (data['total'] as { minor: number }).minor]);

test('purchase.number: invoice, corrected invoice and reminder are one row with every source and an undo', async (t) => {
  const x = await trackerLab(t, { tools: [mailbox()] });
  const number = 'INV-77';
  const first = await put(x, 'invoice', { number });
  const corrected = await put(x, 'corrected', { number, total: eur(4500), date: '2026-12-05' });
  assert.deepEqual([corrected.row.id, corrected.row.change], [first.row.id, 'changed']);
  assert.deepEqual(shown(x), [['2026-12-01', 4500]], 'the later total, and the day of the purchase');
  await put(x, 'reminder', { number, total: eur(4500), date: '2026-12-20' });
  const refs = () => x.revisions(first.row.id).map((r) => r.evidence[0]?.ref);
  assert.deepEqual(refs(), ['invoice', 'corrected', 'reminder']);
  // Each of them read again the next day changes nothing, also when the bot leaves the number out.
  for (const [source, more] of [
    ['invoice', { number }],
    ['corrected', { total: eur(4500), date: '2026-12-05' }],
    ['reminder', { total: eur(4500), date: '2026-12-20' }],
  ] as const) {
    const again = await put(x, source, more);
    assert.deepEqual([again.row.id, again.row.change], [first.row.id, 'unchanged'], source);
  }
  assert.deepEqual(refs(), ['invoice', 'corrected', 'reminder']);
  await x.undo(first.row.id, 3);
  assert.deepEqual(shown(x), [['2026-12-01', 4990]]);
});

test('purchase.order: a mailbox gives the newest first, and the newest word of the shop still counts', async (t) => {
  const x = await trackerLab(t, { tools: [mailbox()] });
  const number = 'INV-77';
  await put(x, 'corrected', { number, total: eur(4500), date: '2026-12-05' });
  await put(x, 'invoice', { number, date: '2026-12-02', what: 'One lamp' });
  assert.deepEqual(shown(x), [['2026-12-02', 4500]]);
  assert.equal(x.records('receipts')[0]?.data['what'], 'One lamp');
});

test('purchase.refund: money that came back never takes the place of what was paid', async (t) => {
  const x = await trackerLab(t, { tools: [mailbox()] });
  await put(x, 'invoice', { number: 'INV-77' });
  await put(x, 'refund', { number: 'INV-77', total: eur(-4990), date: '2026-12-22' });
  assert.deepEqual(shown(x), [
    ['2026-12-01', 4990],
    ['2026-12-22', -4990],
  ]);
});

test('purchase.perhaps: an invoice after its order stays beside it, is told once, and shows in what is read', async (t) => {
  const x = await trackerLab(t, { tools: [mailbox()] });
  const order = await put(x, 'order', { number: 'O-5' });
  assert.equal(order.value['perhapsSame'], undefined);
  const invoice = await put(x, 'invoice', { number: 'INV-77', date: '2026-12-02' });
  assert.equal(invoice.row.change, 'added');
  assert.deepEqual(
    (invoice.value['perhapsSame'] as { id: string }[]).map((r) => r.id),
    [order.row.id],
  );
  assert.equal((await put(x, 'invoice', { number: 'INV-77' })).value['perhapsSame'], undefined, 'once');
  const [got] = await x.does(x.chat(), 'What have I bought?', [
    'tracker',
    { op: 'query', collection: 'receipts' },
  ]);
  assert.deepEqual(
    got?.value.records?.map((r) => r['perhapsSameAs']),
    [[invoice.row.id], [order.row.id]],
  );
});

test('purchase.hand: what the owner wrote by hand stands, and a mail that corrects it asks them', async (t) => {
  const x = await trackerLab(t, { tools: [mailbox()] });
  const made = await put(x, 'order', { shop: 'Chairs' });
  await x.edit({ type: 'upsert', values: bought({ number: 'INV-77' }) }, 'work/receipts');
  const got = await put(x, 'corrected', { number: 'INV-77', total: eur(4500), date: '2026-12-05' });
  assert.notEqual(got.row.id, made.row.id);
  assert.equal(got.value.proposals?.length, 1);
  assert.equal(x.records('receipts').length, 2);
  // Without a number it is only alike.
  await put(x, 'invoice', { date: '2026-12-02' });
  assert.equal(x.records('receipts').length, 3);
});
