// `pnpm evals`: runs the hermetic suites and journeys, and judges the numbers that they state.
// Exit: 0 every gate that was asked for is met, 1 a gate or a check failed, 2 the run itself broke.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { parseArgs } from 'node:util';
import { ROOT, isMain } from '../../tools/src/lib.ts';
import { isMacOfGitHub, isTrialBranch, wrongSkips } from '../../tools/src/skips.ts';
import { type Budget, budgetOf, judge } from './metrics.ts';
import type { Said } from './say.ts';
import { JOURNEYS, SUITES, filesOf, filesOfJourney, isOf } from './suites.ts';
import { MANIFEST, TASKS } from './tasks/manifest.ts';
import { type TaskResult, dueAndWrong } from './tasks/score.ts';
import { type JourneyRow, type Results, againstBaseline, tableOf } from './table.ts';

export const OUT = join(ROOT, 'evals', 'out');
const BASELINE = join(ROOT, 'evals', 'baseline.json');
const ALL_MS = 60 * 60_000;
/** These measure a time, or how quiet a daemon is, so nothing runs beside them. */
const ALONE = /\/(flood|load|port|reconnect|stream)\.test\.ts$/;
/** What a result depends on beside the code: another script makes another number. */
const FIXTURES = ['daemon/test/scripts/*.json', 'evals/prices/*.json', 'evals/src/world/*.ts'];
/** What the numbers of some tests depend on beside the test itself. */
const BESIDE: readonly (readonly [test: RegExp, files: string])[] = [
  [/^evals\/test\/tasks\//, 'evals/src/tasks/*.ts'],
  [/^evals\/test\/month\//, 'evals/month/*.ts'],
];

export interface Ran {
  name: string;
  file: string;
  ok: boolean;
  skipped: boolean;
  ms: number;
  /** The reason that a skipped test gives. */
  why?: string | boolean;
}

export const git = (...args: string[]): string => {
  const { status, stdout } = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  if (status !== 0) throw new Error(`git ${args[0]} failed`);
  return stdout.trim();
};

/** The commit, with a plus when a file was changed after it: no result stands for a state that nobody can get back. */
export const commitNow = (): string =>
  `${git('rev-parse', '--short=12', 'HEAD')}${git('status', '--porcelain', '--untracked-files=no') === '' ? '' : '+'}`;

function digestOf(root: string, files: readonly string[]): string {
  const hash = createHash('sha256');
  for (const f of files) hash.update(f).update(readFileSync(join(root, f)));
  return hash.digest('hex').slice(0, 16);
}
export const fixturesDigest = (root = ROOT): string =>
  digestOf(root, FIXTURES.flatMap((p) => globSync(p, { cwd: root })).sort());
/** Of the files of tests that stated a number, with the constants in them. */
export function testsDigest(files: readonly string[], root = ROOT): string {
  const own = files.map((f) => relative(root, f));
  const beside = BESIDE.filter(([test]) => own.some((f) => test.test(f)));
  return digestOf(root, [...own, ...beside.flatMap(([, p]) => globSync(p, { cwd: root }).sort())]);
}

/** Runs the files with an empty temporary folder of their own; what is left in it is a failure. `more`: flags of Node. */
export function runFiles(
  files: readonly string[],
  seed: number,
  output: 'inherit' | 'ignore' = 'inherit',
  more: readonly string[] = [],
): { said: Said[]; ran: Ran[]; tasks: TaskResult[]; ended: boolean } {
  const scratch = mkdtempSync(join(tmpdir(), 'xinu-evals-'));
  const list = mkdtempSync(join(tmpdir(), 'xinu-evals-list-'));
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: scratch, XINU_SEED: String(seed) };
    delete env['NODE_TEST_CONTEXT'];
    let text = '';
    let ended = true;
    const run = (some: readonly string[], ...flags: string[]): void => {
      if (some.length === 0) return;
      const to = join(list, `${flags.length}.jsonl`);
      const reporters = [
        ...['--test-reporter=spec', '--test-reporter-destination=stdout'],
        `--test-reporter=${join(import.meta.dirname, 'reporter.ts')}`,
        `--test-reporter-destination=${to}`,
      ];
      const { error, status } = spawnSync(
        process.execPath,
        ['--test', ...more, ...flags, ...reporters, ...some],
        {
          ...{ cwd: ROOT, env, stdio: output, timeout: ALL_MS, killSignal: 'SIGINT' },
        },
      );
      text += readFileSync(to, 'utf8');
      if (error !== undefined || status === null) ended = false;
    };
    run(files.filter((f) => !ALONE.test(f)));
    run(
      files.filter((f) => ALONE.test(f)),
      '--test-concurrency=1',
    );
    const lines = text
      .split('\n')
      .filter((l) => l !== '')
      .map((l) => JSON.parse(l) as { metric?: Said; test?: Ran; task?: TaskResult });
    const left = globSync('*', { cwd: scratch });
    const ran = lines.flatMap((l) => (l.test === undefined ? [] : [l.test]));
    if (left.length > 0)
      ran.push({ name: 'cleanup', file: left.join(' '), ok: false, skipped: false, ms: 0 });
    const said = lines.flatMap((l) => l.metric ?? []);
    return { said, ran, tasks: lines.flatMap((l) => l.task ?? []), ended };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
    rmSync(list, { recursive: true, force: true });
  }
}

