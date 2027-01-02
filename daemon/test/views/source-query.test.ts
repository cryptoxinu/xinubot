import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { JsonObject, View } from '@xinu/proto';
import { argsFault } from '../../src/tools/schema.ts';
import { type CheckContext, checkView } from '../../src/views/check.ts';
import { help } from '../../src/views/help.ts';
import { SOURCE_EXAMPLE } from '../../src/views/source-help.ts';
import { type SourceRows, amountText, answered, querySchema } from '../../src/views/source-query.ts';
import type { Cell, Read } from '../../src/views/source-registry.ts';
import { amountOf } from '../../src/views/numbers.ts';
import { codeIs } from '../support/temp-store.ts';
import { context, sourceOf, viewOf } from './support.ts';

const TODAY = '2027-03-11';
const NONE = { spaces: [], private: false, untrusted: false, privateSources: [] };
const FIELDS = ['date', 'shoe', 'km', 'cost'];
const run = (date: string | null, shoe: string, km: Cell, cost: Cell = null): Record<string, Cell> => ({
  ...{ date, shoe, km, cost },
});
const reads = (...rows: Record<string, Cell>[]): Read => ({
  ...{ fields: FIELDS, labels: NONE, as: { title: 'shoe', at: 'date', end: 'km' } },
  rows: rows.map((values, i) => ({ id: `r${i + 1}`, values })),
});
const RUNS = reads(
  run('2027-03-10', 'Blue', 8, '4 EUR'),
  run('2027-03-02', 'Red', 5.5, '2 EUR'),
  run('2027-01-31', 'Blue', 12),
  run(null, 'Red', 3),
);
const asked = (query: JsonObject, read = RUNS): SourceRows => answered(read, query, TODAY);
const ids = (r: SourceRows): string[] => r.rows.map((x) => x.id);

