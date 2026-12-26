import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { validateView } from '@xinu/proto/validators';
import { checkView } from '../../src/views/check.ts';
import { cleaned } from '../../src/views/words.ts';
import { broken } from './broken.ts';
import { wordsOn } from './planted.ts';
import { context } from './support.ts';

const one = (block: JsonObject, more: JsonObject = {}): JsonObject => ({
  title: 'A view',
  blocks: [block],
  ...more,
});
const text = (said: string): JsonObject => one({ type: 'text', text: said });
const codes = (raw: Json): [string, string][] =>
  checkView(raw, context()).faults.map((f) => [f.path, f.code]);

describe('view.schema', () => {
  const list: JsonObject = { type: 'list', id: 'jobs', rows: [{ title: 'Water the ferns' }] };

  it('refuses what is not in the schema and names the path', () => {
    const cases: [Json, string, string][] = [
      ['hello', '', 'wrong_type'],
      [[], '', 'wrong_type'],
      [{ title: 'A view' }, 'blocks', 'missing'],
      [{ title: 'A view', blocks: [] }, 'blocks', 'missing'],
      [{ blocks: [list] }, 'title', 'missing'],
      [one({ type: 'webview', id: 'a' }), 'blocks.a.type', 'unknown_kind'],
      [one({ ...list, html: '<b>x</b>' }), 'blocks.jobs.html', 'unknown_field'],
      [{ ...one(list), mood: 'dark' }, 'mood', 'unknown_field'],
      [one({ ...list, rows: [{ title: 'A', soil: 'dry' }] }), 'blocks.jobs.rows[0].soil', 'unknown_field'],
      [one({ ...list, rows: [{ detail: 'A' }] }), 'blocks.jobs.rows[0].title', 'missing'],
      [one({ ...list, rows: 'three' }), 'blocks.jobs.rows', 'wrong_type'],
      [one({ ...list, lead: 'star' }), 'blocks.jobs.lead', 'not_one_of'],
      [
        one({ ...list, rows: [{ title: 'A', cells: { a: [1] } }] }),
        'blocks.jobs.rows[0].cells.a',
        'wrong_type',
      ],
      [
        one({ type: 'media', id: 'm', kind: 'one', pictures: ['https://a.example/x.png'] }),
        'blocks.m.pictures[0].blob',
        'bad_form',
      ],
      [
        one({
          type: 'chart',
          id: 'c',
          kind: 'line',
          x: ['a'],
          series: Array.from({ length: 6 }, () => ({ name: 's', values: [1] })),
        }),
        'blocks.c.series',
        'too_many',
      ],
      [one({ type: 'stepper', id: 's', label: 'Guests', value: 2.5 }), 'blocks.s.value', 'wrong_type'],
      [one({ type: 'text', id: 't', text: '<script>alert(1)</script>' }), 'blocks.t.text', 'markup'],
    ];
    for (const [raw, path, code] of cases)
      assert.deepEqual(codes(raw), [[path, code]], JSON.stringify(raw).slice(0, 200));
  });

  it('refuses a view that is too big or too deep before it reads it', () => {
    assert.deepEqual(codes(text('a'.repeat(256 * 1024))), [['', 'too_big']]);
    let deep: Json = list;
    for (let i = 0; i < 200; i++) deep = { type: 'section', title: 's', blocks: [deep] };
    assert.deepEqual(codes(one(deep)), [['', 'too_big']]);
  });

  it('says how to put it right in one sentence', () => {
    const says = (raw: Json): string => checkView(raw, context()).faults[0]?.says ?? '';
    assert.match(says(one({ type: 'stau', id: 'a' })), /Did you mean stat\?/);
    assert.match(says(one({ type: 'list', id: 'a', rowsss: [] })), /Did you mean rows\?/);
    assert.match(says(one({ ...list, html: '<b>x</b>' })), /no word for how it looks/);
    assert.match(says(one({ type: 'stat', id: 'n', value: { rule: 'count', of: 'job' } })), /The blocks: n/);
  });

  it('reads the shorter ways of writing a view', () => {
    const raw = {
      title: 'Flat',
      blocks: [
        { type: 'text', text: '**Take the first.** It is quiet.' },
        {
          type: 'section',
          title: 'Choose',
          blocks: [{ type: 'choice', kind: 'chips', options: ['Quiet', 'Cheap'], value: 'Quiet' }],
        },
        {
          type: 'table',
          id: 'flats',
          columns: ['Flat', { key: 'rent', title: 'Rent', kind: 'money' }],
          rows: [['Mill Lane', '900'], { Flat: 'Hill Road', rent: 850 }],
        },
        { type: 'stat', id: 'low', label: 'Lowest', value: { rule: 'min', of: 'flats.rent' } },
        { type: 'left_out', id: 'mine', was: 'chart', why: 'fault', text: 'no_numbers' },
      ],
    };
    const { view, faults } = checkView(raw, context());
    assert.deepEqual(faults, []);
    assert.ok(view);
    const [first, section, choice, table, low] = view.blocks;
    assert.ok(first?.type === 'text' && first.strong === 'Take the first.' && first.text === 'It is quiet.');
    assert.ok(section?.type === 'section' && choice?.type === 'choice');
    assert.deepEqual(section.blocks, [choice.id]);
    assert.deepEqual(choice.value, ['Quiet']);
    assert.ok(table?.type === 'table' && table.rows[1]?.cells['rent'] === 850);
    assert.ok(low?.type === 'stat' && typeof low.value === 'object' && low.value.result === 850);
    assert.equal(view.blocks.length, 5);
    assert.equal(view.lead, 'low');
  });

  it('makes a text plain', () => {
    const cases: [string, string | null][] = [
      ['**Bold** and `code`', 'Bold and code'],
      ['<b>Bold</b><br>next', 'Bold\nnext'],
      ['[the page](https://a.example/b)', 'the page (https://a.example/b)'],
      ['ab\u202ecd\u200b', 'abcd'],
      ['5 < 6 and 7 > 3', '5 < 6 and 7 > 3'],
      ['snake_case_name and 2 * 3 * 4', 'snake_case_name and 2 * 3 * 4'],
      ['👩‍👧 stays', '👩‍👧 stays'],
      ['<iframe src=x>', null],
      ['<SVG onload=x>', null],
    ];
    for (const [given, want] of cases) assert.equal(cleaned(given, true), want);
  });

  it('cuts a list over its limit and says what is not there, and never what a sum stands on', () => {
    const rows = Array.from({ length: 230 }, (_, i) => ({
      title: `Part ${i}`,
      end: i,
      ...(i === 220 ? { keep: true } : {}),
    }));
    const long: JsonObject = { type: 'list', id: 'parts', unit: 'EUR', rows };
    const cut = checkView(one(long), context()).view?.blocks[0];
    assert.ok(cut?.type === 'list');
    assert.equal(cut.rows.length, 200);
    assert.ok(cut.rows.some((r) => r.title === 'Part 220'));
    assert.match(cut.more ?? '', /^30 more, from 199 to 229 EUR$/);
    const sum = { type: 'stat', id: 'sum', label: 'Spent', value: { rule: 'sum', of: 'parts.end' } };
    assert.deepEqual(codes({ title: 'A view', blocks: [long, sum] }), [['blocks.parts.rows', 'too_many']]);
  });

  it('cuts the parts over the limit, and never a row that is not checked or a warning', () => {
    const parts = (n: number, more: JsonObject = {}): JsonObject[] =>
      Array.from({ length: n }, (_, i) => ({ type: 'text', id: `t${i}`, text: `Part ${i}.`, ...more }));
    const open: JsonObject = {
      ...{ type: 'list', id: 'open', title: 'Open' },
      rows: [{ title: 'Boiler price', keep: true, state: 'not_checked' }],
    };
    const warning = { type: 'text', id: 'late', kind: 'warning', text: 'The offer ends today.' };
    for (const last of [open, warning]) {
      const found = checkView({ title: 'Long', lead: 't0', blocks: [...parts(40), last] }, context());
      assert.deepEqual(found.faults, []);
      const { blocks = [], fixed = [] } = found.view ?? {};
      assert.equal(blocks.length, 40);
      const [held, line] = blocks.slice(-2);
      assert.equal(held?.id, last['id']);
      assert.ok(line?.type === 'text' && /^2 more parts did not fit/.test(line.text));
      assert.equal(
        fixed.some((f) => f.text === 'Not checked: Boiler price.'),
        last === open,
      );
    }
    // A figure stands on another by its name: that one is not cut from under it.
    const left = { type: 'stat', id: 'left', label: 'Left', value: { rule: 'left', a: 100, b: 'spent' } };
    const spent = { type: 'stat', id: 'spent', label: 'Spent', value: 30 };
    assert.deepEqual(codes({ title: 'Long', lead: 'left', blocks: [left, ...parts(38), spent, warning] }), [
      ['blocks', 'too_many'],
    ]);
    const all = parts(41, { kind: 'warning' });
    assert.deepEqual(codes({ title: 'Long', blocks: all }), [['blocks', 'too_many']]);
  });
});

/** ST-260 at the host: whatever comes, nothing is thrown, and what is stored is a view. */
describe('view.schema on 10,000 views that are none', () => {
  for (const part of [0, 1, 2, 3]) {
    it(`part ${part + 1} of 4`, () => {
      for (let seed = part * 2500; seed < (part + 1) * 2500; seed++) {
        const raw = broken(seed);
        const first = checkView(raw, context({ rows: () => null }));
        assert.equal(first.ok, first.faults.length === 0, `seed ${seed}`);
        const { view } = first.ok ? first : checkView(raw, context({ rows: () => null, last: true }));
        assert.ok(
          view !== undefined && validateView(view),
          `seed ${seed}: ${JSON.stringify(validateView.faults)}`,
        );
        assert.ok(view.lead !== undefined && view.blocks.some((b) => b.id === view.lead), `seed ${seed}`);
        assert.doesNotMatch(wordsOn(view), /<script|<b>|\*\*|\u202e/, `seed ${seed}`);
      }
    });
  }
});
