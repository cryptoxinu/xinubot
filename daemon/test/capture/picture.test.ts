import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MessageBlock } from '@xinu/proto';
import { entryLine } from '../../src/capture/entry.ts';
import { meterOf } from '../../src/capture/meter.ts';
import { type Eyes, type PictureWords, READ_MS } from '../../src/capture/photo.ts';
import { type Receipt, receiptOf } from '../../src/capture/receipt.ts';
import { bankOf, isOfBank, isSaidAlone, samePayments } from '../../src/money/views/same.ts';
import { NONE } from '../../src/tools/labels.ts';
import { readSchema } from '../../src/trackers/schema.ts';
import { shippedTemplates } from '../../src/trackers/templates.ts';
import { type Collection, textOf } from '../../src/trackers/types.ts';
import { type CaptureLab, RUNS, captureLab, today } from './support/lab.ts';

const TODAY = '2027-01-20';
const read = (text: string, own: string[] = ['EUR']): Receipt | null =>
  receiptOf(text, { today: TODAY, currencies: new Set(own) });

const CAFE = `Café Morgenrot
Hauptstraße 12
18.01.2027 09:12
2 Kaffee 7,00
Kuchen 4,20
Zwischensumme 11,20
MwSt 20% 1,87
Summe EUR 11,20
Bar 20,00
Rückgeld 8,80`;
const GROCER = `THE CORNER SHOP
01/18/2027 5:14 PM
MILK 3.49
BREAD 4.25
SUBTOTAL 7.74
TAX 0.62
TOTAL
$8.36
VISA **** 1881 $8.36
Total savings 1.10`;

test('capture.picture: a receipt is a shop, a day and what was paid, each as it stands there', () => {
  assert.deepEqual(read(CAFE), {
    ...{ shop: 'Café Morgenrot', day: '2027-01-18', total: { minor: 1120, currency: 'EUR' } },
  });
  assert.deepEqual(read(GROCER, ['USD']), {
    ...{ shop: 'THE CORNER SHOP', day: '2027-01-18', total: { minor: 836, currency: 'USD' } },
  });
  const large = 'Receipt\nHolm & Sons\n3 Dec 2026\nGrand total: £1,249.00\nPaid by card';
  assert.deepEqual(read(large), {
    ...{ shop: 'Holm & Sons', day: '2026-12-03', total: { minor: 124900, currency: 'GBP' } },
  });
  const german = 'Holzmarkt\n2027-01-02\nGesamtbetrag 1.249,50 €\nKartenzahlung';
  assert.equal(read(german)?.total.minor, 124950);
});

test('capture.picture: what is missing, can be meant in two ways or was not paid is no receipt', () => {
  const without: [what: string, text: string, own?: string[]][] = [
    ['no total', CAFE.replace('Summe EUR 11,20\n', 'EUR\n')],
    ['two totals', `${CAFE}\nGesamt 12,20`],
    ['a total of two amounts', CAFE.replace('Summe EUR 11,20', 'Summe EUR 11,20 13,20')],
    ['a total with a tip behind it', GROCER.replace('TOTAL\n$8.36', 'TOTAL $8.36 $10.00'), ['USD']],
    ['no day', CAFE.replace('18.01.2027 ', '')],
    ['two days', `${CAFE}\n19.01.2027`],
    ['a day to come', CAFE.replace('18.01.2027', '28.01.2027')],
    ['a day of long ago', CAFE.replace('18.01.2027', '18.01.2020')],
    ['no currency', CAFE.replace('EUR ', '')],
    [
      'two currencies',
      CAFE.replace('Summe EUR 11,20', 'Summe 11,20').replace('Bar', 'USD Bar').concat('\nEUR'),
    ],
    ['a dollar of nobody knows where', GROCER, []],
    ['a tip to come', `${GROCER}\nTip ______`, ['USD']],
    ['money that came back', `${CAFE}\nStorno`],
    ['an invoice', 'Holm & Sons\nInvoice 77\n18.01.2027\nTotal EUR 90.00'],
    ['an invoice with a day to pay', 'Holm\n18.01.2027\nRechnung\nSumme EUR 90,00\nzahlbar mit Karte'],
    ['no name of a shop', CAFE.replace('Café Morgenrot\nHauptstraße 12\n', 'Kassenbon\n')],
  ];
  for (const [what, text, own] of without) assert.equal(read(text, own ?? ['EUR']), null, what);
});