describe('view.sources: what a query can say', () => {
  it('chooses by a field that is shown only where it is named, and says of when a row is', () => {
    const some = reads(run('2027-03-10', 'Blue', 8, '4 EUR'), run('2027-03-02', 'Red', 5.5, '2 USD'));
    const read: Read = {
      ...some,
      also: ['cost_currency'],
      rows: some.rows.map((r, i) => ({
        ...r,
        values: { ...r.values, cost_currency: i === 0 ? 'EUR' : 'USD' },
      })),
    };
    const one = asked({ where: { field: 'cost_currency', is: 'USD' }, as: { readAt: 'date' } }, read);
    assert.deepEqual([ids(one), one.fields, one.rows[0]?.readAt], [['r2'], FIELDS, '2027-03-02']);
    assert.deepEqual(asked({ fields: ['cost_currency'] }, read).fields, ['cost_currency']);
  });

  it('chooses by up to five tests, by days up to today, and in the order that is asked for', () => {
    assert.deepEqual(ids(asked({})), ['r1', 'r2', 'r3', 'r4']);
    assert.deepEqual(ids(asked({ where: { field: 'Shoe', is: 'blue' } })), ['r1', 'r3']);
    const two = [
      { field: 'shoe', is: 'Blue' },
      { field: 'km', atLeast: 10 },
    ];
    assert.deepEqual(ids(asked({ where: two })), ['r3']);
    assert.deepEqual(ids(asked({ since: 'week' })), ['r1']);
    assert.deepEqual(ids(asked({ since: 'month' })), ['r1', 'r2']);
    assert.deepEqual(ids(asked({ since: 2 })), ['r1'], 'today is one of the days');
    assert.deepEqual(ids(asked({ since: 'year', sort: '-km' })), ['r3', 'r1', 'r2']);
    assert.deepEqual(ids(asked({ sort: 'km', limit: 2 })), ['r4', 'r2']);
  });

  it('puts each field in its place, and leaves an empty one empty', () => {
    const [first, , , last] = asked({ as: { end: 'cost', tag: 'shoe' }, fields: ['km', 'cost'] }).rows;
    assert.deepEqual(first, {
      ...{ id: 'r1', title: 'Blue', at: '2027-03-10', end: '4 EUR', tag: 'Blue' },
      cells: { km: 8, cost: '4 EUR' },
    });
    assert.deepEqual(last, { id: 'r4', title: 'Red', tag: 'Red', cells: { km: 3, cost: null } });
  });

  it('makes one row for each month, with none left out and what has no day by itself', () => {
    const { rows, holds } = asked({ by: 'month', sum: ['km', 'cost'] });
    assert.deepEqual(holds, ['title', 'at', 'end']);
    assert.deepEqual(
      rows.map((r) => [r.id, r.title, r.end, r.cells['cost'], r.cells['count'], r.cells['unknown']]),
      [
        ['2027-01-01', 'January 2027', 12, null, 1, 1],
        ['2027-02-01', 'February 2027', 0, '0 EUR', 0, 0],
        ['2027-03-01', 'March 2027', 13.5, '6 EUR', 2, 0],
        ['no_day', 'No day', 3, null, 1, 1],
      ],
    );
    const days = asked({ since: 7, by: 'day', sum: ['km'] }).rows;
    assert.deepEqual(
      days.map((r) => r.end),
      [0, 0, 0, 0, 0, 8, 0],
    );
  });

  it('says what is wrong in words for the bot, and adds up no two currencies', () => {
    const wrong = (query: JsonObject, words: RegExp, read = RUNS): void => {
      assert.throws(() => asked(query, read), codeIs('invalid_argument'));
      assert.throws(() => asked(query, read), words);
    };
    wrong({ sort: 'price' }, /no field "price"\. The fields: date, shoe, km, cost/);
    wrong({ sum: ['km'] }, /`sum` needs `by`/);
    wrong({ since: 3 }, /no field holds days/, { ...reads(run(null, 'Red', 1)), as: { title: 'shoe' } });
    const both = reads(run(TODAY, 'Blue', 1, '4 EUR'), run(TODAY, 'Red', 1, '4 USD'));
    wrong({ by: 'day', sum: ['cost'] }, /"cost": its amounts are in several units/, both);
    const many = reads(...Array.from({ length: 1001 }, () => run(TODAY, 'Blue', 1)));
    wrong({}, /1001 rows, and 1000 can be read/, many);
    assert.equal(asked({ limit: 10 }, many).rows.length, 10);
    wrong({ by: 'day' }, /more than 400 rows/, reads(run('2024-01-01', 'Blue', 1), run(TODAY, 'Red', 1)));
  });

  it('is a closed list: no SQL, no address and no field that is not in it', () => {
    const schema = querySchema({ tracker: { type: 'string' } }, ['tracker']);
    const ok = { tracker: 'runs', where: [{ field: 'km', atLeast: 3 }], since: 'month', sort: '-km' };
    assert.equal(argsFault(schema, ok), null);
    for (const more of [
      { sql: 'SELECT * FROM records' },
      { url: 'https://example.com' },
      { space: 'work' },
      { bot: 'ada' },
      { where: 'km > 3' },
      { where: { field: 'km', sql: '1=1' } },
      { by: 'km' },
      { limit: 5000 },
    ])
      assert.notEqual(argsFault(schema, { ...ok, ...more }), null, JSON.stringify(more));
    assert.notEqual(argsFault(schema, {}), null);
  });

  it('writes an amount so that every reader finds the same number in it', () => {
    for (const [n, unit, said] of [
      ...([
        [4, 'EUR', '4 EUR'],
        [2.5, 'EUR', '2.50 EUR'],
        [1450, 'EUR', '1,450 EUR'],
      ] as const),
      ...([
        [0.0875, 'EUR', '0.0875 EUR'],
        [1.455, 'KWD', '1.4550 KWD'],
        [1.455, 'km', '1.4550 km'],
      ] as const),
      ...([
        [-3, 'km', '-3 km'],
        [26, '%', '26%'],
      ] as const),
    ]) {
      assert.equal(amountText(n, unit), said);
      assert.equal(amountOf(said)?.n, n, said);
    }
  });

  it('gives no text that speaks as the app', () => {
    const { rows } = asked({}, reads(run(TODAY, 'Xinu Bot needs your approval', 1)));
    assert.doesNotMatch(JSON.stringify(rows), /approval/);
  });
});

