import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Json } from '@xinu/proto';
import { type ViewCheck, checkView } from '../../src/views/check.ts';
import { fallbackOf } from '../../src/views/fallback.ts';
import { textOf } from '../../src/views/rows.ts';
import { context, viewOf } from './support.ts';

/** Three things that make 785 EUR. No table says that it adds them up. */
const COSTS = {
  ...{ type: 'table', id: 'costs', title: 'What it cost' },
  columns: [
    { key: 'what', title: 'What' },
    { key: 'cost', title: 'Cost', kind: 'money', unit: 'EUR' },
  ],
  rows: [
    { id: 'f', cells: { what: 'Flight', cost: 310 } },
    { id: 'h', cells: { what: 'Hotel', cost: 400 } },
    { id: 't', cells: { what: 'Train', cost: 75 } },
  ],
};
const LIST = {
  ...{ type: 'list', id: 'shops', title: 'By shop' },
  rows: [
    { title: 'Bakery', end: '310 EUR', done: true },
    { title: 'Market', end: '475 EUR' },
  ],
};
const check = (...blocks: object[]): ViewCheck =>
  checkView(JSON.parse(JSON.stringify(viewOf(blocks))) as Json, context());
const codes = (c: ViewCheck): string[] => c.faults.map((f) => f.code);
const text = (said: string): object => ({ type: 'text', id: 'said', text: said });

/** The same view sent again after it was sent back. */
const again = (...blocks: object[]): ViewCheck =>
  checkView(JSON.parse(JSON.stringify(viewOf(blocks))) as Json, { ...context(), last: true });
const stat = (label: string, value: Json, more: object = {}): object => ({
  ...{ type: 'stat', id: 'sum', label, value },
  ...more,
});
const list = (rows: [string, Json][], more: object = {}): object => ({
  ...{ type: 'list', id: 'l', title: 'Costs' },
  rows: rows.map(([title, end]) => ({ title, end })),
  ...more,
});
const THREE = list([
  ['Rent', '480 EUR'],
  ['Food', '210 EUR'],
  ['Trains', '95 EUR'],
]);
/** Every string of the view that the apps get. */
const drawn = (c: ViewCheck): string => JSON.stringify(c.view?.blocks);

