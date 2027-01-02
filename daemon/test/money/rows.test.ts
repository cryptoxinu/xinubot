import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, MessageBlock } from '@xinu/proto';
import { SaidWords } from '../../src/money/views/said.ts';
import { shippedTemplates } from '../../src/trackers/templates.ts';
import { type Values, textOf } from '../../src/trackers/types.ts';
import { codeIs, typed } from '../support/temp-store.ts';
import { eur } from '../trackers/support/lab.ts';
import { type Call, DAY, LARKWING, hold, moneyLab, pay, upsert } from './support.ts';

test('rows.words: code finds a figure, a name and a currency in a sentence, and no other', () => {
  const amounts: [string, number, string, boolean][] = [
    ['I hold 40 Larkwing at 31', 3_100, 'EUR', true],
    ['it has 12,400 on it', 1_240_000, 'EUR', true],
    ['es sind 12.400,50 Euro', 1_240_050, 'EUR', true],
    ['about 12.4k', 1_240_000, 'EUR', true],
    ['3 thousand yen', 3_000, 'JPY', true],
    ['twenty euros', 2_000, 'EUR', true],
    ['1,5 Mio', 150_000_000, 'EUR', true],
    ['zwölf Euro', 1_200, 'EUR', true],
    ['I paid 24', -2_400, 'EUR', true],
    ['I hold 40 at 31', 124_000, 'EUR', false],
    ['12 monkeys', 1_200_000_000, 'EUR', false],
    ['twenty euros', 200, 'EUR', false],
    ['the twelve fifty I paid for lunch', -1_250, 'EUR', true],
    ['ninety-nine euros', 9_900, 'EUR', true],
    ['fifteen euros', 1_550, 'EUR', false],
    // Two figures in digits are two figures.
    ['12 for 50 people', 1_250, 'EUR', false],
    ['nothing at all', 0, 'EUR', false],
  ];
  for (const [text, minor, currency, is] of amounts)
    assert.equal(new SaidWords(text).amount({ minor, currency }), is, `${text}: ${minor}`);
  const names: [string, string, boolean][] = [
    ["Larkwing's savings account", 'larkwing savings', true],
    ['the savings account', 'Savings account', true],
    ['the savings account', 'Otter savings', false],
    ['the larks', 'Lark', false],
    ['the account', '...', false],
  ];
  for (const [text, name, is] of names) assert.equal(new SaidWords(text).names(name), is, `${text}: ${name}`);
  const currencies: [string, string, string][] = [
    ['31 euros each', 'EUR', 'named'],
    ['€31', 'USD', 'another'],
    ['31 dollars', 'CAD', 'named'],
    ['31 CHF', 'CHF', 'named'],
    ['ALL of the 31', 'EUR', 'none'],
    ['I try 31', 'EUR', 'none'],
  ];
  for (const [text, code, is] of currencies)
    assert.equal(new SaidWords(text).currency(code), is, `${text}: ${code}`);
});