const METER = `
fields:
  - { name: date, type: date }
  - { name: reading, type: number }
  - { name: ref, type: text }
key: [ref]
writers: [primary]
capture:
  - { words: ['meter|power'], slots: [{ field: reading, type: number, unit: kwh }] }
`;
test('capture.picture: a meter is the one figure beside the unit of one tracker, near to what it has shown', () => {
  const c: Collection = { space: 'work', slug: 'power', schema: readSchema(METER) };
  const how = (before: number[]) => ({
    ...{ fields: c.schema.fields, today: TODAY, before: () => before },
  });
  const shows = (text: string, before = [14100, 14210, 14330]) =>
    meterOf(text, [{ c, how: how(before) }])?.values['reading'] ?? null;
  assert.equal(shows('SIEMENS\n14402.5 kWh'), 14402.5);
  assert.equal(shows('14402.5'), null, 'no unit');
  assert.equal(shows('14402 kWh 310 kWh'), null, 'two figures');
  assert.equal(shows('250 kWh'), null, 'of another size');
  assert.equal(shows('14402 kWh', [14100]), null, 'nobody knows its size yet');
  const other = { ...c, slug: 'heat' };
  const both = [c, other].map((x) => ({ c: x, how: how([14100, 14210, 14330]) }));
  assert.equal(meterOf('14402 kWh', both), null, 'two trackers');
});

const seen = (text: string, more: Partial<PictureWords> = {}): PictureWords => ({
  ...{ text, careful: true, confidence: 92, hides: [], ...more },
});
interface Photos {
  x: CaptureLab;
  shows: Eyes['note'];
  asked: number;
  /** Sends a picture that code answers. */
  logs(thread: string, caption?: string): Promise<void>;
  /** Sends pictures, and a model answers. */
  asks(thread: string, caption?: MessageBlock | string, pictures?: number): Promise<void>;
}
async function photos(t: Parameters<typeof captureLab>[0]): Promise<Photos> {
  const p = { asked: 0, shows: () => Promise.resolve(seen('')) } as unknown as Photos;
  p.x = await captureLab(t, {
    eyes: () => ({
      note: (blob) => {
        p.asked++;
        return p.shows(blob);
      },
    }),
  });
  let n = 0;
  const pixels = async function* (): AsyncGenerator<Uint8Array> {
    yield await Promise.resolve(new TextEncoder().encode(`the pixels ${n++}`));
  };
  const about = { mediaType: 'image/jpeg', origin: 'owner', labels: NONE, maxBytes: 100 } as const;
  const blocksOf = async (caption: MessageBlock | string, pictures: number): Promise<MessageBlock[]> => {
    const blocks: MessageBlock[] = [];
    if (typeof caption !== 'string') blocks.push(caption);
    else if (caption !== '') blocks.push({ type: 'text', text: caption, inputKind: 'typed' });
    for (let i = 0; i < pictures; i++) {
      const { sha256: blob } = await p.x.port('blobs').put(pixels(), about);
      blocks.push({
        ...{ type: 'attachment', blob, name: 'a.jpg', mediaType: 'image/jpeg', size: 12 },
        inputKind: 'attached',
      });
    }
    return blocks;
  };
  p.logs = async (thread, caption = '') => {
    const from = p.x.requests();
    const run = await p.x.sendBlocks(thread, await blocksOf(caption, 1));
    assert.equal(p.x.run(run).state, 'succeeded', p.x.f.lines.slice(-4).join('\n'));
    await p.x.wait(1);
    assert.equal(p.x.requests() - from, 0, 'no model was asked');
  };
  p.asks = async (thread, caption = '', pictures = 1) => {
    const from = p.x.requests();
    await p.x.tell(thread, await blocksOf(caption, pictures));
    assert.equal(p.x.requests() - from, 1);
  };
  return p;
}
const receiptOn = (day: string): string => CAFE.replace('18.01.2027', day.split('-').reverse().join('.'));

test('capture.picture: a photographed receipt is a row with its picture as evidence, one line, Undo and no request', async (t) => {
  const p = await photos(t);
  const { x } = p;
  p.shows = () => Promise.resolve(seen(receiptOn(today(x))));
  const thread = x.chat();
  await p.logs(thread);
  const [row, ...more] = x.records('money-transactions');
  assert.ok(row);
  assert.deepEqual(more, []);
  const { ref, account, ...data } = row.data;
  assert.match(textOf(ref), /^photo-/);
  assert.equal(account ?? null, null);
  assert.deepEqual(data, {
    ...{ amount: { minor: -1120, currency: 'EUR' }, date: today(x), source: 'file', text: 'Café Morgenrot' },
  });
  assert.equal(row.labels.untrusted, true, 'the words of a picture are nobody’s');
  assert.deepEqual(
    x
      .revisions(row.id)[0]
      ?.evidence.filter((e) => e.field === undefined)
      .map((e) => e.kind),
    ['picture', 'owner'],
  );
  assert.deepEqual(x.lines(), ['Paid: 11.20 EUR, Café Morgenrot, today.']);
  const { asked } = p;
  assert.equal(await x.hears(thread, 'no, 12.20'), 0, 'and it is put right like any other');
  assert.equal(p.asked, asked, 'words alone are nothing to look at');
  assert.deepEqual(x.row(row.id).data['amount'], { minor: -1220, currency: 'EUR' });

  await p.logs(x.chat(), 'log this receipt please');
  assert.equal(x.records('money-transactions').length, 2);
});

