import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { compare } from '../../src/compare.ts';
import { verdict } from '../../src/gate.ts';
import { checkLog } from '../../src/log-check.ts';
import { BUDGETS, type Budget, type Metric, judge } from '../../src/metrics.ts';
import { resultsOf, runFiles, select } from '../../src/runner.ts';
import { sayMetric, saidIn } from '../../src/say.ts';
import { type Journey, JOURNEYS, SUITES, filesOf, filesOfJourney, forgotten } from '../../src/suites.ts';
import { type Results, changeOf, tableOf } from '../../src/table.ts';

const AT = '2027-01-15T03:00:00.000Z';
const ROOT = join(import.meta.dirname, '../../..');
const one = (over: Partial<Budget> = {}): Budget => ({
  ...{ id: 'a.b', unit: 'count', gate: { op: '<=', value: 3 }, place: 'ci', phase: 1 },
  ...over,
});
const only = (said: Parameters<typeof judge>[0], b = one()): Metric | undefined =>
  judge(said, { commit: 'c', at: AT, budgets: [b] })[0];

test('metrics.honest: what was not taken is not measured, silence is unknown, and neither is a number or a pass', () => {
  const none = only([]);
  assert.deepEqual([none?.value, none?.status, none?.samples], [null, 'not_measured', 0]);
  assert.ok(none?.reason);
  const silent = only([
    { id: 'a.b', value: 1, samples: 1 },
    { id: 'a.b', value: null, samples: 1 },
  ]);
  assert.deepEqual([silent?.value, silent?.status], [null, 'unknown']);
  const status = (n: number, b = one()): string | undefined =>
    only([{ id: 'a.b', value: n, samples: 1 }], b)?.status;
  assert.deepEqual([status(3), status(4), status(99, one({ gate: null }))], ['pass', 'fail', 'watch']);
  // Of two numbers the worse one counts, whichever way the gate looks.
  const two = [2, 9].map((value) => ({ id: 'a.b', value, samples: 1 }));
  assert.equal(only(two)?.value, 9);
  assert.equal(only(two, one({ gate: { op: '>=', value: 1 } }))?.value, 2);
  assert.throws(() => only([{ id: 'no.such', value: 1, samples: 1 }]), /no budget/);
});

test('metrics.honest: a line that is not a number is none', (t: TestContext) => {
  const lines: string[] = [];
  const to = { diagnostic: (m: string) => void lines.push(m) };
  sayMetric(to, 'a.b', 1.5, 3);
  sayMetric(to, 'a.b', 'unknown');
  assert.deepEqual(lines.map(saidIn), [
    { id: 'a.b', value: 1.5, samples: 3 },
    { id: 'a.b', value: null, samples: 1 },
  ]);
  for (const no of [
    'metric a.b NaN 1',
    'metric a.b  1',
    'metric a.b',
    'other a.b 1 1',
    'metric A 1 1',
    '7 kills',
  ])
    assert.equal(saidIn(no), null, no);
  t.diagnostic('a line of words');
});

test('evals.gate: a gap that is due refuses the phase, and the host says pass or fail and never its number', () => {
  const all = judge([], { commit: 'c', at: AT });
  const lines = verdict(all, 1, ['ci', 'host']);
  assert.ok(lines.some((l) => l.startsWith('prefix.tokens: not measured')));
  assert.ok(!lines.some((l) => l.startsWith('cost.day:')), 'not due before Phase 3');
  assert.ok(verdict(all, 3, ['ci']).some((l) => l.startsWith('cost.day: not measured (L13a')));
  const host = judge([{ id: 'daemon.rss_cold', value: 987, samples: 1 }], { commit: 'c', at: AT });
  const said = verdict(host, 1, ['host']);
  assert.ok(said.includes('daemon.rss_cold: fail'));
  assert.ok(!said.join().includes('987'));
  const unknown = judge([{ id: 'cache.read_share', value: null, samples: 1 }], { commit: 'c', at: AT });
  assert.ok(!verdict(unknown, 1, ['ci']).some((l) => l.startsWith('cache.read_share')));
  assert.equal(new Set(BUDGETS.map((b) => b.id)).size, BUDGETS.length);
});

const results = (values: Record<string, number>, fixtures = 'f'): Results => ({
  ...{ schema: 1, commit: 'c', startedAt: AT, seed: 1, fixtures, journeys: [] },
  metrics: judge(
    Object.entries(values).map(([id, value]) => ({ id, value, samples: 1 })),
    { commit: 'c', at: AT },
  ),
});

test('compare.table: better, worse, the same, missing, and never across other fixtures', () => {
  const a = results({ 'prefix.tokens': 3000, 'cache.read_share': 0.8, 'ci.rss_cold': 100, 'ci.disk_new': 1 });
  const b = results({ 'prefix.tokens': 3400, 'cache.read_share': 0.95, 'ci.rss_cold': 120 });
  const by = Object.fromEntries(compare(a, b).map((c) => [c.id, c.change]));
  assert.deepEqual(by, {
    'prefix.tokens': 'worse',
    'cache.read_share': 'better',
    // Memory of a shared machine swings, so a fifth more says nothing.
    'ci.rss_cold': 'same',
    'ci.disk_new': 'missing',
  });
  assert.throws(() => compare(a, { ...b, fixtures: 'g' }), /different fixtures/);
  const zero = judge([{ id: 'idle.children', value: 0, samples: 1 }], { commit: 'c', at: AT });
  const some = judge([{ id: 'idle.children', value: 1, samples: 1 }], { commit: 'c', at: AT });
  const of = (m: Metric[]): Metric => m.find((x) => x.id === 'idle.children') ?? assert.fail();
  assert.equal(changeOf(of(some), of(zero)).change, 'worse');

  const text = tableOf(b, null, a);
  const rows = text.split('\n');
  assert.match(rows.find((l) => l.startsWith('| prefix.tokens')) ?? '', /3400 \| none \| 3000 \| worse 13%/);
  assert.match(rows[4] ?? '', /unknown|not_measured/, 'what is wrong stands first');
});

