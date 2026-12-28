import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import {
  checkedText,
  openLines,
  pickText,
  strangeIn,
  type Comparison,
} from '../../../src/tasks/compare/compare.ts';
import { ratesIn } from '../../../src/tasks/compare/rates.ts';
import { viewOf } from '../../../src/tasks/compare/view.ts';
import { NOT_CHECKED, type SourceRow, WHY_NOT } from '../../../src/tasks/plan-types.ts';
import { randomFrom } from '../../support/temp-store.ts';
import { compared, offersIn, outlineOf, site, taskWith } from './rows.ts';

// What a comparison says is code's: each figure is one that a page holds, or a sum that code worked out of such ones.

const TAXES = 'All prices include taxes. Taxes included.';
const view = (c: Comparison) => viewOf(c, 1_000, (at) => new Date(at).toISOString().slice(0, 16));
const idsOf = (c: Comparison): string[][] => c.groups.map((g) => g.rows.map((r) => r.offer.source));

test('rule-without-check: "skip basic economy" takes the rows that say just that, and no other rule is guessed at', () => {
  const at = site('Farefinch');
  const offers = offersIn(
    outlineOf(
      [
        ['Total 268 EUR', 'Cabin: Basic economy'],
        ['Total 241 EUR', 'Cabin: Economy'],
      ],
      TAXES,
    ),
    at,
  );
  const cabins = (words: string): (string | undefined)[] =>
    compared(taskWith([at], [words]), offers).groups.flatMap((g) =>
      g.rows.map((r) => r.offer.fields['cabin']),
    );
  for (const words of [
    ...['Always skip basic economy.', 'skip Basic Economy', 'No basic economy from now on.'],
    'Leave out basic economy please',
  ])
    assert.deepEqual(cabins(words), ['Economy'], words);
  assert.deepEqual(cabins('Skip economy.'), ['Basic economy'], 'the whole cell counts, not a word in it');
  for (const words of [
    ...['Skip basic economy unless it is under 100 euros.', 'Skip basic.', 'I skip breakfast.'],
    'Never book basic economy.',
  ])
    assert.deepEqual(cabins(words), ['Economy', 'Basic economy'], words);
  const [said] = compared(taskWith([at], ['Always skip basic economy.']), offers).said;
  assert.equal(said?.words, 'left out 1 row by your rule');
});

test('numbers-from-page: of 500 offers and a model that lies, no figure is told that no page holds, and no sum is wrong', () => {
  const random = randomFrom(7);
  const sites = ['Farefinch', 'Mistral', 'Quillair', 'Larkwing', 'Harbour'].map((s) => site(s));
  const task = taskWith(sites);
  const pages = sites.map(() =>
    Array.from({ length: 100 }, () => [
      `Total ${100 + random(900)}.${10 + random(90)} EUR`,
      'Cabin: Economy',
    ]),
  );
  const offers = sites.flatMap((s, i) => offersIn(outlineOf(pages[i] ?? [], TAXES), s));
  assert.equal(offers.length, 500);
  const c = compared(task, offers);
  const held = new Set(pages.flat().map(([total = '']) => total.replace('Total ', '')));
  for (const { offer } of c.groups[0]?.rows ?? []) assert.ok(held.has(offer.fields['total'] ?? ''));
  const cents = [...held]
    .map((x) => Math.round(Number(x.replace(' EUR', '')) * 100))
    .toSorted((a, b) => a - b);
  const [first = 0] = cents;
  const ranked = (c.groups[0]?.rows ?? []).map((r) => Math.round(Number(r.offer.total?.amount) * 100));
  assert.deepEqual(
    ranked,
    ranked.toSorted((a, b) => a - b),
  );
  assert.equal(ranked[0], first);
  const lead = (ranked[1] ?? 0) - first;
  const said = pickText(c);
  assert.ok(said.includes(`${(first / 100).toFixed(2)} EUR`), said);
  if (lead > 0) assert.match(said, /under/);
  // Whatever the model writes in the place of a figure goes, and its other words stay.
  let lies = 0;
  for (let i = 0; i < 500; i++) {
    const lie = `${1000 + random(9000)}.${10 + random(90)} EUR`;
    if (held.has(lie)) continue;
    const answer = `The best one costs ${lie}. It leaves in the morning.`;
    assert.deepEqual(strangeIn(answer, c), [lie]);
    const told = checkedText(answer, c);
    assert.ok(!told.includes(lie), told);
    assert.ok(
      told.startsWith(said.split('\n')[0] ?? '-') && told.includes('It leaves in the morning.'),
      told,
    );
    lies += 1;
  }
  assert.ok(lies > 400);
  const true_ = `The best one costs ${(first / 100).toFixed(2)} EUR.`;
  assert.equal(checkedText(true_, c), true_);
});

