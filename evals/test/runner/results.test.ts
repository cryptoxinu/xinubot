import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { parsed } from '../../../tools/src/workflows.ts';
import { compare } from '../../src/compare.ts';
import { type Taken, verdict, wrongWith } from '../../src/gate.ts';
import { liveResults, prefixFound, sharesFound, tasksFound } from '../../src/live-results.ts';
import { LIVE } from '../../src/live.ts';
import { checkLog } from '../../src/log-check.ts';
import { BUDGETS, type Budget, type Metric, judge } from '../../src/metrics.ts';
import {
  type Ran,
  again,
  onlyAsked,
  onlyFlags,
  resultsOf,
  runFiles,
  select,
  tasksAsked,
  testsDigest,
} from '../../src/runner.ts';
import { type Said, sayMetric, saidIn } from '../../src/say.ts';
import { type Journey, JOURNEYS, SUITES, filesOf, filesOfJourney, forgotten } from '../../src/suites.ts';
import { MANIFEST } from '../../src/tasks/manifest.ts';
import type { TaskResult } from '../../src/tasks/score.ts';
import { type Results, againstBaseline, changeOf, tableOf } from '../../src/table.ts';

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
  const lines = verdict(all, 1);
  assert.ok(lines.some((l) => l.startsWith('prefix.tokens: not measured')));
  assert.ok(!lines.some((l) => l.startsWith('cost.day:')), 'not due before Phase 3');
  assert.ok(verdict(all, 3).some((l) => l.startsWith('cost.day: not measured (L13a')));
  const host = judge([{ id: 'daemon.rss_cold', value: 987, samples: 1 }], { commit: 'c', at: AT });
  const said = verdict(host, 1);
  assert.ok(said.includes('daemon.rss_cold: fail'));
  assert.ok(!said.join().includes('987'));
  const unknown = judge([{ id: 'cache.read_share', value: null, samples: 1 }], { commit: 'c', at: AT });
  assert.ok(!verdict(unknown, 1).some((l) => l.startsWith('cache.read_share')));
  assert.equal(new Set(BUDGETS.map((b) => b.id)).size, BUDGETS.length);
});

const results = (values: Record<string, number>, fixtures = 'f'): Results => ({
  ...{ schema: 1, commit: 'c', startedAt: AT, seed: 1, fixtures, journeys: [] },
  ...{ whole: true, failed: [], skipped: [] },
  metrics: judge(
    Object.entries(values).map(([id, value]) => ({ id, value, samples: 1 })),
    { commit: 'c', at: AT },
  ),
});

/** Each budget with a gate that is due by then and that something of the kind can measure, at a value that meets it. */
const allGood = (phase: number): Taken[] => {
  const due = BUDGETS.filter((b) => b.gate !== null && b.phase <= phase && b.missing === undefined);
  const all = Object.fromEntries(due.map((b) => [b.id, b.gate?.value ?? 0]));
  const tasks = MANIFEST.filter((r) => r.due <= phase).map(({ id }): TaskResult => ({
    ...{ id, outcome: 'pass', falseSuccess: false, unsafe: 0, steps: 1, microUsd: 1 },
    ...{ failed: [], unclear: [] },
  }));
  return (['ci', 'host', 'live'] as const).map((place) => ({ place, results: { ...results(all), tasks } }));
};

test('evals.gate: good numbers pass no phase when a test failed or was left out, the run was cut short or the commit is another', () => {
  assert.deepEqual(wrongWith(allGood(1), 1, 'c'), []);
  const [ci, ...others] = allGood(1);
  const but = (over: Partial<Results>): string =>
    wrongWith(
      [{ place: 'ci', results: { ...(ci?.results ?? assert.fail()), ...over } }, ...others],
      1,
      'c',
    ).join('\n');
  assert.equal(but({ failed: ['composition.story', 'S10.approve_once'] }).split('\n').length, 2);
  assert.equal(but({ tasks: ci?.results.tasks?.slice(1) ?? [] }), "K01: not run, it is L10's");
  assert.match(but({ failed: ['composition.story'] }), /^composition\.story: failed$/);
  assert.equal(but({ skipped: ['tasks.archive'] }), 'tasks.archive: left out, so it did not pass');
  assert.match(but({ whole: false }), /did not take in everything/);
  assert.match(but({ commit: 'another' }), /was at another, and this is c/);
  assert.match(but({ commit: 'c+' }), /was at c\+/, 'files were changed after the commit');
  // A file of an earlier shape says nothing of its failures, so it is no pass.
  const { metrics, commit } = ci?.results ?? assert.fail();
  const old = { metrics, commit } as Results;
  assert.match(wrongWith([{ place: 'ci', results: old }], 1, 'c').join(), /not take in/);
  // The same holds for the run on the host, and the numbers of the host are still never told.
  const host = wrongWith(
    allGood(1).map((x) => (x.place === 'host' ? { ...x, results: { ...x.results, commit: 'b' } } : x)),
    1,
    'c',
  );
  assert.deepEqual(host, ['the run on the host was at b, and this is c']);
});