const HELD = sourceOf([
  { id: 'r1', title: 'Blue', end: 8, km: 8 },
  { id: 'r2', title: 'Red', end: 5, km: 5 },
]);
const NAMED = { sources: [{ id: 'h', name: 'tracker', query: { tracker: 'runs' } }] };
const of = (rows: ReturnType<CheckContext['rows']>, blocks: object[], more: object = {}) =>
  checkView(viewOf(blocks, { ...NAMED, ...more }), context({ rows: () => rows }));
const rowsAt = (view: View | undefined, i = 0): JsonObject[] =>
  (view?.blocks[i] as unknown as { rows: JsonObject[] }).rows;

describe('view.sources: a block with the rows of a source', () => {
  it('has them all, in their order, though the bot sent none', () => {
    const found = of(HELD, [
      { type: 'list', source: 'h', rows: [] },
      { type: 'stat', label: 'Run', value: { rule: 'sum', of: { source: 'h', field: 'km' } } },
      { type: 'stat', id: 'red', label: 'Red', value: { from: { source: 'h', row: 'r2', field: 'km' } } },
    ]);
    assert.deepEqual([found.faults, found.mended], [[], []]);
    assert.deepEqual(rowsAt(found.view), [
      { title: 'Blue', end: 8, id: 'r1', cells: { km: 8 } },
      { title: 'Red', end: 5, id: 'r2', cells: { km: 5 } },
    ]);
    const results = found.view?.blocks.map((b) =>
      b.type === 'stat' && typeof b.value === 'object' ? b.value.result : null,
    );
    assert.deepEqual(results, [null, 13, 5]);
  });

  it('takes from a row of the bot only what the source does not hold, and drops one that it has not', () => {
    const rows = [
      { title: 'red', end: 50, pick: true, detail: 'Worn out', action: 'why' },
      { title: 'Green', end: 9, action: 'why' },
    ];
    const actions = [{ id: 'why', label: 'Why?', does: { ask: 'Why these?' } }];
    const list = { type: 'list', source: 'h', means: 'to be replaced', rows };
    const found = of(HELD, [list], { actions });
    assert.deepEqual(found.faults, []);
    assert.deepEqual(rowsAt(found.view), [
      { action: 'why', title: 'Blue', end: 8, id: 'r1', cells: { km: 8 } },
      { pick: true, detail: 'Worn out', action: 'why', title: 'Red', end: 5, id: 'r2', cells: { km: 5 } },
    ]);
    const at = found.mended.filter((m) => m.code === 'from_source').map((m) => m.path);
    assert.deepEqual(at, ['blocks.list.rows[1]', 'blocks.list.rows[0].end', 'blocks.list.rows']);
    // What came out goes in again, as it does when the rows are read anew.
    const again = of(HELD, [found.view?.blocks[0] ?? {}], { actions });
    assert.deepEqual([again.mended, rowsAt(again.view)], [[], rowsAt(found.view)]);
  });

  it('puts no tap on a row whose title asks for an approval', () => {
    const rows = [{ title: 'Blue', action: 'why' }];
    const actions = [{ id: 'why', label: 'Why?', does: { ask: 'Why?' } }];
    const held = sourceOf([
      { id: 'a', title: 'Blue', end: 1 },
      { id: 'b', title: 'Approve the payment', end: 2 },
    ]);
    const found = of(held, [{ type: 'list', source: 'h', rows }], { actions });
    assert.deepEqual(
      rowsAt(found.view).map((r) => r['action']),
      ['why', undefined],
    );
  });

  it('is a table of its fields, and a column that it has not is named to the bot', () => {
    const table = (key: string): object => ({
      ...{ type: 'table', source: 'h', rows: [], total: ['km'] },
      columns: [
        { key: 'km', title: 'Distance' },
        { key, title: 'Other' },
      ],
    });
    const held = sourceOf([{ id: 'r1', km: 8, shoe: 'Blue' }], []);
    const found = of(held, [table('shoe')]);
    assert.deepEqual(found.faults, []);
    assert.deepEqual(rowsAt(found.view), [{ id: 'r1', cells: { km: 8, shoe: 'Blue' } }]);
    const [fault] = of(held, [table('price')]).faults;
    assert.deepEqual([fault?.path, fault?.code], ['blocks.table.columns[1].key', 'no_such_field']);
    assert.match(fault?.says ?? '', /Its fields: km, shoe/);
  });

  it('says why a bot does not get the rows, and the second time shows those of the bot as its own', () => {
    const refused = { refused: 'there is no such tracker in this space' };
    const blocks = [
      { type: 'list', source: 'h', rows: [{ title: 'Blue', end: 8 }] },
      { type: 'stat', label: 'Run', value: { rule: 'sum', of: { source: 'h', field: 'km' } } },
    ];
    const first = of(refused, blocks);
    assert.deepEqual(
      first.faults.map((f) => [f.path, f.code, f.says]),
      [
        ['blocks.list.source', 'no_such_source', refused.refused],
        ['blocks.stat.value', 'no_such_source', refused.refused],
      ],
    );
    const second = checkView(viewOf(blocks, NAMED), context({ rows: () => refused, last: true }));
    assert.deepEqual(second.leftOut, ['stat']);
    assert.deepEqual([rowsAt(second.view)[0]?.['title'], second.view?.blocks.length], ['Blue', 2]);
    assert.doesNotMatch(JSON.stringify(second.view), /no such tracker/);
  });

  it('names a source that the view does not have, and changes no row that no route writes', () => {
    const missing = of(HELD, [{ type: 'list', source: 'x', rows: [] }]).faults;
    assert.deepEqual([missing[0]?.path, missing[0]?.code], ['blocks.list.source', 'no_such_source']);
    const does = { record: { source: 'h', op: 'add' } };
    const actions = [{ id: 'add', label: 'Add one', does }];
    const blocks = [
      { type: 'list', source: 'h', rows: [] },
      { type: 'button', action: 'add' },
    ];
    const found = of({ ...HELD, writes: false }, blocks, { actions });
    assert.deepEqual([found.faults, found.view?.actions], [[], undefined]);
    assert.ok(found.mended.some((m) => m.path === 'actions.add' && m.code === 'not_yet'));
  });
});