export function readResults(path: string): Results | null {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return null;
  }
  const r = JSON.parse(text) as Results;
  if (r.schema !== 1) throw new Error(`${path} has another shape`);
  return r;
}

export interface Wanted {
  journey?: string;
  suite?: string;
  only?: string;
}
/** Every file of a suite or a journey. */
const allFiles = (): string[] => [
  ...new Set([
    ...Object.keys(SUITES).flatMap((s) => filesOf(ROOT, s)),
    ...JOURNEYS.flatMap((j) => filesOfJourney(ROOT, j)),
  ]),
];
/** Whether a test of this name, up to the colon, stands in the file. A long name stands on a line of its own. */
const holdsCase = (file: string, name: string): boolean =>
  new RegExp(`(?<![\\w$])test\\(\\s*['"\`]${RegExp.escape(name)}:`).test(
    readFileSync(join(ROOT, file), 'utf8'),
  );
/** What `--only` names, with commas between: budgets by their id, and tests by their name up to the colon. */
export function onlyAsked(only: string | undefined): { budgets: string[]; cases: string[] } {
  const names = (only ?? '').split(',').filter((n) => n !== '');
  if (only !== undefined && names.length === 0) throw new Error('--only names nothing');
  const budgets = names.filter((n) => budgetOf(n) !== undefined);
  const cases = names.filter((n) => !budgets.includes(n));
  const files = cases.length === 0 ? [] : allFiles();
  for (const n of cases)
    if (!/^[\w.-]+$/.test(n) || !files.some((f) => holdsCase(f, n)))
      throw new Error(`no budget and no test ${n}`);
  return { budgets, cases };
}
/** For Node: the tests with these names and no other. Beside a budget all run, since any of them may state it. */
export const onlyFlags = ({ budgets, cases }: ReturnType<typeof onlyAsked>): string[] =>
  cases.length === 0 || budgets.length > 0
    ? []
    : [`--test-name-pattern=^(${cases.map((n) => n.replaceAll('.', '\\.')).join('|')}):`];