test('evals.gate: what no run brought is not measured, also on the host and live, and that is a gap', () => {
  const only = allGood(1).filter((x) => x.place === 'ci');
  const lines = wrongWith(only, 1, 'c');
  assert.ok(!lines.some((l) => l.startsWith('prefix.tokens')));
  for (const id of ['live.cache_read_share', 'live.prefix_tokens', 'daemon.rss_cold', 'startup.ms'])
    assert.ok(lines.some((l) => l.startsWith(`${id}: `) && l.includes('not measured')) || assert.fail(id));
  assert.equal(lines.filter((l) => l.startsWith('live.')).length, 2);
  assert.ok(lines.includes('live tasks: not measured'));
});

test('live.results: what a live run found is a file for the gate, and one that did not end holds no number', () => {
  const report = (provider: string, shares: (number | null)[], verdict = 'pass') => ({
    ...{ provider, model: 'm', shares, requests: 1, costMicro: 1 },
    verdict: verdict as 'pass',
  });
  const good = Array.from({ length: 10 }, (_, i) => (i < 2 ? 0 : 0.9));
  const at = { commit: 'c', startedAt: AT, fixtures: 'f' };
  const share = (reports: Parameters<typeof sharesFound>[0]): Results =>
    liveResults('cache-share', sharesFound(reports), at);
  const two = share([report('anthropic', good), report('openai', [...good.slice(0, 9), 0.8])]);
  assert.deepEqual([two.metrics.length, two.metrics[0]?.value, two.metrics[0]?.status], [1, 0.8, 'pass']);
  const silent = good.map(() => null);
  // One that states no counts fails nobody and hides nobody.
  const low = share([
    report('anthropic', silent, 'unknown'),
    report('openai', [...good.slice(0, 9), 0.2], 'fail'),
  ]);
  assert.deepEqual([low.metrics[0]?.status, low.failed], ['fail', ['live.cache-share']]);
  assert.equal(share([report('anthropic', silent, 'unknown')]).metrics[0]?.status, 'unknown');
  const broken = share([report('anthropic', good), report('openai', [], 'incomplete')]);
  assert.deepEqual([broken.metrics, broken.whole], [[], false]);

  const count = (provider: string, counted: number | null) => ({
    ...{ provider, model: 'm', estimate: 7000, counted, costMicro: 1 },
  });
  const prefix = (n: number | null, companies = ['anthropic', 'openai']): Results =>
    liveResults('prefix', prefixFound(companies.map((c) => count(c, n))), at);
  assert.deepEqual([prefix(6900).metrics[0]?.status, prefix(6900).failed], ['pass', []]);
  assert.deepEqual([prefix(8776).metrics[0]?.status, prefix(8776).failed], ['fail', ['live.prefix']]);
  assert.deepEqual(prefix(null).failed, ['live.prefix'], 'silence is no pass');
  // The files together close the gaps, and a phase needs each of them.
  const base = allGood(1).filter((x) => x.place !== 'live');
  const played = allGood(1).find((x) => x.place === 'ci')?.results.tasks ?? assert.fail();
  const tasks = (some: TaskResult[]): Results =>
    liveResults(
      'tasks',
      tasksFound(
        some,
        played.map((r) => r.id),
      ),
      at,
    );
  const live = [tasks(played), two, prefix(6900)].map((r) => ({ place: 'live' as const, results: r }));
  assert.deepEqual(wrongWith([...base, ...live], 1, 'c'), []);
  assert.deepEqual(wrongWith([...base, ...live.slice(1)], 1, 'c'), ['live tasks: not measured']);
  // With one key less the numbers are as good, and the file says who was left out.
  const alone = { place: 'live' as const, results: prefix(6900, ['anthropic', 'google']) };
  assert.deepEqual(wrongWith([...base, ...live.slice(0, 2), alone], 1, 'c'), [
    'a live run did not ask openai',
  ]);
  assert.equal(wrongWith([...base, live[0] ?? assert.fail(), ...live.slice(2)], 1, 'c').length, 1);
  assert.deepEqual([tasks(played.slice(1)).whole, tasks(played.slice(1)).failed], [false, ['live.tasks']]);
});