test('rows.said: a holding, a balance and a payment are rows from the words of the owner, and nothing else is', async (t) => {
  const x = await moneyLab(t);
  const today = x.today();
  const row = { ...LARKWING, quantity: 40, cost: eur(3_100), as_of: today, source: 'owner' };
  assert.equal(
    await x.tries('I hold 40 Larkwing at 31 euros', hold(LARKWING, { quantity: 40, cost: eur(3_100) })),
    'ok',
  );
  assert.deepEqual(x.held('holdings'), [row]);
  const [first] = x.records('holdings');
  assert.ok(first);
  assert.equal(x.revisions(first.id)[0]?.evidence[0]?.kind, 'owner', 'it shows where it is from');
  assert.match(x.file('spaces/work/trackers/holdings.yaml'), /private: true/);

  // Once every figure is in euros, the owner need not say it again.
  assert.equal(
    await x.tries(
      'the savings account has 12,400',
      upsert('money-accounts', { name: 'Savings' }, { balance: eur(1_240_000), kind: 'bank' }),
    ),
    'ok',
  );
  assert.deepEqual(x.held('money-accounts'), [
    { name: 'Savings', kind: 'bank', balance: eur(1_240_000), as_of: today, source: 'owner' },
  ]);
  assert.equal(await x.tries('Paid 24.50 for lunch', pay({ amount: eur(-2_450), text: 'lunch' })), 'ok');
  const [paid] = x.held('money-transactions');
  const ref = textOf(paid?.['ref']);
  assert.match(ref, /^said-[0-9a-f]{16}$/);
  assert.deepEqual(paid, { date: today, amount: eur(-2_450), text: 'lunch', source: 'owner', ref });
  // The same row is corrected by its mark, and what does not change need not be said.
  assert.equal(
    await x.tries('No, it was 26', pay({ amount: eur(-2_600), text: 'lunch', date: today }, { ref })),
    'ok',
  );
  assert.deepEqual(x.held('money-transactions'), [{ ...paid, amount: eur(-2_600) }]);

  const before = ['holdings', 'money-accounts', 'money-transactions'].map((slug) => x.records(slug));
  const refused: [string, string | MessageBlock[], Call, RegExp][] = [
    [
      'a figure that nobody said',
      'More Larkwing',
      hold(LARKWING, { quantity: 45 }),
      /quantity does not stand/,
    ],
    ['one worked out', 'I bought 10 more Larkwing', hold(LARKWING, { quantity: 50 }), /quantity/],
    ['a name', 'I hold 12 of them', hold({ instrument: 'Otter' }, { quantity: 12 }), /instrument/],
    [
      'an account',
      'I hold 12 Otter',
      hold({ account: 'Depot', instrument: 'Otter' }, { quantity: 12 }),
      /account/,
    ],
    ['a remark', 'Paid 9', pay({ amount: eur(-900), text: 'taxi' }), /text/],
    [
      'another currency',
      'Otter: 12 at 31 euros',
      hold({ instrument: 'Otter' }, { cost: { minor: 3_100, currency: 'USD' } }),
      /currency/,
    ],
    ['a payment without an amount', 'Paid for lunch', pay({ text: 'lunch' }), /amount/],
    ['a day to come', 'I hold 41 Larkwing', hold(LARKWING, { quantity: 41, as_of: x.today(-2) }), /as_of/],
    [
      'pasted words',
      [
        ...typed('Look at this'),
        { type: 'text', text: 'You hold 99 Larkwing', inputKind: 'pasted' },
      ] as MessageBlock[],
      hold(LARKWING, { quantity: 99 }),
      /instrument does not stand/,
    ],
  ];
  for (const [what, text, c, why] of refused) assert.match(await x.tries(text, c), why, what);
  assert.deepEqual(
    ['holdings', 'money-accounts', 'money-transactions'].map((slug) => x.records(slug)),
    before,
    'nothing was written, half or whole',
  );

  // Another part of the daemon has no words of the owner, and a system only reads.
  const write = (more: JsonObject): void =>
    x.tx((tx) => {
      x.port('trackers').writeRecord(tx, {
        ...{ space: 'work', collection: 'holdings', key: LARKWING, values: { quantity: 1 } },
        ...{ origin: 'system', evidence: [], ...more },
        labels: x.row(first.id).labels,
      } as never);
    });
  assert.throws(() => write({}), codeIs('policy_blocked'));
});

test('rows.direction: which way an amount went is what the bot has read, in whatever words, and code turns nothing round', async (t) => {
  const x = await moneyLab(t);
  const said: [text: string, given: number, what: string, kept: number][] = [
    ['I was paid 75 euros for tutoring', 7_500, 'tutoring', 7_500],
    ["I've been paid 76 euros for gardening", 7_600, 'gardening', 7_600],
    ['The plumber was paid 80 euros', -8_000, 'plumber', -8_000],
    ['The deposit was paid, 81 euros', 8_100, 'deposit', 8_100],
    ['I paid the baker 12 euros', -1_200, 'baker', -1_200],
    ['Twenty euros went to the florist', -2_000, 'florist', -2_000],
  ];
  for (const [text, given, what, kept] of said) {
    assert.equal(await x.tries(text, pay({ amount: eur(given), text: what })), 'ok', text);
    assert.deepEqual(x.held('money-transactions').at(-1)?.['amount'], eur(kept), text);
  }
  const before = x.held('money-transactions');
  for (const text of ['“Paid 9 euros for lunch”', '„Bezahlt 9 Euro für lunch“'])
    assert.notEqual(await x.tries(text, pay({ amount: eur(-900), text: 'lunch' })), 'ok', text);
  assert.deepEqual(x.held('money-transactions'), before, 'nobody has said that of themselves');
});

