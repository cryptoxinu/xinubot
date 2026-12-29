import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PrefixReport } from '../live/prefix/count.ts';
import { passed } from '../live/prefix/count.ts';
import { type TraceReport, passedAll } from '../live/runtime/trace.ts';
import { judge } from './metrics.ts';
import { OUT, commitNow, fixturesDigest } from './runner.ts';
import type { Said } from './say.ts';
import type { Results } from './table.ts';
import { MANIFEST } from './tasks/manifest.ts';
import { type Judged, judgeFaults } from './tasks/judged.ts';
import { type TaskResult, liveFaults } from './tasks/score.ts';

/** The first turns fill the cache, so the gate counts from the third on. */
const FILLING = 2;

/** What a live suite found: its numbers, whether each provider came to the end, and whether it passed. */
export interface Found {
  said: Said[];
  whole: boolean;
  passed: boolean;
  /** The companies whose models were asked. A key that is missing leaves one out, and the numbers alone do not say so. */
  asked?: string[];
  /** Of the suite of the tasks: what came of each, what they were drawn with, and how good the judge of them is. */
  tasks?: TaskResult[];
  round?: NonNullable<Results['round']>;
  seed?: number;
  judge?: Judged;
}

/** The lowest share of each provider. One that states no counts says nothing; when none does, it is unknown. */
export function sharesFound(reports: readonly TraceReport[]): Found {
  const lowest = reports.flatMap(({ shares }) =>
    shares.every((s) => s === null) ? [] : [Math.min(...shares.slice(FILLING).map((s) => s ?? 0))],
  );
  const values = lowest.length === 0 ? [null] : lowest;
  const whole = reports.length > 0 && reports.every((r) => r.verdict !== 'incomplete');
  const said = whole ? values.map((value) => ({ id: 'live.cache_read_share', value, samples: 1 })) : [];
  return { said, whole, passed: passedAll(reports), asked: reports.map((r) => r.provider) };
}
export function prefixFound(reports: readonly PrefixReport[]): Found {
  const whole = reports.length > 0 && reports.every((r) => r.trouble === undefined);
  const said = whole ? reports.map((r) => ({ id: 'live.prefix_tokens', value: r.counted, samples: 1 })) : [];
  return { said, whole, passed: whole && reports.every(passed), asked: reports.map((r) => r.provider) };
}

/**
 * Whether a phase is met is for the gate. A run fails when a task did what none may do, when one was not played, or when the
 * judge of what an answer means reads too many of the labelled sentences wrongly.
 */
export function tasksFound(
  results: readonly TaskResult[],
  asked: readonly string[],
  { seed, round, judge: judged }: Pick<Found, 'seed' | 'judge' | 'round'> = {},
): Found {
  const whole =
    asked.length > 0 &&
    asked.length === results.length &&
    new Set(results.map((r) => r.id)).size === asked.length &&
    asked.every((id) => results.some((r) => r.id === id));
  return {
    said: [],
    whole,
    ...(round ? { round } : {}),
    passed:
      whole &&
      (!round ||
        (results.filter((r) => r.outcome === 'pass' && !r.falseSuccess).length * 59 >= 52 * asked.length &&
          (round.part === 'plan' || !!judged?.of))) &&
      liveFaults(results, MANIFEST).length === 0 &&
      judgeFaults(judged).length === 0,
    tasks: [...results],
    ...(seed === undefined ? {} : { seed }),
    ...(judged === undefined ? {} : { judge: judged }),
  };
}

export function liveResults(
  suite: string,
  found: Found,
  o: { commit: string; startedAt: string; fixtures: string },
): Results {
  const metrics = judge(found.said, { commit: o.commit, at: o.startedAt });
  return {
    ...{ schema: 1, commit: o.commit, startedAt: o.startedAt, fixtures: o.fixtures },
    // What the tasks were drawn with: `XINU_SEED` gives the same run once more. No other suite draws.
    seed: found.seed ?? 0,
    ...{ whole: found.whole, failed: found.passed ? [] : [`live.${suite}`], skipped: [], journeys: [] },
    // Two suites give two files, so each holds what it measured itself.
    metrics: metrics.filter((m) => m.status !== 'not_measured'),
    ...(found.asked === undefined ? {} : { asked: found.asked }),
    ...(found.round ? { round: found.round } : {}),
    ...(found.tasks === undefined ? {} : { tasks: found.tasks }),
    ...(found.judge === undefined ? {} : { judge: found.judge }),
  };
}
/**
 * Ids, numbers and the commit alone, for `pnpm evals:gate --live <folder>`. In one move, so that a job which ends in the
 * middle of it leaves what was there before.
 */
export function keepLive(suite: string, found: Found, startedAt: string, folder = OUT): void {
  mkdirSync(folder, { recursive: true });
  const results = liveResults(suite, found, { commit: commitNow(), startedAt, fixtures: fixturesDigest() });
  const file = join(folder, `live-${suite}.json`);
  writeFileSync(`${file}.new`, `${JSON.stringify(results, null, 2)}\n`);
  renameSync(`${file}.new`, file);
}