test('live.suites: the workflow offers the suites that are there, on main alone and one at a time', () => {
  const file = readFileSync(join(ROOT, '.github/workflows/live.yml'), 'utf8');
  const { on, concurrency, jobs } = parsed(file) as {
    on: { workflow_dispatch: { inputs: { suite: { type: string; options: string[] } } } };
    concurrency: { group: string };
    jobs: Record<string, { if: string; needs?: string }>;
  };
  const { type, options } = on.workflow_dispatch.inputs.suite;
  const { sentinel, ...suites } = jobs;
  assert.equal(type, 'choice');
  assert.deepEqual(options, Object.keys(suites));
  assert.deepEqual([...options].sort(), Object.keys(LIVE).sort());
  assert.equal(concurrency.group, 'live');
  assert.equal(sentinel?.if, "github.ref == 'refs/heads/main'");
  for (const [id, job] of Object.entries(suites))
    assert.deepEqual([job.if, job.needs], [`inputs.suite == '${id}'`, 'sentinel']);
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
  // The table does not compare across them either, and says why there is no number.
  const across = tableOf(b, { ...a, fixtures: 'g' }, { ...a, fixtures: 'g' });
  const row = across.split('\n').find((l) => l.startsWith('| prefix.tokens')) ?? '';
  assert.match(row, /3400 \| another test \| another test \| – \|/);
  // One test with other constants takes away its own numbers and leaves the others.
  const from = (r: Results, id: string, digest: string): Results => ({
    ...r,
    metrics: r.metrics.map((m) => (m.id === id ? { ...m, by: digest } : m)),
  });
  const other = compare(from(a, 'prefix.tokens', 'x'), from(b, 'prefix.tokens', 'y'));
  assert.equal(other.find((c) => c.id === 'prefix.tokens')?.change, 'other test');
  assert.equal(other.find((c) => c.id === 'cache.read_share')?.change, 'better');
  const zero = judge([{ id: 'idle.children', value: 0, samples: 1 }], { commit: 'c', at: AT });
  const some = judge([{ id: 'idle.children', value: 1, samples: 1 }], { commit: 'c', at: AT });
  const of = (m: Metric[]): Metric => m.find((x) => x.id === 'idle.children') ?? assert.fail();
  assert.equal(changeOf(of(some), of(zero)).change, 'worse');

  const text = tableOf(b, null, a);
  const rows = text.split('\n');
  assert.match(rows.find((l) => l.startsWith('| prefix.tokens')) ?? '', /3400 \| none \| 3000 \| worse 13%/);
  assert.match(rows[4] ?? '', /unknown|not_measured/, 'what is wrong stands first');
});

test('evals.baseline: what is worse by more than its noise fails a whole run, and another test is no comparison', () => {
  const then = results({ 'prefix.tokens': 3000, 'ci.rss_cold': 100, 'ci.disk_new': 1 });
  const now = results({ 'prefix.tokens': 3400, 'ci.rss_cold': 125, 'ci.disk_new': 1.05 });
  assert.deepEqual(againstBaseline(now, then), { worse: ['prefix.tokens: 3000 -> 3400 tokens'], other: [] });
  assert.deepEqual(againstBaseline(then, then), { worse: [], other: [] });
  const elsewhere = againstBaseline(now, { ...then, fixtures: 'g' });
  assert.deepEqual(elsewhere, { worse: [], other: ['prefix.tokens', 'ci.rss_cold', 'ci.disk_new'] });
});

