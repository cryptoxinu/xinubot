import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
import { labelsOf } from '../../src/systems/job.ts';
import { type Draft, type System, digestOf, readDraft } from '../../src/systems/manifest.ts';
import { readResult } from '../../src/systems/result.ts';
import { cardText } from '../../src/systems/words.ts';
import { NONE } from '../../src/tools/labels.ts';
import { PRICES, type Sample, picker, pull, runLog } from './samples.ts';

const FULL = { space: 'personal', runtime: { language: 'js' }, inputs: [] };
const draftOf = ({ manifest, files }: Sample, more: JsonObject = {}): Draft =>
  readDraft({ ...FULL, ...manifest, ...more }, files);
const why = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    if (e instanceof XinuError) return `${e.code} ${JSON.stringify(e.details)} ${e.message}`;
    throw e;
  }
  return 'taken';
};

test('system.manifest: what no build has yet is refused by its name, and never left out in silence', () => {
  const later: JsonObject = {
    ...{ uses: [{ url: 'https://example.com/' }], feeds: ['a'], reads: { trackers: ['x'] } },
    writes: { trackers: ['x'] },
  };
  for (const [field, value] of Object.entries(later))
    assert.match(
      why(() => draftOf(pull(), { [field]: value })),
      new RegExp(`^unsupported .*not_built.*${field}`),
      field,
    );
  assert.equal(
    why(() => draftOf(pull(), { uses: [], reads: { trackers: [] } })),
    'taken',
    'an empty one asks for nothing',
  );
  for (const runtime of [{ language: 'python' }, { language: 'sh' }, { language: 'js', packages: ['x'] }])
    assert.match(
      why(() => draftOf(pull(), { runtime })),
      /^unsupported .*not_built/,
    );
  const [step = {}] = pull().manifest['steps'] as JsonObject[];
  const withStep = (more: JsonObject): string =>
    why(() => draftOf(pull(), { steps: [{ ...step, ...more }] }));
  assert.match(withStep({ judge: { prompt: 'x' } }), /^unsupported .*not_built/);
  assert.match(withStep({ trigger: { kind: 'webhook', hook: 'x' } }), /^unsupported .*not_built/);
  assert.match(withStep({ run: [['sh', '-c', 'ls']] }), /a command is/);
  assert.match(withStep({ run: [['node', 'src/../../x.mjs']] }), /a command is/);
  assert.match(withStep({ run: [['node', 'src/none.mjs']] }), /there is no src\/none\.mjs/);
  assert.match(withStep({ name: 'a-b' }), /manifest/, 'a hyphen would make its automation read in two ways');
  const silent = Object.fromEntries(Object.entries(step).filter(([k]) => k !== 'expects'));
  assert.match(
    why(() => draftOf(pull(), { steps: [silent] })),
    /say in "expects"/,
  );
  assert.match(
    why(() => draftOf(pull(), { steps: [step, step] })),
    /same name/,
  );
  assert.match(
    why(() => draftOf(pull(), { inputs: ['file:///etc/passwd'] })),
    /no whole address/,
  );
  const files = pull().files;
  assert.match(
    why(() => draftOf({ ...pull(), files: { ...files, 'src/../x.mjs': '' } })),
    /no file of a system/,
  );
  assert.match(
    why(() => draftOf({ ...pull(), files: { ...files, 'src/big.txt': 'x'.repeat(65_537) } })),
    /64 KB/,
  );
});

test('system.manifest: a page names the step that draws it, and a form the page that it stands on', () => {
  const s = runLog();
  assert.equal(
    why(() => draftOf(s)),
    'taken',
  );
  const [log = {}, week = {}] = s.manifest['steps'] as JsonObject[];
  const [page = {}] = s.manifest['pages'] as JsonObject[];
  const form = { kind: 'form', page: 'log', form: 'add' };
  const wrong: [JsonObject, RegExp][] = [
    [{ pages: [{ ...page, step: 'none' }] }, /no step "none" draws log/],
    [{ pages: [page, page] }, /two pages have the same name/],
    [{ pages: [{ ...page, name: '../x' }] }, /manifest/],
    [{ steps: [{ ...log, trigger: { ...form, page: 'none' } }, week] }, /there is no page "none"/],
    [{ steps: [log, { ...week, trigger: form }] }, /two steps start by the same form/],
    [{ steps: [{ ...log, trigger: { ...form, more: 1 } }, week] }, /a form is/],
    [{ steps: [{ ...log, trigger: { kind: 'form', page: 'log' } }, week] }, /a form is/],
  ];
  for (const [more, what] of wrong)
    assert.match(
      why(() => draftOf(s, more)),
      what,
      JSON.stringify(more),
    );
});

