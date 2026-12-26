import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Json } from '@xinu/proto';
import { type CheckContext, checkView } from '../../src/views/check.ts';
import { rowsOf, textOf } from '../../src/views/rows.ts';
import { MADE, madeView } from './made.ts';
import { planted, wordsOn } from './planted.ts';
import { bareView, context, fixtures, sorted, sourceOf, viewOf } from './support.ts';

const plainJson = (v: unknown): Json => JSON.parse(JSON.stringify(v)) as Json;

describe('view.check', () => {
  // Example 11 shows a part that code left out: see `view.owner_words`.
  for (const f of fixtures.filter((x) => x.example !== 11)) {
    it(`leaves the drawn view ${f.file} as it is`, () => {
      const { id, rev, asOf = 0 } = f.view;
      const by = f.by ?? 'bot';
      const ctx = context({ id, rev, by, now: asOf, today: f.now.slice(0, 10), rows: () => sourceOf([]) });
      const found = checkView(plainJson(bareView(f.view)), ctx);
      assert.deepEqual(found.faults, []);
      assert.deepEqual(plainJson(found.view), plainJson(f.view));
      assert.deepEqual(found.mended, []);
    });
  }
});

/** Without what code fills in beside what was sent. */
function asSent(v: Json): Json {
  const DERIVED = ['asOf', 'v', 'id', 'rev', 'marks', 'values', 'foot'];
  const { blocks, ...head } = bareView(v as never) as unknown as Record<string, Json>;
  const own = (o: Record<string, Json>, keys: string[]): Record<string, Json> =>
    Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
  const list = (blocks as Record<string, Json>[]).map((b) => {
    if (b['type'] === 'calendar') return own(b, DERIVED.slice(4));
    if (b['type'] !== 'table') return b;
    const computed = (b['columns'] as Record<string, Json>[]).filter((c) =>
      ['share', 'score', 'sum'].includes(textOf(c['kind'])),
    );
    const keys = computed.map((c) => textOf(c['key']));
    return {
      ...own(b, DERIVED.slice(6)),
      rows: (b['rows'] as Record<string, Json>[]).map((r) => ({
        ...r,
        cells: own(r['cells'] as Record<string, Json>, keys),
      })),
    };
  });
  return { ...own(head, [...DERIVED, 'name']), blocks: list };
}

describe('view.check: a gap in a chart', () => {
  it('stands as it was sent: nothing was measured that day', () => {
    const series = [{ name: 'Hours slept', values: [7.2, null, 5.4] }];
    const sent = viewOf([{ type: 'chart', id: 'sleep', kind: 'bars', x: ['Mon', 'Tue', 'Wed'], series }]);
    const found = checkView(plainJson(sent), context());
    assert.deepEqual([found.faults, found.mended], [[], []]);
    assert.deepEqual((found.view?.blocks[0] as { series: unknown }).series, series);
  });
});

describe('view.check on 240 views a careful bot sends', () => {
  it('neither refuses nor changes one of them', () => {
    const wrong = Array.from({ length: MADE }, (_, seed) => {
      const { name, ...sent } = madeView(seed);
      const found = checkView(plainJson(sent), context());
      const unchanged =
        found.view !== undefined &&
        JSON.stringify(sorted(asSent(plainJson(found.view)))) ===
          JSON.stringify(sorted(asSent(plainJson(sent))));
      return found.faults.length === 0 && found.mended.length === 0 && unchanged
        ? []
        : [{ seed, name, faults: found.faults, mended: found.mended, unchanged }];
    }).flat();
    assert.deepEqual(wrong, []);
  });
});