/** The files that the options name, and all of them without one. */
export function select(o: Wanted): string[] {
  if (o.journey !== undefined) {
    const j = JOURNEYS.find((x) => x.id === o.journey);
    // One of the owner's, or a long one that is a suite: by the name of its folder.
    if (j === undefined) {
      const name = o.journey.toLowerCase();
      const files = /^[a-z0-9-]+$/.test(name)
        ? [`journey-${name}`, name].map((f) => globSync(`evals/test/${f}/*.test.ts`, { cwd: ROOT }).sort())
        : [];
      const [found] = files.filter((f) => f.length > 0);
      if (found === undefined) throw new Error(`no journey ${o.journey}`);
      return found;
    }
    const files = filesOfJourney(ROOT, j);
    if (files.length === 0) throw new Error(`${j.id} is not built; it is owned by ${j.owner}`);
    return files;
  }
  if (o.suite !== undefined) {
    if (!Object.hasOwn(SUITES, o.suite)) throw new Error(`no suite ${o.suite}`);
    return filesOf(ROOT, o.suite);
  }
  const { budgets, cases } = onlyAsked(o.only);
  const all = allFiles();
  return cases.length === 0 || budgets.length > 0
    ? all
    : all.filter((f) => cases.some((n) => holdsCase(f, n)));
}

/** The written tasks that `--task` or `--phase` names; null when neither is given. */
export function tasksAsked(o: { suite?: string; task?: string; phase?: string }): string[] | null {
  if (o.task === undefined && o.phase === undefined) return null;
  if (o.suite !== 'tasks') throw new Error('--task and --phase go with --suite tasks');
  const { task, phase = '6' } = o;
  if (!/^[1-6]$/.test(phase)) throw new Error('a phase is 1 to 6');
  if (task !== undefined && !Object.hasOwn(TASKS, task)) {
    const row = MANIFEST.find((m) => m.id === task);
    throw new Error(row === undefined ? `no task ${task}` : `${task} is not written; it is ${row.lane}'s`);
  }
  const due = MANIFEST.filter((m) => m.due <= Number(phase) && Object.hasOwn(TASKS, m.id));
  return due.map((m) => m.id).filter((id) => task === undefined || id === task);
}

/** Of a name the part before the colon, and of a file that broke its name without the folders. */
const caseOf = ({ name }: Ran): string =>
  name.endsWith('.ts') ? basename(name) : (name.split(':')[0] ?? '');

function journeyRows(ran: readonly Ran[]): JourneyRow[] {
  return JOURNEYS.flatMap((j) => {
    const mine = ran.filter((r) => isOf(j, r.file) && !r.skipped);
    return mine.map((r) => ({
      id: j.id,
      case: caseOf(r),
      full: j.whole === true,
      ok: r.ok,
      ms: r.ms,
    }));
  });
}

/** What is stored and shown: ids, numbers, places and the commit. Of a case only the part of its name before the colon. */
export function resultsOf(
  said: readonly Said[],
  ran: readonly Ran[],
  o: {
    commit: string;
    startedAt: string;
    seed: number;
    whole: boolean;
    ended?: boolean;
    tasks?: TaskResult[];
  },
): Results {
  const { commit, startedAt, seed, whole, ended = true, tasks = [] } = o;
  const why = (b: Budget): string =>
    b.place === 'ci' ? (whole ? 'no test stated it' : 'not asked for') : `measured in "${b.place}" alone`;
  return {
    ...{ schema: 1, commit, startedAt, seed, fixtures: fixturesDigest() },
    whole: whole && ended,
    failed: ran.filter((r) => !r.ok).map(caseOf),
    skipped: ran.filter((r) => r.skipped).map(caseOf),
    metrics: judge(said, { commit, at: startedAt, why, by: (files) => testsDigest(files) }),
    journeys: journeyRows(ran),
    tasks: tasks.sort((a, b) => a.id.localeCompare(b.id)),
  };
}

/** A line for the shell that runs a file as this run did. */
export const again = (file: string, seed: number): string =>
  `XINU_SEED=${seed} node --test ${relative(ROOT, file)}`;