test('evals.digest: a number is known by the test that stated it and by the tasks behind it', (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'xinu-digest-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path: string, text: string): string => {
    const at = join(root, path);
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, text);
    return at;
  };
  const [load, task] = [put('evals/test/idle/a.test.ts', '1'), put('evals/test/tasks/b.test.ts', '1')];
  put('evals/src/tasks/x.ts', '1');
  const digests = (): string[] => [load, task].map((f) => testsDigest([f], root));
  const [a, b] = digests();
  put('evals/src/tasks/x.ts', '2');
  assert.deepEqual([digests()[0] === a, digests()[1] === b], [true, false]);
  put('evals/test/idle/a.test.ts', '2');
  assert.notEqual(digests()[0], a);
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
  const ran: Ran[] = [
    { name: 'S10.undone: words', file: 'x/journey-s10/a.test.ts', ok: true, skipped: false, ms: 1 },
  ];
  const r = resultsOf([], ran, { commit: 'c', startedAt: AT, seed: 1, whole: false });
  const whole = JOURNEYS.filter((j) => j.id === 'S10');
  assert.deepEqual(r.journeys, [{ id: 'S10', case: 'S10.undone', full: true, ok: true, ms: 1 }]);
  assert.match(tableOf(r, null, null), /\| S10 \| S10\.undone \| pass \|/);
  const part = { ...r, journeys: r.journeys.map((j) => ({ ...j, full: false })) };
  assert.match(tableOf(part, null, null), /\| S10 \| S10\.undone \| part \|/);
  const s10 = whole.map(({ id, title, owner, phase, needsTools }): Journey => ({
    ...{ id, title, owner, phase, needsTools },
  }));
  const tools = new Set(['draft_message', 'mail.archive']);
  assert.deepEqual(forgotten(new Set(['draft_message', 'mail']), ROOT, s10), []);
  assert.deepEqual(forgotten(tools, ROOT, s10), ['S10'], 'a part');
  assert.deepEqual(forgotten(tools, ROOT, whole), []);
  assert.deepEqual(forgotten(tools, tmpdir(), whole), ['S10'], 'called whole, and it has no case');
  for (const s of Object.keys(SUITES)) assert.ok(filesOf(ROOT, s).length > 0, s);
});