test('log.check: each kind of row that says too little is found', () => {
  const head = '| Date | Hypothesis | Change | Before | After | Kept |\n|---|---|---|---|---|---|\n';
  const good =
    '| 2027-01-15 | less is read | #12 | ci.rss_cold 90 MB (abcdef1) | ci.rss_cold 80 MB (abcdef2) | yes |';
  const notes = (row: string, exists = () => true): string[] =>
    checkLog(`${head}${row}\n`, exists).map((f) => f.note ?? '');
  assert.deepEqual(notes(good), []);
  assert.deepEqual(
    notes('| 2027-01-15 | x | #1 | style.a pass (abcdef1) | style.a fail (abcdef2) | no |'),
    [],
  );
  const wrong: [string, RegExp][] = [
    [good.replace('| yes |', '| |'), /field is missing/],
    [good.replace('2027-01-15', '15 January'), /date/],
    [good.replace('#12', 'a change'), /pull request/],
    [good.replace('yes', 'maybe'), /yes or no/],
    [good.replaceAll('ci.rss_cold', 'ci.nothing'), /no metric/],
    [good.replace('90 MB', '90 ms'), /not in ms/],
    [good.replace('90 MB', 'less'), /before and after are/],
    [good.replace('ci.rss_cold 90', 'ci.rss_used 90'), /two metrics/],
    [good.replaceAll('ci.rss_cold', 'daemon.rss_cold'), /pass or fail alone/],
  ];
  for (const [row, why] of wrong) assert.match(notes(row).join('; '), why, row);
  assert.match(notes(good, () => false).join(), /commit does not exist/);
  assert.equal(checkLog('no table', () => true).length, 1);
});

test('stub.rules: a stub and a part never pass, and one is forgotten once its tools are there', () => {
  for (const j of JOURNEYS) {
    const files = filesOfJourney(ROOT, j);
    if (files.length > 0) assert.deepEqual(select({ journey: j.id }), files);
    else assert.throws(() => select({ journey: j.id }), new RegExp(`owned by ${j.owner}`));
  }
  assert.ok(select({ journey: 'S10' }).length > 0);
  const ran = [
    { name: 'S10.undone: words', file: 'x/journey-s10/a.test.ts', ok: true, skipped: false, ms: 1 },
  ];
  const r = resultsOf([], ran, { commit: 'c', startedAt: AT, seed: 1, whole: false });
  assert.deepEqual(r.journeys, [{ id: 'S10', case: 'S10.undone', full: false, ok: true, ms: 1 }]);
  assert.match(tableOf(r, null, null), /\| S10 \| S10\.undone \| part \|/);
  const s10 = JOURNEYS.filter((j) => j.id === 'S10');
  const whole: Journey[] = s10.map((j) => ({ ...j, whole: true }));
  const tools = new Set(['draft_message', 'mail']);
  assert.deepEqual(forgotten(new Set(['mail']), ROOT, s10), []);
  assert.deepEqual(forgotten(tools, ROOT, s10), ['S10'], 'a part');
  assert.deepEqual(forgotten(tools, ROOT, whole), []);
  assert.deepEqual(forgotten(tools, tmpdir(), whole), ['S10'], 'called whole, and it has no case');
  for (const s of Object.keys(SUITES)) assert.ok(filesOf(ROOT, s).length > 0, s);
});

/** A folder with one file of tests. */
function planted(t: TestContext, code: string): string {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'xinu-planted-')));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  mkdirSync(join(folder, 'journey-s10'));
  const file = join(folder, 'journey-s10', 'planted.test.ts');
  writeFileSync(file, `import { test } from 'node:test';\n${code}`);
  return file;
}

test('cleanup: what a case leaves behind, and a file that breaks, are failures', (t) => {
  const leaves = planted(
    t,
    `import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os';
     test('a', () => { mkdtempSync(tmpdir() + '/left-'); });`,
  );
  const { ran } = runFiles([leaves], 1, 'ignore');
  assert.deepEqual(
    ran.map((r) => [r.name, r.ok]),
    [
      ['a', true],
      ['cleanup', false],
    ],
  );
  const broken = runFiles([planted(t, 'throw new Error("no");')], 1, 'ignore');
  assert.ok(broken.ran.some((r) => !r.ok));
  const seen = runFiles([planted(t, "test(process.env.XINU_SEED ?? 'none', () => {});")], 42, 'ignore');
  assert.equal(seen.ran[0]?.name, '42');
});

test('metrics.no_private_text: neither the words of a case nor a path come into what is stored', (t) => {
  const canary = 'papaya';
  const file = planted(
    t,
    `test('S10.a: ${canary}', (t) => { t.diagnostic('${canary}'); t.diagnostic('metric idle.children 0 1'); });
     test('S10.b: ${canary}', () => { throw new Error('${canary}'); });`,
  );
  const { said, ran } = runFiles([file], 1, 'ignore');
  const r = resultsOf(said, ran, { commit: 'c', startedAt: AT, seed: 1, whole: false });
  assert.deepEqual(
    r.journeys.map((j) => [j.case, j.ok]),
    [
      ['S10.a', true],
      ['S10.b', false],
    ],
  );
  assert.equal(r.metrics.find((m) => m.id === 'idle.children')?.status, 'pass');
  const stored = JSON.stringify(r) + tableOf(r, null, null);
  assert.ok(!stored.includes(canary));
  assert.ok(!stored.includes('/journey-s10/') && !stored.includes(tmpdir()));
});