test('system.digest: another line of code, another test or another word of the manifest is another version', () => {
  const s = pull();
  const one = digestOf(draftOf(s));
  assert.equal(
    digestOf(
      draftOf({ manifest: { ...s.manifest }, files: Object.fromEntries(Object.entries(s.files).reverse()) }),
    ),
    one,
  );
  const others = [
    draftOf(s, { purpose: 'Something else' }),
    ...['src/rules.mjs', 'tests/rules.test.mjs'].map((f) =>
      draftOf({ ...s, files: { ...s.files, [f]: `${s.files[f]}//` } }),
    ),
  ].map(digestOf);
  assert.equal(new Set([one, ...others]).size, 4);
});

const NOW = Date.UTC(2026, 0, 5, 12);
const [PULL, PICK] = [draftOf(pull()).system, draftOf(picker()).system];
const read = (system: System, r: JsonObject, step = 0): string => {
  const at = system.steps[step] ?? assert.fail();
  return why(() => readResult(JSON.stringify({ v: 1, ...r }), { system, step: at, now: NOW }));
};
const ROWS = [{ key: 'a', values: { price: 1 } }];

test('result.shapes: a result holds as a whole, or none of it is kept', () => {
  const good = {
    result: 'report',
    text: 'x',
    asOf: '2026-01-05',
    rows: ROWS,
    because: [{ field: 'a', value: 1 }],
  };
  assert.equal(read(PULL, good), 'taken');
  assert.match(
    why(() => readResult('not json', { system: PULL, step: PULL.steps[0] ?? assert.fail(), now: NOW })),
    /bad_result/,
  );
  const wrong: [JsonObject, RegExp][] = [
    [{ ...good, more: 1 }, /bad_result/],
    [{ ...good, result: 'maybe' }, /bad_result/],
    [{ ...good, text: 'x'.repeat(8001) }, /bad_result/],
    [{ result: 'report', asOf: '2026-01-05', rows: ROWS, because: good.because }, /a text or a table/],
    [{ ...good, table: { columns: ['a', 'b'], rows: [['1']] } }, /a value for each column/],
    [{ ...good, rows: [...ROWS, ...ROWS] }, /the same key/],
    [{ ...good, rows: [{ key: 'a', values: { deep: { x: 1 } } }] }, /no text and no number/],
    [{ ...good, state: 'x'.repeat(33_000) }, /32 KB/],
    [{ ...good, because: [] }, /no_reason/],
    [{ ...good, marks: [{ instrument: 'AAA', price: 1, at: 1 }] }, /no_book/],
    ...['files', 'wake'].map((k): [JsonObject, RegExp] => [{ ...good, [k]: [] }, /not_built/]),
  ];
  for (const [r, what] of wrong) assert.match(read(PULL, r), what, JSON.stringify(r).slice(0, 80));
});

test('step.expects: an old, an empty or an undated answer is a failure and never "nothing to tell"', () => {
  assert.match(read(PULL, { result: 'nothing', asOf: '2026-01-01', rows: ROWS }), /stale_result/);
  assert.match(read(PULL, { result: 'nothing', rows: ROWS }), /stale_result/);
  assert.match(read(PULL, { result: 'nothing', asOf: '2026-01-05', rows: [] }), /empty_result/);
  assert.match(read(PICK, { result: 'nothing', asOf: '2026-01-05', marks: [] }), /empty_result/);
});

test('book.words: a card with a forecast or a backtest is refused, and the line of code is not', () => {
  const marks = ['AAA', 'BBB', 'SPY'].map((instrument) => ({ instrument, price: 100, at: NOW - 1 }));
  const says = (text: string): string => read(PICK, { result: 'report', text, asOf: '2026-01-05', marks });
  for (const text of [
    'AAA will rise',
    'Expected return 8%',
    'Our price target',
    'Backtest: 12%',
    'It is guaranteed',
  ])
    assert.match(says(text), /forecast_wording/, text);
  assert.equal(says('AAA was the cheaper one at 100'), 'taken');
  assert.match(
    read(PICK, {
      result: 'report',
      text: 'x',
      asOf: '2026-01-05',
      marks: marks.map((m) => ({ ...m, at: NOW + 1 })),
    }),
    /ahead/,
  );
});

test('result.labels: what a page may have written stays marked, and it makes no link and no heading', () => {
  const version = { labels: { ...NONE }, draft: draftOf(pull()) };
  assert.equal(labelsOf(version).untrusted, true);
  const still = { ...version, draft: { ...version.draft, system: { ...version.draft.system, inputs: [] } } };
  assert.equal(labelsOf(still).untrusted, false);
  const card = cardText({
    ...{ system: PULL, step: PULL.steps[0] ?? assert.fail(), lines: [], from: ['example.com'] },
    r: {
      ...{ v: 1, result: 'report', because: [{ field: '[x](https://example.net)', value: '![p](u)' }] },
      text: '# Big\n[tap](https://example.net) <img src=x>',
      table: { columns: ['a|b'], rows: [['one\ntwo | three']] },
    },
  });
  assert.doesNotMatch(card, /(?<!\\)\[|(?<!\\)</);
  assert.match(card, /\n\\# Big/);
  assert.match(card, /\| one two \\\| three \|/);
  assert.match(card, /From example\.com\.$/);
  assert.ok(PULL.inputs.includes(PRICES));
});
