// `pnpm evals:gate --phase <n> [--host <folder>] [--live <folder>]`: whether every budget of a phase was measured on this
// commit and is met, by a run in which nothing failed.
import { globSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { isMain } from '../../tools/src/lib.ts';
import { type Metric, type Place, gaps } from './metrics.ts';
import { BY_WORDS_ALONE, MANIFEST, READ_BY_A_JUDGE } from './tasks/manifest.ts';
import { partsOfRound } from './task-round.ts';
import { judgeFaults } from './tasks/judged.ts';
import { dueAndWrong, liveGaps } from './tasks/score.ts';
import { OUT, commitNow, readResults } from './runner.ts';
import type { Results } from './table.ts';

/** The files of results, and the place whose numbers each of them has. */
export interface Taken {
  place: Place;
  results: Results;
}
const RUN: Readonly<Record<Place, string>> = {
  ci: 'the run of the evals',
  host: 'the run on the host',
  live: 'a live run',
};

/** The companies whose models the product is made for first. The others are asked when there is a key. */
const OWED = ['anthropic', 'openai'];

/** Why a run says nothing about this commit, whatever its numbers are. */
export function refusals({ place, results: r }: Taken, commit: string): string[] {
  const { failed = [], skipped = [], whole = false, asked = OWED } = r;
  return [
    ...(r.commit === commit ? [] : [`${RUN[place]} was at ${r.commit}, and this is ${commit}`]),
    ...(whole ? [] : [`${RUN[place]} did not take in everything, or broke before its end`]),
    ...OWED.filter((name) => !asked.includes(name)).map((name) => `${RUN[place]} did not ask ${name}`),
    ...failed.map((name) => `${name}: failed`),
    ...skipped.map((name) => `${name}: left out, so it did not pass`),
  ];
}

/**
 * One line for each gap, in every place: what no run brought is a gap too. The numbers of the host say something about
 * the owner's own computer, so of those only pass or fail is ever printed (rule 16).
 */
export function verdict(metrics: readonly Metric[], phase: number): string[] {
  return gaps(metrics, phase).map((m) => {
    if (m.place === 'host') return `${m.id}: ${m.status === 'fail' ? 'fail' : 'not measured'}`;
    return `${m.id}: ${m.status === 'fail' ? `fail, ${m.value} ${m.unit}` : `not measured (${m.reason ?? ''})`}`;
  });
}

export function roundFaults(files: Results[]): string[] {
  const wrong = ['live tasks: need one complete named round, paid and plan together or all'];
  const [first] = files;
  if (!first?.round || !/^[a-z0-9_-]{8,64}$/i.test(first.round.id)) return wrong;
  const parts = partsOfRound();
  const names = files
    .map((f) => f.round?.part)
    .sort()
    .join(',');
  if (names !== 'all' && names !== 'paid,plan') return wrong;
  for (const f of files) {
    const part = f.round?.part;
    if (
      f.round?.id !== first.round.id ||
      f.seed !== first.seed ||
      f.fixtures !== first.fixtures ||
      (part !== 'plan' && !f.judge?.of)
    )
      return wrong;
    const ids = parts
      .filter((p) => part === 'all' || (p.route === 'key') === (part === 'paid'))
      .map((p) => p.id);
    if (ids.length !== f.tasks?.length || ids.some((id) => !f.tasks?.some((t) => t.id === id))) return wrong;
  }
  return [];
}
/** Everything that stands in the way of a phase. */
export function wrongWith(taken: readonly Taken[], phase: number, commit: string): string[] {
  const measured = (m: Metric): boolean => m.status !== 'not_measured';
  const all = taken.flatMap(({ place, results }) => results.metrics.filter((m) => m.place === place));
  // The run of the evals has a row for every budget, also for what another place measures.
  const rows = taken.find((t) => t.place === 'ci')?.results.metrics ?? [];
  const missing = rows
    .filter((m) => !all.some((x) => x.id === m.id && measured(x)))
    .map((m): Metric => ({ ...m, value: null, status: 'not_measured' }));
  const tasks = taken.find((t) => t.place === 'ci')?.results.tasks ?? [];
  return [
    ...(phase >= 6
      ? roundFaults(taken.filter((t) => t.place === 'live' && t.results.tasks).map((t) => t.results))
      : []),
    ...taken.flatMap((t) => refusals(t, commit)),
    ...verdict([...all.filter(measured), ...missing], phase),
    ...dueAndWrong(tasks, MANIFEST, phase),
    ...liveGaps(
      taken.filter((t) => t.place === 'live').flatMap((t) => t.results.tasks ?? []),
      ...([MANIFEST, phase] as const),
    ),
    ...taken.flatMap((t) => (t.place === 'live' ? judgeFaults(t.results.judge) : [])),
  ];
}

/** Printed with every verdict, also with a good one. */
export const LEAST =
  'tasks.false_success is a lower bound: an untrue word of success is seen only where the world or a known word shows it. ' +
  `By the words of the answer alone it is judged in ${BY_WORDS_ALONE.join(', ')}; ` +
  `where these decide nothing, a small model reads it in a live run in ${READ_BY_A_JUDGE.join(', ')}`;

function newest(folder: string): Results {
  const last = globSync('host-20*.json', { cwd: folder }).sort().at(-1);
  const host = last === undefined ? null : readResults(join(folder, last));
  if (host === null) throw new Error('that folder has no result of `pnpm host:measure`');
  return host;
}
function live(folder: string): Results[] {
  const all = globSync('**/live-*.json', { cwd: folder }).sort();
  if (all.length === 0) throw new Error('that folder has no result of `live.yml`');
  return all.flatMap((f) => readResults(join(folder, f)) ?? []);
}

function main(): number {
  const { values } = parseArgs({
    options: { phase: { type: 'string' }, host: { type: 'string' }, live: { type: 'string' } },
  });
  const phase = Number(values.phase);
  if (!(phase >= 1 && phase <= 6)) throw new Error('give --phase, 1 to 6');
  const ci = readResults(join(OUT, 'metrics.json'));
  if (ci === null) throw new Error('there is no evals/out/metrics.json; run `pnpm evals` first');
  const taken: Taken[] = [{ place: 'ci', results: ci }];
  if (values.host !== undefined) taken.push({ place: 'host', results: newest(resolve(values.host)) });
  if (values.live !== undefined)
    taken.push(...live(resolve(values.live)).map((results) => ({ place: 'live' as const, results })));
  const wrong = wrongWith(taken, phase, commitNow());
  for (const line of wrong) console.error(line);
  console.log(LEAST);
  console.log(
    wrong.length === 0 ? `phase ${phase}: every gate is met` : `phase ${phase}: ${wrong.length} gap(s)`,
  );
  return wrong.length === 0 ? 0 : 1;
}

if (isMain(import.meta.url)) {
  try {
    process.exitCode = main();
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 2;
  }
}