function main(): number {
  const { values } = parseArgs({
    options: {
      ...{ journey: { type: 'string' }, suite: { type: 'string' }, only: { type: 'string' } },
      ...{ seed: { type: 'string' }, task: { type: 'string' }, phase: { type: 'string' } },
    },
  });
  const seed = values.seed === undefined ? Date.now() % 1_000_000 : Number(values.seed);
  if (!Number.isSafeInteger(seed) || seed < 0) throw new Error('a seed is a whole number');
  const files = select(values);
  const asked = tasksAsked(values);
  const named = onlyAsked(values.only);
  const only =
    asked === null ? onlyFlags(named) : [`--test-name-pattern=^tasks\\.(${asked.join('|').toLowerCase()}):`];
  const whole = values.journey === undefined && values.suite === undefined && values.only === undefined;
  const startedAt = new Date().toISOString();
  // Before the tests: what is changed while they run was not in all of them.
  const commit = commitNow();
  const { said, ran, tasks, ended } = runFiles(files, seed, 'inherit', only);
  const results = resultsOf(said, ran, { commit, startedAt, seed, whole, ended, tasks });
  mkdirSync(OUT, { recursive: true });
  const baseline = readResults(BASELINE);
  const table = tableOf(results, readResults(join(OUT, 'previous.json')), baseline);
  writeFileSync(join(OUT, 'metrics.json'), `${JSON.stringify(results, null, 2)}\n`);
  writeFileSync(join(OUT, 'metrics.md'), table);
  console.log(`\n${table}`);
  for (const j of JOURNEYS.filter((x) => filesOfJourney(ROOT, x).length === 0))
    console.log(`${j.id}: not built, owned by ${j.owner}`);
  if (!ended || ran.every((r) => r.skipped)) {
    console.error('the run broke before its end');
    return 2;
  }
  // Of a phase each task that is due counts, also one that nobody has written.
  const isWholePhase = values.phase !== undefined && values.task === undefined;
  const absent = isWholePhase ? dueAndWrong(tasks, MANIFEST, Number(values.phase)) : [];
  for (const a of absent) console.error(a);
  const failed = ran.filter((r) => !r.ok);
  for (const r of failed) console.error(`FAILED ${r.name}; again: ${again(r.file, seed)}`);
  const wanted = results.metrics.filter((m) => named.budgets.length === 0 || named.budgets.includes(m.id));
  const missed = wanted.filter(
    (m) => m.status === 'fail' || (named.budgets.length > 0 && m.status !== 'pass'),
  );
  const unrun = named.cases.filter((n) => !ran.some((r) => !r.skipped && caseOf(r) === n));
  for (const n of unrun) console.error(`NOT RUN ${n}`);
  for (const m of missed)
    console.error(`GATE ${m.id}: ${m.value ?? m.status} (${m.gate?.op} ${m.gate?.value})`);
  // In a whole run every budget of this place that is due has a number.
  const due = whole
    ? results.metrics.filter(
        (m) => m.status === 'not_measured' && m.place === 'ci' && budgetOf(m.id)?.missing === undefined,
      )
    : [];
  for (const m of due) console.error(`NOT MEASURED ${m.id}`);
  const { worse, other } = baseline === null ? { worse: [], other: [] } : againstBaseline(results, baseline);
  for (const w of worse) console.error(`WORSE than the baseline, ${w}`);
  if (other.length > 0)
    console.log(`not held against the baseline, since their tests are others now: ${other.join(', ')}`);
  const unsaid = wrongSkips(
    ran.flatMap(({ file, name, why }) =>
      why === undefined ? [] : [{ file: relative(ROOT, file), name, why }],
    ),
    {
      mac: readFileSync(join(ROOT, '.github/workflows/mac.yml'), 'utf8'),
      ...{ isMacOfGitHub: isMacOfGitHub(), isSmallTrial: isTrialBranch(process.env['GITHUB_REF']) },
    },
  );
  for (const u of unsaid) console.error(`SKIPPED ${u}`);
  if (results.skipped.length > 0)
    console.log(`left out: ${results.skipped.length}, and none of them counts as passed`);
  return absent.length +
    failed.length +
    missed.length +
    unrun.length +
    due.length +
    worse.length +
    unsaid.length >
    0
    ? 1
    : 0;
}

if (isMain(import.meta.url)) {
  try {
    process.exitCode = main();
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 2;
  }
}