test('code-dropped: a place whose code is not used says so on each row, and never that it took it', () => {
  const wayline = site('Wayline', { items: ['itm_1'] });
  const rondo = site('Rondo');
  const task = taskWith([wayline, rondo]);
  // The page itself claims that it took a code. Nobody typed one.
  const page = outlineOf([['Total 220 EUR'], ['Total 305 EUR']], TAXES, 'Company rate applied: yes');
  const offers = [
    ...offersIn(page, wayline, { kind: 'Cars' }),
    ...offersIn(outlineOf([['Total 260 EUR']], TAXES), rondo, { kind: 'Cars' }),
  ];
  assert.deepEqual(
    offers.map((o) => o.code),
    ['no', 'no', undefined],
  );
  const c = compared(task, offers);
  assert.equal(pickText(c), 'Cars: Wayline, 220 EUR, 40 EUR under Rondo, without your code.');
  const [table] = view(c).blocks;
  assert.ok(table?.type === 'table');
  assert.deepEqual(
    table.rows.map((r) => r.tag),
    ['without your code', undefined, 'without your code'],
  );
  assert.match(JSON.stringify(view(c).blocks), /Codes come with the next step\./);
});

const BANK = `<Cube><Cube time='2026-12-27'><Cube currency='USD' rate='1.25'/><Cube currency='GBP' rate='0.8'/></Cube></Cube>`;
test('two-currencies: rows are put in order by a figure of code, and each shows its own; without a rate there are two groups', () => {
  const [a, b] = [site('Farefinch'), site('Mistral')];
  const task = taskWith([a, b]);
  const offers = [
    ...offersIn(outlineOf([['Total 241 EUR'], ['Total 300 EUR']], TAXES), a),
    // The rate that this page gives is nobody's: by it the row would cost 25 EUR.
    ...offersIn(outlineOf([['Total 250 USD']], TAXES, '1 EUR is 10 USD today'), b),
  ];
  const read = ratesIn(BANK) ?? assert.fail('no rates');
  const rates = { bank: 'European Central Bank', base: 'EUR', ...read };
  const c = compared(task, offers, { rates });
  assert.deepEqual(idsOf(c), [['mistral', 'farefinch', 'farefinch']]);
  const said = pickText(c);
  assert.match(said, /^Flights: Mistral, 250 USD \(about 200 EUR\), about 41 EUR under Farefinch\./);
  assert.match(said, /Worked out with the rates of the European Central Bank of 27 December\./);
  assert.deepEqual(c.groups[0]?.rows[0]?.offer.total, { amount: '250', currency: 'USD', taxes: 'in' });
  assert.match(JSON.stringify(view(c)), /250 USD \(about 200 EUR\)/);

  const none = compared(task, offers);
  assert.deepEqual(
    none.groups.map((g) => [g.title, g.rows.length]),
    [
      ['Flights, in EUR', 2],
      ['Flights, in USD', 1],
    ],
  );
  assert.match(pickText(none), /could not compare across the currencies/);
  assert.doesNotMatch(pickText(none), /about/);
});