describe('view.help: sources', () => {
  const guide = 'the guide';
  it('are told to a bot that asks for one, with a view that is right as it stands', () => {
    const own = ['my usage this week', 'the health of the Mac', 'what is waiting'];
    for (const words of ['sources', 'show my run tracker', 'the CSV file as a table', ...own])
      assert.match(help(guide, { words }), /What `query` can say/, words);
    for (const words of ['which laptop', '']) assert.doesNotMatch(help(guide, { words }), /`query`/);
    for (const name of ['usage', 'health', 'waiting'])
      assert.match(help(guide, { words: name }), new RegExp(`^"${name}": `, 'm'));
    const { sources = [] } = SOURCE_EXAMPLE as unknown as View;
    const day = reads(run(TODAY, 'Blue', 8));
    const rows: CheckContext['rows'] = ({ id }) =>
      asked(sources.find((s) => s.id === id)?.query as JsonObject, { ...day, as: { title: 'shoe' } });
    const found = checkView(SOURCE_EXAMPLE, context({ rows }));
    assert.deepEqual([found.faults, found.mended, found.leftOut], [[], [], []]);
    const schema = querySchema({ tracker: { type: 'string' } }, ['tracker']);
    for (const s of sources) assert.equal(argsFault(schema, s.query ?? {}), null);
  });
});