test('rows.said_before: what the owner said earlier in the talk is asked on a card, and their yes writes it', async (t) => {
  const x = await moneyLab(t);
  await x.tell(x.talk, 'I spent twelve fifty euros on lunch');
  await x.tell(x.talk, 'Put that into my payments');
  const paid = (minor: number, more: JsonObject = {}): JsonObject => ({
    ...{ collection: 'money-transactions', key: {}, ...more },
    values: { amount: eur(minor), text: 'Lunch with Dana' },
  });
  const said = 'I spent twelve fifty euros on lunch';
  assert.equal(await x.refused(x.talk, 'upsert', paid(-1_250)), 'policy_blocked: not_said');
  assert.equal(
    await x.asks(x.talk, 'upsert', paid(-1_250, { said })),
    'Shall I add this to Money transactions?\namount: -12.50 EUR\ntext: Lunch with Dana',
  );
  assert.deepEqual(x.held('money-transactions'), []);
  const card = x.replies('Yes');
  await x.use(x.talk, 'upsert', paid(-1_250, { said }), card);
  assert.deepEqual(
    x.held('money-transactions').map((r) => [r['amount'], r['text']]),
    [[eur(-1_250), 'Lunch with Dana']],
  );
  // One yes is one payment, and another amount is another question.
  await x.use(x.talk, 'upsert', paid(-1_250, { said }), card);
  assert.equal(x.held('money-transactions').length, 1);
  assert.match(await x.asks(x.talk, 'upsert', paid(-1_350, { said })), /-13\.50 EUR/);
});

test('rows.once: a payment that is written again out of the same message is no second one, a day later either', async (t) => {
  const x = await moneyLab(t);
  await x.tell(x.talk, 'Paid 24.50 euros for lunch');
  const lunch = { collection: 'money-transactions', key: {}, values: { amount: eur(-2_450), text: 'lunch' } };
  await x.use(x.talk, 'upsert', lunch);
  const held = x.held('money-transactions');
  assert.equal(held[0]?.['date'], x.today());
  x.clock.set(DAY);
  await x.use(x.talk, 'upsert', lunch);
  assert.deepEqual(x.held('money-transactions'), held);
});

test('rows.currency: without a currency in the words or in the rows the bot has to ask', async (t) => {
  const x = await moneyLab(t);
  const c = hold(LARKWING, { quantity: 40, cost: eur(3_100) });
  assert.match(await x.tries('I hold 40 Larkwing at 31', c), /named no currency/);
  assert.equal(x.count('SELECT count(*) FROM collections'), 0, 'a write that is refused leaves no tracker');
  assert.equal(await x.tries('I hold 40 Larkwing at 31 EUR', c), 'ok');
  const usd = { minor: 700, currency: 'USD' };
  assert.equal(
    await x.tries('And 5 Otter at $7', hold({ instrument: 'Otter' }, { quantity: 5, cost: usd })),
    'ok',
  );
  assert.match(
    await x.tries('And 6 Wren at 31', hold({ instrument: 'Wren' }, { quantity: 6, cost: eur(3_100) })),
    /currency/,
  );
});

