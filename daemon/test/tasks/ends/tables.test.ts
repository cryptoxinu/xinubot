import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rulesAt } from '../../../src/tasks/ends/checks.ts';
import { mendedText, resultIn, tablesIn } from '../../../src/tasks/ends/tables.ts';
import type { RuleCheck, TaskJson, TaskSource } from '../../../src/tasks/schema/types.ts';

// An answer is a text with tables. Code reads their rows, holds the owner's rules against them, and changes whole rows only.

const SOURCES: TaskSource[] = [
  { id: 'kestrel', label: 'Kestrel', origin: 'https://kestrel.example', route: 'browser' },
  { id: 'wayline', label: 'Wayline', origin: 'https://www.wayline.example', route: 'browser' },
];
type Task = Pick<TaskJson, 'rules' | 'sources' | 'result'>;
const taskOf = (...checks: RuleCheck[]): Task => ({
  sources: SOURCES,
  result: { form: 'table' },
  rules: checks.map((check, i) => {
    const words = `rule ${i + 1}`;
    return { id: `r${i + 1}`, words, from: { messageId: 'msg_1', start: 0, end: words.length }, check };
  }),
});
const CHEAP: RuleCheck = { kind: 'order', by: [{ field: 'price', dir: 'asc' }] };
const NO_STOPS: RuleCheck = { kind: 'leave_out', field: 'stops', op: 'gt', value: '1' };
const lines = (...all: string[]): string => all.join('\n');
const statesAt = (text: string, task: Task): string[] =>
  rulesAt(task, { result: resultIn(text, task), sources: [], codes: new Set() }).map((r) =>
    r.by === undefined ? r.state : `${r.state}: ${r.by}`,
  );

const FLIGHTS = lines(
  'Here they are.',
  '',
  '| # | Site | Price (EUR) | Stops |',
  '|---|:---|---:|---|',
  '| 1 | [Kestrel](https://kestrel.example/f/1) | **410** | 1 |',
  '| 2 | Wayline | 290 | 2 stops |',
  '| 3 | wayline.example | 350 | nonstop |',
  '',
  'Prices as of today.',
);

test('tables: rows are read with their place and the unit of their column', () => {
  const read = resultIn(FLIGHTS, taskOf(CHEAP));
  assert.deepEqual(
    read?.rows.map((r) => [r.source, r.fields['Price'], r.fields['Stops']]),
    [
      ['kestrel', '410 EUR', '1'],
      ['wayline', '290 EUR', '2 stops'],
      ['wayline', '350 EUR', 'nonstop'],
    ],
  );
});

test('tables: rows go and move by the rules, whole, and the answer says so', () => {
  const task = taskOf(NO_STOPS, CHEAP);
  assert.deepEqual(statesAt(FLIGHTS, task), ['broken: Wayline (2 stops)', 'broken: another order']);
  const now = mendedText(FLIGHTS, task);
  assert.equal(
    now,
    lines(
      'Here they are.',
      '',
      '| # | Site | Price (EUR) | Stops |',
      '|---|:---|---:|---|',
      '| 1 | wayline.example | 350 | nonstop |',
      '| 2 | [Kestrel](https://kestrel.example/f/1) | **410** | 1 |',
      '',
      'Left out 1 row by your rule, put in order by your rule.',
      '',
      'Prices as of today.',
    ),
  );
  assert.deepEqual(statesAt(now, task), ['kept', 'kept']);
  // Once more, and nothing changes.
  assert.equal(mendedText(now, task), now);
});

test('tables: where no row is left, the line stands alone', () => {
  const text = lines('| Site | Stops |', '|---|---|', '| Kestrel | 2 |', '| Wayline | 3 |', 'That is all.');
  assert.equal(
    mendedText(text, taskOf(NO_STOPS)),
    lines('Left out 2 rows by your rule.', '', 'That is all.'),
  );
});