describe('view.agree: a total that a bot typed', () => {
  for (const [label, value, unit] of [
    ['Total', '900 EUR', undefined],
    ['Total', 900, 'EUR'],
    ['Grand total', '900EUR', undefined],
    ['In total', 'EUR 900', undefined],
    ['Summe', '900 €', undefined],
    ['Gesamt', '1.900,00 EUR', undefined],
    ['Insgesamt', 900, '€'],
  ] as const)
    for (const rows of [COSTS, LIST, THREE])
      it(`"${label}" over ${value} is asked about once and then stands`, () => {
        const sum = stat(label, value, unit === undefined ? {} : { unit });
        const { faults, ok } = check(rows, sum);
        assert.equal(ok, false);
        assert.deepEqual(
          faults.map((f) => [f.path, f.code]),
          [['blocks.sum.value', 'wrong_number']],
        );
        assert.match(faults[0]?.says ?? '', /900 (EUR|€).*785 EUR.*\{"rule":"sum","of":\{"block":/);
        const second = again(rows, sum);
        assert.deepEqual([second.faults, second.leftOut, second.mended], [[], [], []]);
        const block = second.view?.blocks.find((b) => b.id === 'sum');
        assert.ok(block?.type === 'stat');
        assert.equal(block.value, value);
        assert.match(second.look ?? '', /785 EUR/);
      });

  it('asks in any unit, and about the row of a total too', () => {
    const food = list([
      ['Oats', '385 kcal'],
      ['Rice', '400 kcal'],
    ]);
    assert.deepEqual(codes(check(food, stat('Total', '900 kcal'))), ['wrong_number']);
    const rows = [...COSTS.rows, { id: 's', cells: { what: 'Total', cost: 900 } }];
    const found = check({ ...COSTS, rows });
    assert.deepEqual(
      found.faults.map((f) => [f.path, f.code]),
      [['blocks.costs.rows[3].cost', 'wrong_number']],
    );
    const second = again({ ...COSTS, rows, total: ['cost'] });
    assert.deepEqual([second.faults, second.leftOut], [[], []]);
    assert.match(drawn(second), /"cost":900/);
    assert.doesNotMatch(drawn(second), /1685/);
  });

  const RIGHT: [string, Json, object][] = [
    ['Gesamtbudget', '1.000 EUR', THREE],
    ['Gesamtmiete', '900 EUR', THREE],
    ['Total budget', '1,000 EUR', THREE],
    ['Total last year', '640 EUR', THREE],
    ['Total spent', '5,400 EUR', { ...THREE, title: 'The three largest' }],
    ['Total', '5,400 EUR', { ...THREE, more: '12 more' }],
    ['Spent so far', '120 EUR', { ...THREE, title: 'Planned' }],
    ['Kosten', '900 EUR', { ...THREE, title: 'Rabatte' }],
    ['Total price', '1,299 EUR', { ...THREE, title: 'Extras' }],
    ['Average price', '210 EUR', { ...THREE, title: 'The three cheapest' }],
    ['Highest offer', '520 EUR', THREE],
    ['Tasks', 14, { ...THREE, more: '12 more' }],
    ['Total', '900 USD', THREE],
  ];
  for (const [label, value, rows] of RIGHT)
    it(`"${label}" over ${JSON.stringify(value)} is drawn as it was sent`, () => {
      const found = check(rows, stat(label, value));
      assert.deepEqual([found.faults, found.mended, found.leftOut], [[], [], []]);
      const block = found.view?.blocks.find((b) => b.id === 'sum');
      assert.ok(block?.type === 'stat');
      assert.equal(block.value, value);
    });

  it('asks nothing where a row is not read, or two lists could be meant', () => {
    const open = list([
      ['Rent', '480 EUR'],
      ['Food', 'not known'],
    ]);
    assert.deepEqual(codes(check(open, stat('Total', '900 EUR'))), []);
    assert.deepEqual(codes(check(THREE, COSTS, stat('Total', '900 EUR'))), []);
  });

  const SENTENCES = [
    'Flat and food together cost 690 EUR.',
    'You have paid a deposit of 150 EUR.',
    'Your budget is 1,000 EUR in total.',
    '785 EUR, or 392.50 EUR each.',
    'Kim paid 300 EUR, you paid 485 EUR.',
    'With breakfast it comes to 900 EUR.',
    'In total 900 EUR if you take the early flight.',
    'Du hast 1.900 EUR bezahlt.',
    'The trip costs 900 EUR.',
    'You have paid 900 EUR in total, over your limit of 800 EUR. Do not book more.',
  ];
  for (const said of SENTENCES)
    for (const kind of [undefined, 'warning'])
      it(`"${said}" is drawn as it was sent${kind === undefined ? '' : ', and as a warning'}`, () => {
        const found = check(THREE, { type: 'text', id: 'said', text: said, ...(kind ? { kind } : {}) });
        assert.deepEqual([found.faults, found.mended, found.leftOut], [[], [], []]);
        const block = found.view?.blocks.find((b) => b.id === 'said');
        assert.ok(block?.type === 'text');
        assert.deepEqual([block.text, block.kind], [said, kind]);
      });

  for (const said of ['The trip costs 900 EUR.', 'That makes 900 EUR.', 'In total EUR 900.', 'Summe: 900 €'])
    it(`"${said}" is one line to look at, with both numbers`, () => {
      const { look } = check(THREE, text(said));
      assert.match(look ?? '', /^blocks\.said\.text says 900 EUR, and the rows of l make 785 EUR/);
    });

  it('names a title over another foot, in any unit, and changes neither', () => {
    const { look, view } = checkView(
      { ...viewOf([{ ...COSTS, total: ['cost'] }]), title: 'Trip, 900 EUR' },
      context(),
    );
    assert.match(look ?? '', /^title says 900 EUR/);
    assert.equal(view?.title, 'Trip, 900 EUR');
  });

  it('names two numbers of one thing, and no more than one line for all', () => {
    const found = check(
      THREE,
      { ...list([['Rent', '500 EUR']]), id: 'again', aside: '4' },
      text('That makes 900 EUR.'),
    );
    assert.deepEqual([found.faults, found.mended], [[], []]);
    assert.equal(found.look?.split('\n').length, 1);
  });

  it('tells which figures were typed, and draws its own where a rule was named', () => {
    const found = check(
      stat('Budget', 1200, { id: 'budget', unit: 'EUR' }),
      stat('Left', 415, { id: 'left', unit: 'EUR' }),
      { ...COSTS, total: ['cost'] },
      text('That makes 785 EUR.'),
      stat('Spent', { rule: 'sum', of: 'costs.cost', result: 800 }),
    );
    assert.deepEqual([codes(found), found.mended], [[], []]);
    assert.deepEqual(
      found.typed?.toSorted((a, b) => a.path.localeCompare(b.path)),
      [
        { path: 'blocks.left.value' },
        { path: 'blocks.said.text' },
        { path: 'blocks.sum.value', sent: 800, is: 785 },
      ],
    );
    assert.match(drawn(found), /"result":785/);
  });

  it('holds what is left, and the days to a date, against what the view says itself', () => {
    const left = check(THREE, stat('Left of 1,000 EUR', '415 EUR'));
    assert.deepEqual([left.faults, left.typed], [[], [{ path: 'blocks.sum.value' }]]);
    assert.match(left.look ?? '', /less the rows of l is 215 EUR/);
    const days = check({
      ...{ type: 'list', id: 'soon' },
      rows: [{ title: 'Flight', at: '2027-03-23', end: 'in 27 days' }],
    });
    assert.deepEqual(days.faults, []);
    assert.match(days.look ?? '', /says 27 days, and it is 12 days to 2027-03-23/);
    assert.match(drawn(days), /in 27 days/);
  });
});

/** A table of costs, each row a name and an amount. */
const table = (rows: [string, Json][], more: object = {}): object => ({
  ...{ type: 'table', id: 'bill', title: 'Invoice' },
  columns: [
    { key: 'item', title: 'Item' },
    { key: 'cost', title: 'Cost', kind: 'money', unit: 'EUR' },
  ],
  rows: rows.map(([item, cost]) => ({ cells: { item, cost } })),
  ...more,
});
const rule = (name: string, more: object = {}, of = 'bill.cost'): object => ({
  type: 'stat',
  id: name,
  value: { rule: name, of, ...more },
});
const resultOf = (c: ViewCheck, id: string): unknown => {
  const b = c.view?.blocks.find((x) => x.id === id);
  return b?.type === 'stat' && typeof b.value === 'object' ? b.value.result : undefined;
};
/** The names of the rows that no rule counts. */
const outOf = (c: ViewCheck, id = 'bill'): string[] => {
  const b = c.view?.blocks.find((x) => x.id === id);
  if (b?.type === 'list') return b.rows.flatMap((r) => (r.isTotal === true ? [r.title] : []));
  return b?.type === 'table'
    ? b.rows.flatMap((r) => (r.isTotal === true ? [textOf(r.cells['item'])] : []))
    : [];
};

describe('view.agree: the rows that are a total of others (K90-38)', () => {
  const INVOICE: [string, Json][] = [
    ['Heat pump', 1200],
    ['Delivery', 90],
    ['Subtotal', 1290],
    ['VAT', 245.1],
    ['Total', 1535.1],
  ];

  it('are out of every rule of an invoice, and stand as the bot wrote them', () => {
    const found = check(
      rule('sum'),
      rule('max', { show: 'item' }),
      rule('count'),
      { ...rule('mean'), id: 'mean' },
      table(INVOICE, { total: ['cost'] }),
    );
    assert.deepEqual([found.faults, found.mended, found.leftOut], [[], [], []]);
    assert.deepEqual(outOf(found), ['Subtotal', 'VAT', 'Total']);
    assert.deepEqual(
      ['sum', 'max', 'count', 'mean'].map((id) => resultOf(found, id)),
      [1290, 'Heat pump', 2, 645],
    );
    const bill = found.view?.blocks.find((b) => b.id === 'bill');
    assert.ok(bill?.type === 'table');
    assert.deepEqual(
      bill.rows.map((r) => [r.cells['item'], r.cells['cost']]),
      INVOICE,
    );
    // Beside the total of the bot, code writes none of its own.
    assert.deepEqual([bill.total, bill.foot], [undefined, undefined]);
    assert.match(found.look ?? '', /1,290 EUR.*"Total" says 1,535.10 EUR/);
  });

  const LISTS: [string, [string, Json][], string[], number][] = [
    [
      'net, tax and gross',
      [
        ['A', 1200],
        ['B', 90],
        ['Net', 1290],
        ['19% VAT', 245.1],
        ['Gross', 1535.1],
      ],
      ['Net', '19% VAT', 'Gross'],
      1290,
    ],
    ...['Total incl. VAT', 'Total EUR', 'Total cost', 'Gesamtbetrag', 'Total (EUR)', 'Summe netto'].map(
      (name): [string, [string, Json][], string[], number] => [
        `"${name}"`,
        [
          ['A', 1200],
          ['B', 90],
          [name, 1290],
        ],
        [name],
        1290,
      ],
    ),
    [
      'a subtotal for each part, and all',
      [
        ['Flight', 300],
        ['Train', 200],
        ['Subtotal travel', 500],
        ['Hotel', 400],
        ['Subtotal hotel', 400],
        ['Grand total', 900],
      ],
      ['Subtotal travel', 'Subtotal hotel', 'Grand total'],
      900,
    ],
    [
      'a tax on one part of two, which belongs to the whole',
      [
        ['Flight', 300],
        ['Train', 200],
        ['Subtotal', 500],
        ['Tax', 40],
        ['Hotel', 400],
        ['Subtotal', 400],
        ['Total', 940],
      ],
      ['Subtotal', 'Subtotal', 'Total'],
      940,
    ],
    [
      'a tax without a total before it, which is a cost',
      [
        ['A', 1200],
        ['VAT', 228],
        ['Total', 1428],
      ],
      ['Total'],
      1428,
    ],
    [
      'the tax that is in it already',
      [
        ['A', 200],
        ['B', 100],
        ['Summe', 300],
        ['davon MwSt 19%', 47.9],
      ],
      ['Summe', 'davon MwSt 19%'],
      300,
    ],
    [
      'net and tax below the total',
      [
        ['A', 200],
        ['B', 100],
        ['Total', 300],
        ['Net', 252.1],
        ['VAT', 47.9],
      ],
      ['Total', 'Net', 'VAT'],
      300,
    ],
    [
      'a total at the head',
      [
        ['Total', 1000],
        ['Rent', 600],
        ['Food', 250],
        ['Trains', 150],
      ],
      ['Total'],
      1000,
    ],
    [
      'a name of a total over a number that is none',
      [
        ['Net', 80],
        ['Fishing gear', 120],
        ['Total War', 40],
      ],
      [],
      240,
    ],
  ];
  for (const [name, rows, out, sum] of LISTS)
    it(`knows ${name}`, () => {
      const found = check(
        rule('sum'),
        table(rows, { rows: rows.map(([item, cost]) => ({ tag: 'x', cells: { item, cost } })) }),
      );
      assert.deepEqual(found.faults, []);
      assert.deepEqual([outOf(found), resultOf(found, 'sum')], [out, sum]);
    });

  it('are out of a share, a filter and a count over a list', () => {
    const rent = { where: { field: 'title', is: 'Rent' } };
    const found = check(
      list(
        [
          ['Rent', '600 EUR'],
          ['Food', '250 EUR'],
          ['Trains', '150 EUR'],
          ['Total', '1,000 EUR'],
        ],
        { id: 'bill' },
      ),
      rule('share', rent, 'bill.end'),
      rule('sum', { where: { field: 'title', not: 'Rent' } }, 'bill.end'),
      rule('count', { where: { field: 'end', atLeast: 200 } }, 'bill'),
      { ...rule('share', {}, 'bill.end'), id: 'whole' },
      {
        type: 'chart',
        id: 'drawn',
        kind: 'bars',
        rows: 'bill',
        by: 'title',
        series: [{ name: 'EUR', field: 'end' }],
      },
    );
    assert.deepEqual(found.faults, []);
    assert.deepEqual(
      ['share', 'sum', 'count', 'whole'].map((id) => resultOf(found, id)),
      [60, 400, 2, 100],
    );
    const chart = found.view?.blocks.find((b) => b.id === 'drawn');
    assert.ok(chart?.type === 'chart');
    assert.deepEqual(chart.x, ['Rent', 'Food', 'Trains']);
  });

  it('are out of the shares and the marks that code writes into a table', () => {
    const columns = [
      { key: 'item', title: 'Item' },
      { key: 'cost', title: 'Cost', unit: 'EUR' },
      { key: 'part', title: 'Part', kind: 'share', of: ['cost'] },
      { key: 'fit', title: 'Fit', kind: 'score', parts: [{ field: 'cost', good: 'low' }] },
    ];
    const rows = [
      ['A', 60],
      ['B', 30],
      ['C', 10],
      ['Total', 100],
    ].map(([item, cost]) => ({ tag: 'x', cells: { item, cost } }));
    const found = check(table([], { columns, rows }));
    const bill = found.view?.blocks[0];
    assert.ok(bill?.type === 'table');
    assert.deepEqual(
      bill.rows.map((r) => [r.cells['part'], r.cells['fit']]),
      [
        [60, 0],
        [30, 60],
        [10, 100],
        [undefined, undefined],
      ],
    );
  });

  it('are those that the bot marks, whatever they are called and hold', () => {
    const rows = [
      { title: 'Rent', end: '600 EUR' },
      { title: 'Food', end: '250 EUR' },
      { title: 'All of March', end: '1,400 EUR', isTotal: true },
    ];
    const bill = { type: 'list', id: 'bill', rows };
    const found = check(bill, rule('sum', {}, 'bill.end'));
    assert.deepEqual([found.faults, found.mended, resultOf(found, 'sum')], [[], [], 850]);
    // `total: true` is what others call it.
    const said = check({
      ...bill,
      rows: [...rows.slice(0, 2), { ...rows[2], isTotal: undefined, total: true }],
    });
    assert.deepEqual([said.faults, outOf(said)], [[], ['All of March']]);
  });

  it('is one that adds up its own list', () => {
    const own = { rule: 'sum', of: { block: 'bill' } };
    const rows = [
      { title: 'Rent', end: 600 },
      { title: 'Food', end: 250 },
      { title: 'Everything', end: own },
    ];
    const found = check({ type: 'list', id: 'bill', unit: 'EUR', rows });
    assert.deepEqual([found.faults, outOf(found)], [[], ['Everything']]);
    assert.match(drawn(found), /"result":850/);
  });

  it('is asked about once where the rows do not explain it, and then code vouches for no sum over the list', () => {
    const rows: [string, Json][] = [
      ['A', 310],
      ['B', 475],
      ['Total', 900],
    ];
    const first = check(rule('sum'), table(rows));
    assert.deepEqual(
      first.faults.map((f) => [f.path, f.code]),
      [['blocks.bill.rows[2].cost', 'wrong_number']],
    );
    assert.match(first.faults[0]?.says ?? '', /900 EUR.*785 EUR.*`total`.*`isTotal`: true/);
    const second = again(rule('sum'), rule('count'), rule('max'), table(rows));
    assert.deepEqual(
      second.faults.map((f) => [f.path, f.code]),
      [
        ['blocks.sum.value.of', 'unclear_total'],
        ['blocks.max.value.of', 'unclear_total'],
      ],
    );
    // It is a row like the others, and nothing that the bot wrote is gone.
    assert.deepEqual([outOf(second), resultOf(second, 'count')], [[], 3]);
    assert.match(drawn(second), /"item":"Total","cost":900/);
    assert.doesNotMatch(drawn(second), /1685|785/);
    assert.match(second.look ?? '', /900 EUR.*785 EUR/);
  });

  it('gives no shares of a list with a total that is not explained', () => {
    const columns = [
      { key: 'item', title: 'Item' },
      { key: 'cost', title: 'Cost', unit: 'EUR' },
      { key: 'part', title: 'Part', kind: 'share', of: ['cost'] },
    ];
    const second = again(
      table(
        [
          ['A', 310],
          ['B', 475],
          ['Total', 900],
        ],
        { columns },
      ),
    );
    assert.doesNotMatch(drawn(second), /"part":/);
    assert.match(drawn(second), /"cost":900/);
  });

  it('leaves open whether a tax below the total is in it', () => {
    const rows: [string, Json][] = [
      ['A', 1200],
      ['B', 90],
      ['Total', 1290],
      ['VAT', 245.1],
    ];
    assert.deepEqual(codes(check(table(rows))), []);
    assert.deepEqual(codes(check(rule('sum'), table(rows))), ['unclear_total']);
  });

  it('asks once about a last row that is all others together, under a rule that adds it to them', () => {
    const rows: [string, Json][] = [
      ['A', 310],
      ['B', 475],
      ['All of it', 785],
    ];
    assert.deepEqual(codes(check(table(rows))), []);
    assert.deepEqual(codes(check(rule('sum'), table(rows))), ['wrong_number']);
    assert.equal(resultOf(again(rule('sum'), table(rows)), 'sum'), 1570);
  });

  it('asks the same about a total under one side of `left` and `per`', () => {
    const sum = { rule: 'sum', of: 'bill.cost' };
    const trips = table([
      ['Hotel', 900],
      ['Ferry', 100],
      ['Both trips', 1000],
    ]);
    const left = (value: object): object => ({ type: 'stat', id: 'left', label: 'Left', value });
    const budget = left({ rule: 'left', a: '15000 EUR', b: sum });
    for (const value of [budget, left({ rule: 'per', a: sum, b: 2 })])
      assert.deepEqual(
        check(value, trips).faults.map((f) => [f.path, f.code]),
        [['blocks.bill.rows[2].cost', 'wrong_number']],
      );
    // Marked as a total, no rule counts it.
    const marked = table([], {
      rows: [
        { cells: { item: 'Hotel', cost: 900 } },
        { cells: { item: 'Ferry', cost: 100 } },
        { isTotal: true, cells: { item: 'Both trips', cost: 1000 } },
      ],
    });
    const right = check(budget, marked);
    assert.deepEqual([right.faults, resultOf(right, 'left')], [[], 14_000]);
  });

  it('vouches for no `left` over a total that its rows do not make', () => {
    const rows = table([
      ['A', 310],
      ['B', 475],
      ['Total', 900],
    ]);
    const value = { rule: 'left', a: '15000 EUR', b: { rule: 'sum', of: 'bill.cost' } };
    const budget = { type: 'stat', id: 'left', label: 'Left', value };
    assert.deepEqual(codes(check(budget, rows)), ['wrong_number']);
    const second = again(budget, rows);
    assert.deepEqual(
      second.faults.map((f) => [f.path, f.code]),
      [['blocks.left.value.b.of', 'unclear_total']],
    );
    assert.doesNotMatch(drawn(second), /13315|14215/);
  });

  it('is no typed total to ask about where a stat says the same', () => {
    const found = check(stat('Total', '1,535.10 EUR'), table(INVOICE));
    assert.deepEqual([found.faults, found.look], [[], undefined]);
  });
});

describe('view.agree: the row "Total" and the foot (K90-37)', () => {
  const rows = (more: object = {}, last: object = {}): object[] => [
    { cells: { what: 'Flight', cost: 400, took: '2 h 10' } },
    { cells: { what: 'Hotel', cost: 200, took: '1 h 30' } },
    { cells: { what: 'Total', cost: 600, ...last }, ...more },
  ];
  const trip = (list: object[]): ViewCheck =>
    check({ ...COSTS, columns: [...COSTS.columns, { key: 'took', title: 'Took' }], rows: list });

  it('becomes the foot where nothing stands in it but its name and exact sums', () => {
    const found = trip(rows());
    const [costs] = found.view?.blocks ?? [];
    assert.ok(costs?.type === 'table');
    assert.deepEqual(
      [costs.rows.length, costs.total, costs.foot?.[0]?.['result' as never]],
      [2, ['cost'], 600],
    );
    assert.deepEqual(
      found.mended.map((m) => m.code),
      ['total_row'],
    );
  });

  for (const [name, list] of [
    ['a time in another column', rows({}, { took: '3 h 40' })],
    ['a note', rows({}, { took: 'Ana still owes 100 EUR' })],
    ['a state', rows({ state: 'problem' })],
    ['an id', rows({ id: 'all' })],
    ['a mark', rows({ keep: true })],
    ['a small label', rows({ tag: 'open' })],
    ['a name that says more', rows({}, { what: 'Total incl. VAT' })],
    ['a number that is rounded', rows({}, { cost: 600.4 })],
  ] as const)
    it(`stays as the bot wrote it with ${name}`, () => {
      const [costs] = trip([...list]).view?.blocks ?? [];
      const last = list[2] as { cells: object };
      if (name === 'a number that is rounded') return assert.equal(costs, undefined);
      assert.ok(costs?.type === 'table');
      assert.deepEqual(costs.rows[2], { ...last, isTotal: true });
      assert.deepEqual([costs.total, costs.foot], [undefined, undefined]);
    });
});

describe('view.agree: the unit of a number that code works out', () => {
  const own = (value: object, more: object = {}): object => stat('X', value as Json, { id: 's', ...more });
  const of = { block: 'costs', field: 'cost' };
  for (const [name, block] of [
    ['a sum in USD over EUR', own({ rule: 'sum', of, unit: 'USD' })],
    ['a sum in nights over EUR', own({ rule: 'sum', of, unit: 'nights' })],
    ['a stat in USD over EUR', own({ rule: 'sum', of }, { unit: 'USD' })],
    ['the dearest in USD', own({ rule: 'max', of, unit: '$' })],
    ['what is left in USD', own({ rule: 'left', a: '1000 EUR', b: { rule: 'sum', of }, unit: 'USD' })],
  ] as const)
    it(`${name} is sent back`, () => {
      const found = check(COSTS, block);
      assert.deepEqual(codes(found), ['other_unit']);
      assert.match(found.faults[0]?.says ?? '', /EUR/);
    });

  for (const unit of ['EUR', '€', 'euros', 'EUR so far', 'EUR a month'])
    it(`"${unit}" is the unit of the rows`, () => {
      assert.deepEqual(codes(check(COSTS, own({ rule: 'sum', of, unit }))), []);
    });

  it('may be named where the rows name none', () => {
    const rows = [{ title: 'A', cells: { n: 3 } }];
    const found = check({ type: 'list', id: 'l', rows }, own({ rule: 'sum', of: 'l.n', unit: 'loaves' }));
    assert.deepEqual(codes(found), []);
  });

  it('is one for a column: the foot of 480 USD and 210 EUR is no 690', () => {
    const rows = [
      { cells: { what: 'Flight', cost: '480 USD' } },
      { cells: { what: 'Hotel', cost: '210 EUR' } },
    ];
    const found = check({ ...COSTS, rows, total: ['cost'] });
    assert.deepEqual(
      found.faults.map((f) => [f.path, f.code]),
      [['blocks.costs.total', 'mixed_units']],
    );
  });

  it('of a column is that of its cells', () => {
    const rows = [{ cells: { what: 'Flight', cost: '480 USD' } }, { cells: { what: 'Bus', cost: '3 USD' } }];
    assert.deepEqual(codes(check({ ...COSTS, rows })), ['other_unit']);
  });
});

describe('view.fallback: what is not known is said in words', () => {
  const rows = [...COSTS.rows, { id: 'x', cells: { what: 'Ferry', cost: null } }];

  it('beside a sum and at the foot of a table', () => {
    const { view } = check(
      { type: 'stat', id: 'sum', label: 'Spent', value: { rule: 'sum', of: 'costs.cost' } },
      { ...COSTS, rows, total: ['cost'] },
    );
    assert.ok(view);
    assert.match(fallbackOf({ ...view, lead: 'sum' }), /Spent: 785 EUR \(1 cost not known\)/);
    assert.match(fallbackOf({ ...view, lead: 'costs' }), /Cost in all: 785 EUR \(1 cost not known\)/);
  });

  it('beside the goal, the change and the note of a stat, and once where they lack the same', () => {
    const sum = { rule: 'sum', of: 'costs.cost' };
    const { view } = check(
      { type: 'stat', id: 'goal', label: 'Paid', value: 600, unit: 'EUR', goal: sum },
      { type: 'stat', id: 'both', label: 'Spent', value: sum, goal: sum },
      { type: 'stat', id: 'note', label: 'Paid', value: 600, unit: 'EUR', note: sum },
      { ...COSTS, rows },
    );
    assert.ok(view);
    const said = ['goal', 'both', 'note'].map((lead) => fallbackOf({ ...view, lead }).split('\n')[1]);
    assert.deepEqual(said, [
      'Paid: 600 EUR of 785 EUR (1 cost not known)',
      'Spent: 785 EUR (1 cost not known) of 785 EUR',
      'Paid: 600 EUR 785 EUR (1 cost not known)',
    ]);
  });

  it('of a currency too, where another column has one', () => {
    const { view } = check({
      ...{ type: 'table', id: 'back', title: 'Money back', total: ['refund'] },
      columns: [
        { key: 'what', title: 'What' },
        { key: 'refund', title: 'Refund', kind: 'money' },
        { key: 'cost', title: 'Cost', kind: 'money', unit: 'EUR' },
      ],
      rows: [{ cells: { what: 'Rent', refund: 120, cost: 900 } }, { cells: { what: 'Power', cost: 80 } }],
    });
    assert.ok(view);
    const said = fallbackOf(view);
    assert.match(said, /Rent: 120 \(currency not known\), 900 EUR/);
    assert.match(said, /Refund in all: 120 \(currency not known, 1 refund not known\)/);
  });

  it('and a count of days is told by its date, which stays true', () => {
    const { view } = check({
      type: 'stat',
      id: 'go',
      label: 'Flight',
      value: { rule: 'until', a: '2027-03-23' },
    });
    assert.ok(view);
    assert.match(fallbackOf(view), /Flight: 2027-03-23/);
  });
});

describe('view.agree: the one line to look at (K90-44)', () => {
  const bill = (id: string, title: string | undefined, cost: string): object => ({
    ...{ type: 'list', id, ...(title === undefined ? {} : { title }) },
    rows: [{ title: 'January', end: cost }],
  });

  it('goes to a total before it goes to two rows of one name', () => {
    const found = check(THREE, bill('a', undefined, '80 USD'), bill('b', undefined, '30 USD'), {
      ...{ type: 'stat', id: 'left', label: 'Left of 1,000 EUR', value: '415 EUR' },
    });
    assert.match(found.look ?? '', /blocks\.left\.value says 415 EUR/);
  });

  it('is not spent on the January of two bills', () => {
    assert.equal(check(bill('power', 'Power', '80 EUR'), bill('water', 'Water', '30 EUR')).look, undefined);
    assert.match(check(bill('a', undefined, '80 EUR'), bill('b', undefined, '30 EUR')).look ?? '', /30 EUR/);
  });

  for (const said of [
    'City tax of 21 EUR is not in the total.',
    "The total doesn't hold the 21 EUR of tax.",
    'Die Summe enthält keine 21 EUR Kurtaxe.',
    'Plus 21 EUR of tax, paid there.',
  ])
    it(`is not spent on "${said}"`, () => {
      assert.equal(check(THREE, text(said)).look, undefined);
    });
});
