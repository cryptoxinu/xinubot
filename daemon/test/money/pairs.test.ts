import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { watchFaults } from '../../src/engine/fault.ts';
import { samePayments } from '../../src/money/views/same.ts';
import { type Values, textOf } from '../../src/trackers/types.ts';
import { DEVICE, NO_LABELS } from '../support/temp-store.ts';
import { eur } from '../trackers/support/lab.ts';
import { type MoneyLab, moneyLab, pay, upsert } from './support.ts';

const PAYMENTS = 'money-transactions';
interface BankLine {
  ref: string;
  text: string;
  minor: number;
  date?: string;
}
/** Lines out of a file of the bank, as code copies them. */
function bank(x: MoneyLab, ...lines: BankLine[]): void {
  x.tx((tx) => {
    for (const { ref, text, minor, date = x.today() } of lines)
      x.port('trackers').sheet.write(tx, {
        ...{ space: 'work', collection: PAYMENTS, key: { account: 'Current 7', ref } },
        values: { text, date, amount: eur(minor) },
        labels: { ...NO_LABELS, untrusted: true, private: true, spaces: ['work'] },
        evidence: [{ kind: 'file', ref: `f1:${ref}`, digest: 'f1', observedAt: x.clock.now() }],
      });
  });
}
const coffee = (x: MoneyLab): Promise<string> =>
  x.tries('Paid 3.50 euros for coffee', pay({ amount: eur(-350), text: 'coffee' }));
const lunch = (x: MoneyLab): Promise<string> =>
  x.tries('Paid 24.50 euros at Wren Cafe', pay({ amount: eur(-2_450), text: 'Wren Cafe' }));
/** Each payment by its text, with what is known of it at the bank. */
const payments = (x: MoneyLab): unknown[] =>
  x
    .held(PAYMENTS)
    .map((r) => [r['text'], r['bank_ref'] ?? null, r['maybe_same_as'] ?? null, r['other_than'] ?? null])
    .sort();
const options = (x: MoneyLab): string[] => (x.openCards('question')[0]?.body['options'] ?? []) as string[];
function answers(x: MoneyLab, option: string): void {
  const [card = assert.fail('nothing is asked')] = x.openCards('question');
  x.tx((tx) => {
    const body = { ...card.body, answer: option } as never;
    tx.updateCard(card.id, { state: 'resolved', resolvedBy: DEVICE, body });
  });
}

test('pairs.meant: the same amount, a few days and a word of the place make one payment, and nothing less is sure', () => {
  const said = (more: Values = {}): { data: Values } => ({
    data: {
      ...{ ref: 'said-0123456789abcdef', date: '2024-04-05', amount: eur(-350), text: 'Wren Cafe' },
      ...more,
    },
  });
  const line = (more: Values = {}): { data: Values } => ({
    data: {
      ...{ account: 'Current 7', ref: 'A-1', date: '2024-04-06', amount: eur(-350) },
      ...{ text: 'WREN CAFE 0123', ...more },
    },
  });
  const cases: [string, Values, Values[], 'sure' | 'open' | 'none'][] = [
    ['the place is named', {}, [{}], 'sure'],
    ['booked five days later', {}, [{ date: '2024-04-10' }], 'sure'],
    ['booked a week later', {}, [{ date: '2024-04-12' }], 'none'],
    ['booked long before', {}, [{ date: '2024-04-03' }], 'none'],
    ['another amount', {}, [{ amount: eur(-351) }], 'none'],
    ['got and not paid', {}, [{ amount: eur(350) }], 'none'],
    ['another currency', {}, [{ amount: { minor: -350, currency: 'GBP' } }], 'none'],
    ['another account', { account: 'Savings' }, [{}], 'none'],
    ['the same account', { account: 'current 7' }, [{}], 'sure'],
    ['another place', {}, [{ text: 'OTTER BOOKS' }], 'open'],
    ['only a word that every payment has', { text: 'card payment' }, [{ text: 'CARD PAYMENT 12' }], 'open'],
    ['two that name the place', {}, [{}, { ref: 'A-2' }], 'open'],
    ['one of two names it', {}, [{}, { ref: 'A-2', text: 'OTTER BOOKS' }], 'sure'],
    ['the owner said that it is another', { other_than: 'A-1' }, [{}], 'none'],
  ];
  for (const [what, own, lines, is] of cases) {
    const { sure, open } = samePayments([said(own)], lines.map(line));
    assert.equal(sure.length > 0 ? 'sure' : open.length > 0 ? 'open' : 'none', is, what);
  }
  const twice = samePayments([said(), said({ ref: 'said-0123456789abcdee' })], [line()]);
  assert.deepEqual([twice.sure.length, twice.open.length], [0, 2], 'two were said, and the bank has one');
});