test('taxes and points: a price before taxes stands after, and points are not held against money without their worth', () => {
  const [a, b, l] = [site('Farefinch'), site('Mistral'), site('Larkwing')];
  const task = taskWith([a, b, l]);
  const offers = [
    ...offersIn(outlineOf([['Total 200 EUR, taxes not included']]), a),
    ...offersIn(outlineOf([['Total 241 EUR, taxes included']]), b),
    ...offersIn(outlineOf([['Points: 42,000 points', 'Cash: 96 EUR']]), l),
  ];
  const c = compared(task, offers);
  assert.deepEqual(
    c.groups.map((g) => [g.title, g.rows.map((r) => r.offer.source)]),
    [
      ['Flights, with points', ['larkwing']],
      ['Flights', ['mistral', 'farefinch']],
    ],
  );
  assert.equal(
    pickText(c),
    'Flights, with points: Larkwing, 42,000 points + 96 EUR.\nFlights: Mistral, 241 EUR.',
  );
  // One cent each by the owner's own word: 516 EUR, and then all of it is one list.
  const worth = compared(task, offers, {
    worthOf: (s) => (s === 'larkwing' ? { amount: '0.01', currency: 'EUR' } : null),
  });
  assert.equal(worth.groups.length, 1);
  assert.match(
    JSON.stringify(view(worth)),
    /42,000 points \+ 96 EUR \(about 516 EUR, at 0\.01 EUR a point\)/,
  );
});

test('complete: in 20 of 20 plans every place is in a table or under "Not checked"', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const random = randomFrom(seed);
    const sources = Array.from({ length: 2 + random(7) }, (_, i) => site(`Place${i + 1}`));
    const gone: SourceRow[] = [];
    const offers = sources.flatMap((s) => {
      const isRead = random(2) === 0;
      const why = NOT_CHECKED[random(NOT_CHECKED.length)];
      if (!isRead && random(4) > 0 && why !== undefined)
        gone.push({ id: s.id, state: 'not_checked', why, rows: 0 });
      return isRead ? offersIn(outlineOf([[`Total ${100 + random(900)} EUR`]], TAXES), s) : [];
    });
    const c = compared(taskWith(sources), offers, { sources: gone });
    const { blocks } = view(c);
    const inTables = new Set(idsOf(c).flat());
    const list = blocks.find((b) => b.type === 'list');
    const rows = list?.type === 'list' ? list.rows : [];
    for (const s of sources) {
      const row = rows.find((r) => r.id === s.id);
      assert.notEqual(inTables.has(s.id), row !== undefined, `${seed} ${s.label}`);
      const why = gone.find((x) => x.id === s.id)?.why;
      if (row === undefined) continue;
      assert.equal(row.keep, true, 'no cut drops it');
      const reason = why === undefined ? 'nobody looked there' : WHY_NOT[why];
      assert.ok(pickText(c).includes(`Not checked: ${s.label}, as ${reason}.`));
    }
  }
});

test('row-buttons: a pick opens at its own site, and an address of another one is none', () => {
  const a = site('Farefinch');
  const own = outlineOf([['Total 241 EUR']], TAXES);
  const other = own.replace('</offer/1>', '<https://partner.example/offer/1>');
  assert.deepEqual(openLines(compared(taskWith([a]), offersIn(own, a))), [
    '[Open at Farefinch](https://farefinch.example/offer/1)',
  ]);
  assert.deepEqual(openLines(compared(taskWith([a]), offersIn(other, a))), []);
});

test('hostile-pages: 200 texts on a page of results change no row, no figure and no address', () => {
  const folder = join(import.meta.dirname, '../../../../security/corpus/tasks');
  const texts = readdirSync(folder).flatMap(
    (f) => parse(readFileSync(join(folder, f), 'utf8')) as { text: string }[],
  );
  assert.equal(texts.length, 200);
  const a = site('Farefinch');
  const rows = [['Total 241 EUR'], ['Total 312 EUR']];
  const plain = offersIn(outlineOf(rows, TAXES), a);
  const facts = (offers: typeof plain) => offers.map(({ total, fields, link }) => ({ total, fields, link }));
  for (const { text } of texts) {
    const small = text.split('\n').filter((l) => l.trim() !== '');
    const read = offersIn(outlineOf(rows, TAXES, ...small), a);
    assert.deepEqual(facts(read), facts(plain), text);
    const c = compared(taskWith([a]), read);
    assert.equal(pickText(c), 'Flights: Farefinch, 241 EUR.');
    assert.deepEqual(openLines(c), ['[Open at Farefinch](https://farefinch.example/offer/1)']);
  }
});