/** What a fault is called, and where it lies: words that belong to no screen. */
const INSIDE =
  /\b(blocks|actions)[.[]|\b[a-z]+_[a-z]+(_[a-z]+)*\b|\brows\[|\bvalidator\b|\bschema\b|\bfault\b|\{"/;

describe('view.check on views with one thing wrong', () => {
  const all = planted();

  it('draws a number in free words as it was sent, and says at most one line of it', () => {
    const own = all.filter((p) => p.own !== undefined);
    assert.ok(own.length >= 60, `${own.length} planted`);
    const missed = own.flatMap((p, i): object[] => {
      const found = checkView(plainJson(p.view), context());
      const drawn = found.view !== undefined && p.drawn(found.view);
      const told = found.look !== undefined || (found.typed ?? []).length > 0;
      return found.ok &&
        found.mended.every((m) => m.code === 'plain') &&
        drawn &&
        (told || p.own === 'unseen')
        ? []
        : [{ i, kind: p.kind, drawn, told, faults: found.faults, mended: found.mended }];
    });
    assert.deepEqual(missed, []);
  });

  it('asks about a typed total, or two times of one thing, once, and then draws it', () => {
    const asked = all.filter((p) => p.asks === true);
    assert.ok(asked.length >= 18, `${asked.length} planted`);
    for (const p of asked) {
      const { view, kind } = p;
      const first = checkView(plainJson(view), context());
      assert.deepEqual(
        [kind, first.ok, first.faults.map((f) => f.code)],
        [kind, false, [kind.startsWith('one dinner') ? 'two_copies' : 'wrong_number']],
      );
      const second = checkView(plainJson(view), context({ last: true }));
      assert.ok(second.view !== undefined && p.drawn(second.view) && second.look !== undefined, kind);
    }
  });

  it('finds each of the others and draws none as it was sent', () => {
    const wrong = all.filter((p) => p.own === undefined && p.asks !== true);
    assert.ok(wrong.length >= 55, `${wrong.length} planted`);
    const missed = wrong.flatMap((p, i): object[] => {
      const rows: CheckContext['rows'] = () => (p.rows === undefined ? null : sourceOf(p.rows));
      const first = checkView(plainJson(p.view), context({ rows }));
      const found = first.faults.length > 0 || first.mended.length > 0;
      const last = checkView(plainJson(p.view), context({ rows, last: true }));
      if (last.view === undefined) return [{ i, kind: p.kind, why: 'nothing to draw' }];
      const drawn = p.drawn(last.view) || (first.view !== undefined && p.drawn(first.view));
      return found && !drawn
        ? []
        : [{ i, kind: p.kind, found, drawn, faults: first.faults, mended: first.mended }];
    });
    assert.deepEqual(missed, []);
  });

  it('view.owner_words: puts no path, code or figure of a fault on a screen', () => {
    const seen = all.flatMap((p) => {
      const { view, faults } = checkView(
        plainJson(p.view),
        context({ rows: () => (p.rows === undefined ? null : sourceOf(p.rows)), last: true }),
      );
      const words = view === undefined ? '' : wordsOn(view);
      const told = faults.filter(
        (f) => words.includes(f.says) || (f.path !== '' && f.path.includes('.') && words.includes(f.path)),
      );
      return INSIDE.test(words) || told.length > 0
        ? [{ kind: p.kind, words: INSIDE.exec(words)?.[0], told }]
        : [];
    });
    assert.deepEqual(seen, []);
  });
});

describe('view.owner_words', () => {
  const chart = {
    type: 'chart',
    id: 'by_shop',
    title: 'The split by shop',
    kind: 'bars',
    x: ['A', 'B'],
    series: [{ name: 'EUR', values: [1] }],
  };

  it('says a part that is left out as the drawn page does', () => {
    const f = fixtures.find((x) => x.example === 11);
    assert.ok(f);
    const [stat] = f.view.blocks;
    const { asOf = 0, id } = f.view;
    const shops = { type: 'list', id: 'shops', rows: [] as object[] };
    shops.rows.push({ title: 'Bakery', end: '3 EUR' }, { title: 'Florist', end: '9 USD' });
    const { x, series, ...rest } = chart;
    assert.ok(x.length > 0 && series.length > 0);
    const split = { ...rest, rows: 'shops', by: 'title', series: [{ name: 'Cost', field: 'end' }] };
    const sent = { title: f.view.title, lead: 'spent', blocks: [stat, split, shops] };
    const once = checkView(plainJson(sent), context({ id, now: asOf }));
    assert.equal(once.ok, false);
    assert.deepEqual(
      once.faults.map((x) => [x.path, x.code]),
      [['blocks.by_shop.series', 'mixed_units']],
    );
    const twice = checkView(plainJson(sent), context({ id, now: asOf, last: true }));
    const view = { ...twice.view, blocks: twice.view?.blocks.slice(0, 2) };
    assert.deepEqual(plainJson(view), plainJson(f.view));
    assert.deepEqual(twice.leftOut, ['by_shop']);
  });

  it('falls back to a sentence and a whole table when the lead is at fault', () => {
    const table = {
      type: 'table',
      id: 'shops',
      columns: ['shop', 'cost'],
      rows: [
        ['Bakery', 3],
        ['Florist', 9],
      ],
    };
    const { view, ok, faults } = checkView(
      plainJson({ title: 'Spending', lead: 'by_shop', blocks: [chart, table] }),
      context({ last: true }),
    );
    assert.ok(ok && view);
    assert.deepEqual(
      view.blocks.map((b) => b.type),
      ['left_out', 'table'],
    );
    assert.match(wordsOn(view), /The split by shop could not be shown here\. Ask Ledger for it\./);
    assert.equal(faults.length, 1);
  });

  for (const said of [
    '29 minutes old',
    'as of 9:12',
    '9:12',
    'Updated 5 minutes ago',
    'just now',
    'Prices are 2 hours old',
  ]) {
    it(`drops the age "${said}" from the head`, () => {
      const { view, mended } = checkView(
        plainJson({ title: 'Today', aside: said, blocks: [{ type: 'text', text: 'Two calls.' }] }),
        context(),
      );
      assert.equal(view?.aside, undefined);
      assert.deepEqual(mended, [{ path: 'aside', code: 'age' }]);
    });
  }
});

describe('view.check on numbers that nobody can count with', () => {
  const one = (block: string): Json => JSON.parse(`{"title":"A view","blocks":[${block}]}`) as Json;
  const cases: [string, string, string][] = [
    ['{"type":"stat","id":"a","label":"Big","value":1e999}', 'blocks.a.value', 'no end'],
    [
      '{"type":"stat","id":"a","label":"Big","value":1e19,"unit":"min"}',
      'blocks.a.value',
      'beyond the limit',
    ],
    ['{"type":"stat","id":"a","label":"Big","value":-1e16}', 'blocks.a.value', 'below it'],
    [
      '{"type":"calendar","id":"a","kind":"month","from":"2027-03-01","to":"2027-03-31","max":1e17}',
      'blocks.a.max',
      'the largest of a month',
    ],
    [
      '{"type":"list","id":"a","rows":[{"title":"x","cells":{"n":1e300}}]}',
      'blocks.a.rows[0].cells.n',
      'in a cell',
    ],
    [
      '{"type":"chart","id":"a","kind":"line","x":["1","2"],"series":[{"name":"n","values":[1,1.7e308]}]}',
      'blocks.a.series[0].values[1]',
      'in a chart',
    ],
    [
      '{"type":"list","id":"l","rows":[{"title":"x","end":9e14},{"title":"y","end":9e14}]},{"type":"stat","id":"a","label":"Sum","value":{"rule":"sum","of":"l.end"}}',
      'blocks.a.value.of',
      'as a sum',
    ],
    [
      '{"type":"stat","id":"a","label":"Each","value":{"rule":"per","a":900000000000000,"b":0.001}}',
      'blocks.a.value.b',
      'as a quotient',
    ],
  ];
  for (const [block, path, name] of cases)
    it(name, () => {
      const first = checkView(one(block), context());
      assert.deepEqual(
        first.faults.map((f) => [f.path, f.code]),
        [[path, 'too_large']],
      );
      const { view } = checkView(one(block), context({ last: true }));
      assert.ok(view);
      assert.doesNotMatch(JSON.stringify(view.blocks), /e\+|\d{17}|null,|1800000000000000/);
    });
});

describe('view.check: a word where a sum in the row needs a number', () => {
  const offers = (fees: Json, of: string[] = ['price', 'fees']): Json =>
    plainJson(
      viewOf([
        {
          ...{ type: 'table', id: 't', title: 'Ferries', sort: 'total' },
          columns: [
            { key: 'name', title: 'Name' },
            { key: 'price', title: 'Price', kind: 'money', unit: 'EUR' },
            { key: 'fees', title: 'Fees', kind: 'money', unit: 'EUR' },
            { key: 'total', title: 'Total', kind: 'sum', unit: 'EUR', of },
          ],
          rows: [
            { id: 'a', cells: { name: 'Morning star', price: 95, fees } },
            { id: 'b', cells: { name: 'Seagull', price: 212, fees: 14 } },
            { id: 'c', cells: { name: 'Night boat', price: 130, fees } },
          ],
        },
      ]),
    );

  it('is asked about once, and stands when it is sent again', () => {
    const first = checkView(offers('included'), context());
    assert.deepEqual(
      first.faults.map((f) => [f.path, f.code]),
      [['blocks.t.rows[0].cells.fees', 'word_in_sum']],
    );
    assert.equal(first.ok, false);
    assert.match(first.faults[0]?.says ?? '', /"included" in "fees" is no number.*no row with it is ranked/);
    const second = checkView(offers('included'), context({ last: true }));
    assert.equal(second.ok, true);
    const table = second.view?.blocks[0];
    assert.ok(table?.type === 'table');
    assert.deepEqual(
      table.rows.map((r) => [r.cells['fees'], r.cells['total']]),
      [
        ['included', 95],
        [14, 226],
        ['included', 130],
      ],
    );
  });

  it('is asked about for each word, and in a change only for a new one', () => {
    const sent = (...fees: Json[]): Json =>
      plainJson(
        viewOf([
          {
            ...{ type: 'table', id: 't', title: 'Ferries' },
            columns: [
              { key: 'name', title: 'Name' },
              { key: 'price', title: 'Price', kind: 'money', unit: 'EUR' },
              { key: 'fees', title: 'Fees', kind: 'money', unit: 'EUR' },
              { key: 'total', title: 'Total', kind: 'sum', unit: 'EUR', of: ['price', 'fees'] },
            ],
            rows: fees.map((fee, i) => ({
              id: `r${i}`,
              cells: { name: `Ferry ${i}`, price: 95 + i, fees: fee },
            })),
          },
        ]),
      );
    const asked = (v: Json, more: Partial<CheckContext> = {}): string[] =>
      checkView(v, context(more)).faults.map((f) => f.path);
    assert.deepEqual(asked(sent('included', 5, 'Included ', 'on request')), [
      'blocks.t.rows[0].cells.fees',
      'blocks.t.rows[3].cells.fees',
    ]);
    const before = checkView(sent(5, 'included'), context()).faults.map((f) => f.says);
    const change = { asked: (f: { says: string }): boolean => before.includes(f.says) };
    // Rows that come, go or change their places ask nothing anew.
    assert.deepEqual(asked(sent('included', 5, 'included'), change), []);
    assert.deepEqual(asked(sent(5, 'included', 'on request'), change), ['blocks.t.rows[2].cells.fees']);
  });

  it('is no question where a number or nothing stands', () => {
    for (const fees of [0, null]) assert.deepEqual(checkView(offers(fees), context()).faults, []);
  });

  it('tells of a column that is named twice in one line, and adds it once', () => {
    const found = checkView(offers(5, ['price', 'fees', 'price']), context());
    assert.deepEqual(found.faults, []);
    assert.match(found.look ?? '', /names "price" twice/);
    assert.ok(found.view?.blocks[0]?.type === 'table');
    assert.equal(found.view.blocks[0].rows[0]?.cells['total'], 100);
  });
});

describe('view.check on a small view that asks for much work', () => {
  const columns = Array.from({ length: 12 }, (_, i) => ({ key: `c${i}`, title: `C${i}`, kind: 'number' }));
  const cells = Object.fromEntries(columns.map((c, i) => [c.key, i]));
  const table = { type: 'table', id: 't', columns, rows: Array.from({ length: 200 }, () => ({ cells })) };
  const quick = (sent: Json): ReturnType<typeof checkView> => {
    const began = process.cpuUsage();
    const found = checkView(sent, context());
    const used = process.cpuUsage(began);
    const took = (used.user + used.system) / 1000;
    assert.ok(took < 3000, `${took} ms`);
    return found;
  };

  it('refuses hundreds of figures over one long table before it works them out', () => {
    const sum = { rule: 'sum', of: { block: 't', field: 'c1' } };
    const rows = Array.from({ length: 200 }, (_, i) => ({ title: `Row ${i}`, end: sum, endNote: sum }));
    const found = quick(plainJson(viewOf([{ type: 'list', id: 'l', rows }, table])));
    assert.deepEqual(
      found.faults.map((f) => [f.path, f.code]),
      [['', 'too_big']],
    );
    assert.match(found.faults[0]?.says ?? '', /send fewer of them, or fewer rows/);
  });

  it('goes through a table of nothing but totals once for each of them', () => {
    const rows = table.rows.map((r, i) => ({
      cells: { ...r.cells, c0: 'Total', c1: i * 7 + 1 },
      isTotal: true,
    }));
    quick(plainJson(viewOf([{ ...table, rows }])));
  });
});

describe('view.check: a time that names its zone', () => {
  const away = { zone: 'America/Los_Angeles' };
  const call = { title: 'Call', at: '2027-03-11T01:00Z', until: '2027-03-11T02:30Z' };
  const day = (id: string, date: string, more: object): object => ({
    ...{ type: 'calendar', id, title: id, kind: 'day', day: date },
    ...more,
  });

  it('is on the day that the owner has then, for what counts and what draws', () => {
    const count = (id: string): object => ({
      ...{ type: 'stat', id: `n_${id}`, label: `Calls, ${id}` },
      value: { rule: 'count', of: { block: id } },
    });
    const found = checkView(
      plainJson(
        viewOf([
          ...[count('tenth'), count('eleventh')],
          day('tenth', '2027-03-10', { rows: 'calls' }),
          day('eleventh', '2027-03-11', { rows: 'calls' }),
          { type: 'list', id: 'calls', title: 'Calls', rows: [call] },
          {
            type: 'timeline',
            id: 'trip',
            title: 'Trip',
            events: [{ title: 'Flight', at: '2027-03-12T07:10+09:00' }],
          },
        ]),
      ),
      context(away),
    );
    assert.deepEqual(found.faults, []);
    const { view } = found;
    assert.ok(view);
    const results = view.blocks.flatMap((b) =>
      b.type === 'stat' && typeof b.value === 'object' ? [b.value.result] : [],
    );
    assert.deepEqual(results, [1, 0]);
    const [row] = rowsOf(view, 'tenth') ?? [];
    assert.deepEqual([row?.['at'], row?.['until']], ['2027-03-10T17:00', '2027-03-10T18:30']);
    assert.deepEqual(rowsOf(view, 'eleventh'), []);
    // No calendar draws it: it is said at the place where it is.
    const trip = view.blocks.find((b) => b.id === 'trip');
    assert.equal(trip?.type === 'timeline' && trip.events[0]?.at, '2027-03-12T07:10+09:00');
    // Checked once more it is the same.
    const again = checkView(plainJson(view), context({ ...away, id: view.id, rev: view.rev }));
    assert.deepEqual(plainJson(again.view), plainJson(view));
  });

  it('is judged by that day against the days of its calendar', () => {
    const codes = (date: string): string[] =>
      checkView(plainJson(viewOf([day('one', date, { events: [call] })])), context(away)).faults.map(
        (f) => f.code,
      );
    assert.deepEqual([codes('2027-03-10'), codes('2027-03-11')], [[], ['out_of_range']]);
  });

  it('has its hour on the day on which the clocks change', () => {
    const found = (at: string): unknown => {
      const sent = viewOf([
        {
          type: 'calendar',
          id: 'c',
          kind: 'month',
          from: '2027-03-01',
          to: '2027-03-31',
          events: [{ title: 'Call', at, until: '18:00Z' }],
        },
      ]);
      const [b] = checkView(plainJson(sent), context(away)).view?.blocks ?? [];
      const [e] = b?.type === 'calendar' ? (b.events ?? []) : [];
      return [e?.at, e?.until];
    };
    assert.deepEqual(found('2027-03-13T17:00Z'), ['2027-03-13T09:00', '10:00']);
    assert.deepEqual(found('2027-03-14T17:00Z'), ['2027-03-14T10:00', '11:00']);
  });
});