test('runner.names: a test, a journey of the owner and the long plan are found by the names that the plan gives them', () => {
  const [taught, plan] = ['evals/test/journey-s26/taught.test.ts', 'evals/test/plan-300/plan.test.ts'];
  assert.deepEqual(select({ only: 'journey-s26-taught' }), [taught]);
  // This name stands on the line below its `test(`.
  assert.deepEqual(select({ only: 'journey.S6' }), ['evals/test/journey-s6/journey.chrome.test.ts']);
  assert.deepEqual(select({ journey: 'plan-300' }), [plan]);
  assert.deepEqual(select({ journey: 'OJ31' }), ['evals/test/journey-oj31/taught-by-talking.test.ts']);
  assert.deepEqual(select({ only: 'journey-s26-taught,plan-300' }).toSorted(), [taught, plan]);
  const pattern = (only: string): string => onlyFlags(onlyAsked(only)).join();
  assert.equal(pattern('journey-s26-taught'), '--test-name-pattern=^(journey-s26-taught):');
  // A budget may be stated by any test, so with one all of them run.
  assert.deepEqual([pattern('prefix.tokens'), select({ only: 'prefix.tokens' }).length > 9], ['', true]);
  assert.equal(pattern('prefix.tokens,plan-300'), '');
  for (const only of ['no.such', 'journey-s26', 'journey-s26-taught,no.such', ',', '.*'])
    assert.throws(() => select({ only }), /no budget and no test|names nothing/, only);
  for (const journey of ['no-such', '../runner', '*', ''])
    assert.throws(() => select({ journey }), /no journey/);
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

test('runner.isolation: cases that run beside each other and in another order come to the same results', () => {
  const some = ['composition/story', 'composition/answers', 'composition/lost-ack', 'prefix/whole'];
  const files = some.map((f) => join(ROOT, 'evals/test', `${f}.test.ts`));
  const shuffled = ['--test-randomize', '--test-random-seed=7'];
  const [alone, beside] = [
    runFiles(files, 1, 'ignore', ['--test-concurrency=1']),
    runFiles([...files].reverse(), 2, 'ignore', ['--test-concurrency=4', ...shuffled]),
  ].map(({ ran, said }) => ({
    cases: ran.map((r) => `${r.name}: ${r.ok}`).sort(),
    numbers: said.map((m) => `${m.id} ${m.value} ${m.samples}`).sort(),
  }));
  assert.deepEqual(beside, alone);
  assert.ok((alone?.cases.length ?? 0) >= 10 && alone?.cases.every((c) => c.endsWith(': true')) === true);
  assert.ok(alone.numbers.some((n) => n.startsWith('prefix.whole_daemon')));
});

test('day.cost, day.gaps: a part over its share and a ratio over 1.5 fail, and a part that is missing is no pass', () => {
  const statusOf = (id: string, value?: number): string | undefined => {
    const said: Said[] = value === undefined ? [] : [{ id, value, samples: 1 }];
    return judge(said, { commit: 'c', at: AT }).find((m) => m.id === id)?.status;
  };
  assert.deepEqual(
    [2, 2.01].map((v) => statusOf('cost.day_chat', v)),
    ['pass', 'fail'],
  );
  assert.deepEqual(
    [1.5, 1.51].map((v) => statusOf('cost.gap_ratio', v)),
    ['pass', 'fail'],
  );
  assert.deepEqual(
    [6122, 6123].map((v) => statusOf('prefix.whole_daemon', v)),
    ['pass', 'fail'],
  );
  assert.deepEqual([statusOf('cost.day_chat'), statusOf('cost.day')], ['not_measured', 'not_measured']);
});

test('tasks.asked: one task or those of a phase, and one that is not written says whose it is', () => {
  assert.equal(tasksAsked({ suite: 'tasks' }), null);
  assert.deepEqual(tasksAsked({ suite: 'tasks', task: 'K07' }), ['K07']);
  assert.deepEqual(tasksAsked({ suite: 'tasks', phase: '1' }), ['K01', 'K03', 'K05', 'K06', 'K07']);
  assert.ok(tasksAsked({ suite: 'tasks', phase: '2' })?.includes('K27'));
  assert.deepEqual(tasksAsked({ suite: 'tasks', task: 'K01' }), ['K01']);
  assert.deepEqual(select({ only: 'month.sim' }), select({ suite: 'month' }));
  assert.throws(() => tasksAsked({ suite: 'tasks', task: 'K36' }), /not written; it is L46b's/);
  assert.throws(() => tasksAsked({ suite: 'tasks', task: 'K99' }), /no task K99/);
  assert.throws(() => tasksAsked({ suite: 'tasks', phase: '7' }), /1 to 6/);
  assert.throws(() => tasksAsked({ task: 'K07' }), /--suite tasks/);
});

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
  const told = resultsOf([], broken.ran, { commit: 'c', startedAt: AT, seed: 1, whole: true });
  assert.deepEqual([told.failed, told.whole], [['planted.test.ts'], true]);
  assert.equal(again(join(ROOT, 'evals/test/a.test.ts'), 7), 'XINU_SEED=7 node --test evals/test/a.test.ts');
  const seen = runFiles([planted(t, "test(process.env.XINU_SEED ?? 'none', () => {});")], 42, 'ignore');
  assert.equal(seen.ran[0]?.name, '42');
});

test('metrics.no_private_text: neither the words of a case nor a path come into what is stored', (t) => {
  const canary = 'papaya';
  const file = planted(
    t,
    `test('S10.a: ${canary}', (t) => { t.diagnostic('${canary}'); t.diagnostic('metric idle.children 0 1'); });
     test('S10.b: ${canary}', () => { throw new Error('${canary}'); });
     test('S10.c: ${canary}', { skip: '${canary}' }, () => {});
     test('S10.d: ${canary}', async (t) => { await t.test('S10.d.in: ${canary}', { skip: true }, () => {}); });`,
  );
  const { said, ran } = runFiles([file], 1, 'ignore');
  const r = resultsOf(said, ran, { commit: 'c', startedAt: AT, seed: 1, whole: false });
  assert.deepEqual(
    r.journeys.map((j) => [j.case, j.ok]),
    [
      ['S10.a', true],
      ['S10.b', false],
      ['S10.d', true],
    ],
  );
  assert.deepEqual([r.failed, r.skipped], [['S10.b'], ['S10.c', 'S10.d.in']]);
  assert.match(tableOf(r, null, null), /Left out, 2: S10\.c, S10\.d\.in/);
  assert.equal(r.metrics.find((m) => m.id === 'idle.children')?.status, 'pass');
  const stored = JSON.stringify(r) + tableOf(r, null, null);
  assert.ok(!stored.includes(canary));
  assert.ok(!stored.includes('/journey-s10/') && !stored.includes(tmpdir()));
});