test('pairs.joined: one sure match is one row with both sources, and Undo makes two of it for good', async (t) => {
  const x = await moneyLab(t);
  assert.equal(await lunch(x), 'ok');
  const [said = assert.fail()] = x.records(PAYMENTS);
  bank(
    x,
    { ref: 'A-1', text: 'WREN CAFE 0123', minor: -2_450 },
    { ref: 'A-2', text: 'Rent', minor: -90_000 },
  );
  assert.deepEqual(payments(x), [
    ['Rent', null, null, null],
    ['Wren Cafe', 'A-1', null, null],
  ]);
  assert.deepEqual(x.row(said.id).data, {
    ...said.data,
    ...{ account: 'Current 7', bank_ref: 'A-1', bank_text: 'WREN CAFE 0123', bank_date: x.today() },
  });
  const from = x.revisions(said.id).flatMap((r) => r.evidence.map((e) => e.kind));
  assert.ok(from.includes('owner') && from.includes('file'), 'both places stay');
  assert.deepEqual(x.openCards('question'), []);

  await x.tapNotice('tracker_filled');
  const apart = [
    ['Rent', null, null, null],
    ['WREN CAFE 0123', null, null, null],
    ['Wren Cafe', null, null, 'A-1'],
  ];
  assert.deepEqual(payments(x), apart);
  bank(x, { ref: 'A-3', text: 'Books', minor: -1_200 });
  await x.crash();
  assert.deepEqual(payments(x).slice(1), apart, 'it is not joined again');
});

test('pairs.after: what the owner says after the file came is no second row either', async (t) => {
  const x = await moneyLab(t);
  assert.equal(await x.tries('Paid 1 euro for gum', pay({ amount: eur(-100), text: 'gum' })), 'ok');
  bank(x, { ref: 'A-1', text: 'WREN CAFE 0123', minor: -2_450, date: x.today(1) });
  assert.equal(await lunch(x), 'ok');
  assert.deepEqual(payments(x), [
    ['Wren Cafe', 'A-1', null, null],
    ['gum', null, null, null],
  ]);
});

test('pairs.asked: a doubtful one is asked with its lines, has a mark until then, and is joined by the answer alone', async (t) => {
  const x = await moneyLab(t);
  assert.equal(await coffee(x), 'ok');
  bank(x, { ref: 'A-1', text: 'Wren Cafe', minor: -350 }, { ref: 'A-2', text: 'Otter Books', minor: -350 });
  const open = [
    ['Otter Books', null, null, null],
    ['Wren Cafe', null, null, null],
    ['coffee', null, 'A-1\nA-2', null],
  ];
  assert.deepEqual(payments(x), open);
  const today = x.today();
  assert.deepEqual(options(x), [`Wren Cafe, ${today}`, `Otter Books, ${today}`, 'None of them']);
  const [card = assert.fail()] = x.openCards('question');
  assert.match(
    textOf(card.body['prompt']),
    /^You told me of coffee, -3\.50 EUR, on .*Which line of your bank/,
  );
  // Whoever adds up sees which row may count for the second time.
  const [seen] = await x.does(x.talk, 'What did I pay?', ['tracker', { op: 'query', collection: PAYMENTS }]);
  const marked = (seen?.value.records ?? []).filter((r) => r['twice'] !== undefined);
  assert.deepEqual(
    marked.map((r) => r.data['text']),
    ['coffee'],
  );
  assert.match(textOf(marked[0]?.['twice']), /leave this row out of a sum/);

  // Nobody is asked twice, whatever else comes in, nor after a crash.
  bank(x, { ref: 'A-3', text: 'Rent', minor: -90_000 });
  await x.crash();
  assert.deepEqual(
    x.openCards('question').map((c) => c.id),
    [card.id],
  );
  answers(x, `Otter Books, ${today}`);
  assert.deepEqual(payments(x), [
    ['Rent', null, null, null],
    ['Wren Cafe', null, null, null],
    ['coffee', 'A-2', null, null],
  ]);
  assert.deepEqual(x.openCards('question'), []);
});