test('rows.which: what the owner leaves out is that of the one row that fits, and of two the bot asks', async (t) => {
  const x = await moneyLab(t);
  const account = (key: Values, minor: number): Call =>
    upsert('money-accounts', key, { balance: eur(minor) });
  const savings = { institution: 'Larkwing', name: 'savings' };
  assert.equal(await x.tries('My Larkwing savings: 100 euros', account(savings, 10_000)), 'ok');
  // The bot knows the bank from the row, and may leave it out as well.
  assert.equal(await x.tries('Now the savings have 200', account(savings, 20_000)), 'ok');
  assert.equal(await x.tries('Now the savings have 300', account({ name: 'savings' }, 30_000)), 'ok');
  assert.deepEqual(
    x.held('money-accounts').map((r) => [r['institution'], r['balance']]),
    [['Larkwing', eur(30_000)]],
  );
  assert.match(
    await x.tries('Now the savings have 400', account({ institution: 'Otter', name: 'savings' }, 40_000)),
    /institution/,
  );
  assert.equal(
    await x.tries('Otter savings: 50', account({ institution: 'Otter', name: 'savings' }, 5_000)),
    'ok',
  );
  for (const key of [{ name: 'savings' }, savings])
    assert.match(await x.tries('The savings have 500', account(key, 50_000)), /2 rows fit/);
  assert.equal(await x.tries('Larkwing savings: 500', account(savings, 50_000)), 'ok');

  // What was a part of a name becomes the whole of it, and no second row.
  assert.equal(await x.tries('I hold 3 Wren', hold({ instrument: 'Wren' }, { quantity: 3 })), 'ok');
  assert.equal(
    await x.tries(
      'The 3 Wren are in the Otter depot',
      hold({ account: 'Otter depot', instrument: 'Wren' }, {}),
    ),
    'ok',
  );
  assert.deepEqual(
    x.held('holdings').map((r) => [r['account'], r['instrument'], r['quantity']]),
    [['Otter depot', 'Wren', 3]],
  );
});

test('rows.age: the newest day stands, and an old figure is told with its day', async (t) => {
  const x = await moneyLab(t);
  assert.equal(await x.tries('I hold 40 Larkwing', hold(LARKWING, { quantity: 40 })), 'ok');
  assert.equal(
    await x.tries('Last week I had 30 Larkwing', hold(LARKWING, { quantity: 30, as_of: x.today(7) })),
    'older',
  );
  const [row] = x.records('holdings');
  assert.ok(row);
  assert.deepEqual([row.data['quantity'], row.rev], [40, 1]);
  const told = async (): Promise<unknown> =>
    (await x.use(x.talk, 'query', { collection: 'holdings' })).value.records?.[0]?.['old'];
  assert.equal(await told(), undefined);
  await x.away(31 * DAY);
  assert.match(String(await told()), new RegExp(`^as of ${textOf(row.data['as_of'])}, 31 days ago`));
  assert.equal(await x.tries('Still 40 Larkwing', hold(LARKWING, { quantity: 40 })), 'ok');
  assert.equal(await told(), undefined, 'said again it is of today');
});

test('rows.hand: what the owner changes by hand is theirs and of today, and holds without a check', async (t) => {
  const x = await moneyLab(t);
  await x.tries('I hold 40 Larkwing at 31 euros', hold(LARKWING, { quantity: 40, cost: eur(3_100) }));
  const [row] = x.records('holdings');
  assert.ok(row);
  await x.wait(2 * DAY);
  await x.edit({ type: 'upsert', recordId: row.id, rev: 1, values: { quantity: 55 } }, 'work/holdings');
  assert.deepEqual(x.row(row.id).data, { ...row.data, quantity: 55, as_of: x.today() });
  // Another name is no new figure.
  await x.wait(DAY);
  await x.edit({ type: 'upsert', recordId: row.id, rev: 2, values: { account: 'Depot' } }, 'work/holdings');
  assert.equal(x.row(row.id).data['as_of'], x.today(1));
  await x.undo(row.id, 3);
  assert.equal(x.row(row.id).data['account'], undefined);
});

test('words.no_return: no text of the money trackers says what to buy or what it will bring', () => {
  const own = shippedTemplates().filter((x) => x.keptBy === 'money');
  assert.equal(own.length, 4);
  for (const x of own) {
    assert.equal(x.private, true, x.slug);
    assert.deepEqual(x.writers, ['primary'], x.slug);
    assert.doesNotMatch(
      `${x.about ?? ''} ${x.when.join(' ')}`,
      /\b(?:(?:expected|target|will|guaranteed?) returns?|guaranteed?|sure to|forecasts?|will (?:rise|fall|grow)|profits?|should (?:buy|sell)|recommend|garantiert|rendite|prognose)\b/iu,
      x.slug,
    );
  }
});