test('tables: a text without such a table is left as it is, and nothing in it counts as kept', () => {
  const task = taskOf(CHEAP, NO_STOPS);
  for (const text of [
    'Kestrel has the best one, for 290 EUR.',
    lines('```', '| Price | Stops |', '|---|---|', '| 3 | 2 |', '| 1 | 4 |', '```'),
    lines('| Not checked | Why |', '|---|---|', '| Wayline | blocked |', '| Kestrel | busy |'),
    lines('| Price | Stops', 'and no line under it'),
  ]) {
    assert.equal(mendedText(text, task), text);
    const none = 'not_checked: the answer has no rows that I can check';
    assert.deepEqual(statesAt(text, task), [none, none], text);
  }
});

test('tables: the whole price counts where a table has it, and one before taxes can only grow', () => {
  const task = taskOf({ kind: 'limit', field: 'price', op: 'max', value: '300 EUR' });
  const of = (head: string, cell: string): string[] =>
    statesAt(
      lines(`| Site | Price per night | ${head} |`, '|---|---|---|', `| Kestrel | 90 EUR | ${cell} |`),
      task,
    );
  assert.deepEqual(of('Total', '270 EUR'), ['kept']);
  assert.deepEqual(of('Total', '360 EUR'), ['broken: Kestrel (360 EUR)']);
  assert.match(of('Total', '270 EUR plus taxes')[0] ?? '', /^not_checked/);
  assert.match(of('Rooms', '3')[0] ?? '', /^not_checked/);
});

test('tables: a field that has to be shown is missing where one of the tables leaves it out', () => {
  const task = taskOf({ kind: 'must_show', field: 'bags' });
  const flights = lines('| Site | Price | Bags |', '|---|---|---|', '| Kestrel | 90 EUR | 1 |');
  const others = lines('| Site | Price |', '|---|---|', '| Wayline | 80 EUR |');
  assert.deepEqual(statesAt(flights, task), ['kept']);
  assert.deepEqual(statesAt(lines(flights, '', others), task), ['broken: no bags']);
  assert.deepEqual(statesAt(flights.replace('| 1 |', '| - |'), task), ['broken: no bags at Kestrel']);
});

test('tables: a field that has to be shown and is not there gets a column, which says that nobody gave it', () => {
  const task = taskOf({ kind: 'must_show', field: 'bags' }, CHEAP);
  const text = lines(
    '| Site | Price |',
    '|---|---|',
    '| Kestrel | 90 EUR |',
    '| Wayline | 80 EUR |',
    'So far.',
  );
  const now = mendedText(text, task);
  assert.equal(
    now,
    lines(
      '| Site | Price | Bags |',
      '|---|---| --- |',
      '| Wayline | 80 EUR | not given |',
      '| Kestrel | 90 EUR | not given |',
      '',
      'Added a column for bags by your rule, put in order by your rule.',
      '',
      'So far.',
    ),
  );
  // A column with nothing in it keeps no rule.
  assert.deepEqual(statesAt(now, task), ['broken: no bags at Wayline, Kestrel', 'kept']);
  assert.equal(mendedText(now, task), now);
  // Without a bar at the end, and with a row that is short of a cell.
  const bare = taskOf({ kind: 'must_show', field: 'bags' });
  assert.match(
    mendedText(lines('Site | Price', '---|---', 'Kestrel | 90 EUR', '| Wayline |'), bare),
    /^Site \| Price \| Bags\n---\|--- \| ---\nKestrel \| 90 EUR \| not given\n\| Wayline \| {2}\| not given \|\n/,
  );
  // One more cell than heads: nobody can say what would stand under the new one.
  const odd = lines('| Site | Price |', '|---|---|', '| Kestrel | 90 EUR | one |');
  assert.equal(mendedText(odd, bare), odd);
});

test('tables: a bar inside a cell divides nothing', () => {
  const [table] = tablesIn(['| Site | Note |', '|---|---|', String.raw`| Kestrel | a \| b |`]);
  assert.deepEqual(table?.rows[0]?.cells, ['Kestrel', 'a | b']);
});