test('pairs.none: when it is none of them both rows stay and count, and nobody asks again', async (t) => {
  const x = await moneyLab(t);
  await coffee(x);
  bank(x, { ref: 'A-1', text: 'Otter Books', minor: -350 });
  answers(x, 'None of them');
  const apart = [
    ['Otter Books', null, null, null],
    ['coffee', null, null, 'A-1'],
  ];
  assert.deepEqual(payments(x), apart);
  bank(x, { ref: 'A-1', text: 'Otter Books', minor: -350 }, { ref: 'A-2', text: 'Rent', minor: -90_000 });
  assert.deepEqual(x.openCards('question'), []);
  // One more line of that amount is a new question, about that line alone.
  bank(x, { ref: 'A-3', text: 'Wren Cafe', minor: -350 });
  assert.deepEqual(options(x), [`Wren Cafe, ${x.today()}`, 'None of them']);
});

test('pairs.crash: cut off between the file and the match, the next start finishes it', async (t) => {
  const x = await moneyLab(t);
  await lunch(x);
  let rows = 0;
  // The first row is that of the file. The next one would be the joined one.
  watchFaults((p) => {
    if (p === 'tracker_after_row' && ++rows > 1) throw new Error('cut');
  });
  try {
    bank(x, { ref: 'A-1', text: 'WREN CAFE 0123', minor: -2_450 });
  } finally {
    watchFaults(null);
  }
  assert.equal(rows, 2, 'it was cut off');
  assert.deepEqual(payments(x), [
    ['WREN CAFE 0123', null, null, null],
    ['Wren Cafe', null, null, null],
  ]);
  await x.crash();
  assert.deepEqual(payments(x), [['Wren Cafe', 'A-1', null, null]]);
});

test('pairs.code: what code finds out is written by no bot, and lots come only out of a file', async (t) => {
  const x = await moneyLab(t);
  await lunch(x);
  const ref = textOf(x.held(PAYMENTS)[0]?.['ref']);
  const before = payments(x);
  for (const values of [{ bank_ref: 'A-1' }, { maybe_same_as: 'A-1' }, { other_than: 'A-1' }] as JsonObject[])
    assert.match(await x.tries('That was A-1', pay(values, { ref })), /is written by code/);
  assert.match(
    await x.tries(
      'Savings: day first',
      upsert('money-accounts', { name: 'Savings' }, { dates: 'day_first' }),
    ),
    /dates is written by code/,
  );
  assert.match(
    await x.tries(
      'I hold 10 Otter',
      upsert('holding-lots', { instrument: 'Otter', lot: 'one' }, { quantity: 10 }),
    ),
    /lots come with a file/,
  );
  assert.deepEqual(payments(x), before);
});

/** The owner deletes the last message of theirs. */
async function deletes(x: MoneyLab): Promise<void> {
  const message = x.store.readTx((r) =>
    String(r.prepare("SELECT id FROM messages WHERE role = 'owner' ORDER BY id DESC").get()?.['id']),
  );
  const p = x.port('purger');
  const g = await p.gather([message]);
  await p.written(x.tx((tx) => p.begin(tx, g, false)));
  await p.idle();
}
test('pairs.purge: what the owner said goes with the question or the notice about it, and the line of the bank stays', async (t) => {
  const x = await moneyLab(t);
  await coffee(x);
  bank(x, { ref: 'A-1', text: 'Otter Books', minor: -350 });
  assert.equal(x.openCards('question').length, 1);
  await deletes(x);
  assert.equal(x.count("SELECT count(*) FROM cards WHERE body LIKE '%coffee%'"), 0);
  const books = ['Otter Books', null, null, null];
  assert.deepEqual(payments(x), [books]);
  assert.equal(x.count("SELECT count(*) FROM meta WHERE key = 'money_asked' AND value <> '{}'"), 0);

  // Two that were one row: the bank's own line is a payment still, with its amount and its day.
  await lunch(x);
  bank(x, { ref: 'A-2', text: 'WREN CAFE 0123', minor: -2_450 });
  assert.deepEqual(payments(x), [books, ['Wren Cafe', 'A-2', null, null]]);
  await deletes(x);
  assert.equal(x.count("SELECT count(*) FROM cards WHERE body LIKE '%Wren Cafe%'"), 0);
  assert.deepEqual(payments(x), [books, ['WREN CAFE 0123', null, null, null]]);
  const back = x.held(PAYMENTS).find((r) => r['ref'] === 'A-2');
  assert.deepEqual([back?.['amount'], back?.['source']], [eur(-2_450), 'file']);
});