test('capture.picture: whatever is not sure, asks for more, or came with the words of another goes to the model, with no row', async (t) => {
  const p = await photos(t);
  const { x } = p;
  x.tracker('runs', RUNS);
  const good = seen(receiptOn(today(x)));
  const passes = async (what: string, ...of: [caption?: MessageBlock | string, pictures?: number]) => {
    await p.asks(x.chat(), ...of);
    assert.deepEqual([x.records('money-transactions'), x.data()], [[], []], what);
  };
  for (const [what, note] of [
    ['a number of a card', { ...good, hides: ['card_number'] }],
    ['read in haste', { ...good, careful: false }],
    ['hard to read', { ...good, confidence: 40 }],
    ['still being read', { pending: true }],
    ['words of a pattern', seen('Ran 5k')],
  ] as const) {
    p.shows = () => Promise.resolve(note);
    await passes(what);
  }
  p.shows = () => Promise.reject(new Error('the reader is gone'));
  await passes('a reader that fails');

  p.shows = () => Promise.resolve(good);
  await passes('a question', 'Is this too expensive?');
  await passes('more to do', 'log this and send it to Tom');
  const asked = p.asked;
  await passes('two pictures', '', 2);
  await passes('a pasted text', { type: 'text', text: 'log this', inputKind: 'pasted' });
  assert.equal(p.asked, asked, 'these are not even read here');
  assert.ok(READ_MS < 5_000);
});

test('capture.picture: the receipt of a payment that is written down already makes no second row', async (t) => {
  const p = await photos(t);
  const { x } = p;
  const thread = x.chat();
  const count = (): number => x.records('money-transactions').length;
  assert.equal(await x.hears(thread, 'paid Café Morgenrot 11.20 euros'), 0);
  const receipt = receiptOn(today(x));
  p.shows = () => Promise.resolve(seen(receipt));
  await p.logs(thread);
  assert.equal(count(), 1, 'they said it before');
  p.shows = () => Promise.resolve(seen(receipt.replace('Café Morgenrot', 'Wren Books')));
  await p.logs(thread);
  assert.equal(count(), 2, 'the same sum at another place is another payment');
  await p.logs(thread);
  assert.equal(count(), 2, 'the same receipt twice');
});

test('capture.picture: the line of a bank joins a receipt as it joins a payment that was said, and no line names it', () => {
  const amount = { minor: -1120, currency: 'EUR' };
  const paid = {
    data: { ...{ ref: `photo-${'a'.repeat(16)}`, date: '2027-01-18' }, amount, text: 'Café Morgenrot' },
  };
  const line = {
    data: { ...{ ref: '4711', account: 'Current', date: '2027-01-20' }, amount, text: 'CARD MORGENROT 0123' },
  };
  assert.deepEqual([isSaidAlone(paid.data), isOfBank(paid.data)], [true, false]);
  assert.deepEqual(samePayments([paid], [line]).sure, [{ said: paid, lines: [line] }]);

  const schema = shippedTemplates().find((x) => x.slug === 'money-transactions');
  assert.ok(schema);
  const c: Collection = { space: 'work', slug: 'money-transactions', schema };
  // Also one in another currency, which the row keeps beside what the receipt says.
  const abroad = { ...line.data, amount: { minor: -1210, currency: 'USD' } };
  for (const booked of [line.data, abroad])
    assert.equal(
      entryLine(c, { ...paid.data, ...bankOf([booked], paid.data) }, { today: '2027-01-18' }),
      'Paid: 11.20 EUR, Café Morgenrot, today.',
    );
});

test('capture.picture: a line that puts a photographed entry right shows the words of the picture as words from outside', async (t) => {
  const p = await photos(t);
  const { x } = p;
  p.shows = () => Promise.resolve(seen(receiptOn(today(x))));
  const thread = x.chat();
  const marks = (): unknown[] =>
    x.store.readTx((r) =>
      r
        .prepare(
          `SELECT json_extract(labels, '$.untrusted') AS n FROM cards
           WHERE kind = 'notice' AND json_extract(body, '$.code') = 'tracker_entry' ORDER BY rowid`,
        )
        .all()
        .map((c) => c['n']),
    );
  await p.logs(thread);
  for (const text of ['no, 250', 'no, 260']) assert.equal(await x.hears(thread, text), 0, text);
  assert.equal(x.lines().at(-1), 'Paid: 260.00 EUR, Café Morgenrot, today. It was 250.00 EUR.');
  assert.deepEqual(marks(), [1, 1, 1], 'the name of the shop is in each of them');
  assert.equal(await x.hears(x.chat(), 'paid the plumber 240 euros'), 0);
  assert.deepEqual(marks(), [1, 1, 1, 0], 'and what the owner says is their own');
});
