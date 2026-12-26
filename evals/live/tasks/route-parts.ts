import { createHash } from 'node:crypto';
import { PROVIDERS } from '../models/providers.ts';
import { type RouteReport, type Routed, notAsked } from './route.ts';

/** The file that a run of `task-routes` leaves, for `route.sum.ts`. It holds counts, and no sentence. */
export const KEPT = 'routes.json';
/** One start of the suite: which of how many parts it asked, of which set, at which commit. */
export interface RouteRun {
  commit: string;
  set: string;
  part: string;
  reports: RouteReport[];
}

const MOST_PARTS = 20;
/** `2/3`: the second of three parts. */
export function readPart(text: string): { at: number; of: number } {
  const [, a = '', b = ''] = /^(\d{1,2})\/(\d{1,2})$/.exec(text) ?? [];
  const [at, of] = [Number(a), Number(b)];
  if (at < 1 || of < at || of > MOST_PARTS)
    throw new Error(`a part is written like 1/2, with at most ${MOST_PARTS} parts: ${text}`);
  return { at, of };
}
/** Every n-th sentence, so that each part has something of each set and home. */
export function partOf<S>(sentences: readonly S[], text: string): S[] {
  const { at, of } = readPart(text);
  return sentences.filter((_, i) => i % of === at - 1);
}
/** Parts add up only when they were cut from the same sentences. */
export const setOf = (sentences: readonly Routed[]): string =>
  createHash('sha256').update(JSON.stringify(sentences)).digest('hex').slice(0, 16);

export const runOf = (o: Omit<RouteRun, 'reports'>, reports: readonly RouteReport[]): RouteRun => ({
  ...o,
  reports: reports.map((r) => ({ ...r, wrong: [] })),
});

const COUNTS = ['asked', 'right', 'all', 'byCode', 'sureAndWrong', 'taken', 'costMicro'] as const;
/** A run as its file has it. It throws on anything else, since a count that is missing must not add up. */
export function readRun(text: string): RouteRun {
  const run = JSON.parse(text) as Partial<RouteRun>;
  const { commit, set, part, reports } = run;
  const isWhole =
    typeof commit === 'string' &&
    typeof set === 'string' &&
    typeof part === 'string' &&
    Array.isArray(reports) &&
    reports.every((r) => typeof r.model === 'string' && COUNTS.every((c) => Number.isSafeInteger(r[c])));
  if (!isWhole) throw new Error(`a ${KEPT} is not one that the suite wrote`);
  readPart(part);
  return { commit, set, part, reports };
}

const isFinished = (r: RouteReport): boolean => r.trouble === undefined && r.asked === r.all;
/**
 * One part of one provider, however often it was started. A run that broke off says nothing once another came to the
 * end, and of those that did the worst counts, so nobody can repeat a part until it is good. All of them cost money.
 */
function partSum(runs: readonly RouteReport[]): RouteReport | undefined {
  const done = runs.filter(isFinished);
  const from = done.length > 0 ? done : runs;
  const [first] = from;
  if (first === undefined) return undefined;
  const most = (of: (r: RouteReport) => number): number => Math.max(...from.map(of));
  const isOneModel = done.every((r) => r.model === first.model);
  return {
    ...{ ...first, ...(isOneModel ? {} : { trouble: 'asked more than one model' }) },
    right: Math.min(...from.map((r) => r.right)),
    ...{ sureAndWrong: most((r) => r.sureAndWrong), taken: most((r) => r.taken) },
    costMicro: runs.reduce((n, r) => n + r.costMicro, 0),
  };
}

/** Adds the parts up to one report for each provider. What is missing is a trouble, and with a trouble nothing passes. */
export function addUp(runs: readonly RouteRun[]): RouteReport[] {
  if (new Set(runs.map((r) => `${r.commit} ${r.set}`)).size > 1)
    throw new Error('these runs are of more than one commit or set, so they are no one result');
  return PROVIDERS.map(({ slug }): RouteReport => {
    const own = runs.flatMap(({ part, reports }) =>
      reports.filter((r) => r.provider === slug).map((report) => ({ ...readPart(part), report })),
    );
    const fail = (trouble: string): RouteReport =>
      notAsked({
        ...{ provider: slug, model: 'none', trouble },
        costMicro: own.reduce((n, o) => n + o.report.costMicro, 0),
      });
    const [cut, ...others] = [...new Set(own.map((o) => o.of))];
    if (cut === undefined) return fail('not asked yet');
    if (others.length > 0) return fail('cut in more than one way');
    const parts = Array.from({ length: cut }, (_, i) =>
      partSum(own.filter((o) => o.at === i + 1).map((o) => o.report)),
    );
    const there = parts.filter((p) => p !== undefined);
    const missing = parts.findIndex((p) => p === undefined || !isFinished(p));
    if (missing >= 0) {
      const why = parts[missing]?.trouble;
      return fail(`part ${missing + 1}/${cut} is missing${why === undefined ? '' : `: ${why}`}`);
    }
    if (new Set(there.map((p) => p.model)).size > 1) return fail('asked more than one model');
    const sum = notAsked({
      ...{ provider: slug, model: there[0]?.model ?? 'none' },
      ...{ costMicro: 0, trouble: '' },
    });
    delete sum.trouble;
    for (const p of there) for (const c of COUNTS) sum[c] += p[c];
    return sum;
  });
}
