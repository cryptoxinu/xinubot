import { WHY_NOT, type RuleRow, type RunEnd, type SourceRow } from '../plan-types.ts';
import { isSeen } from '../rules/order.ts';
import type { Reached } from '../rules/progress.ts';
import type { TaskJson, TaskStep } from '../schema/types.ts';
import { stepIds } from '../teach/keep-parts.ts';
import { missingOf, rulesAt } from './checks.ts';
import { ruleLines } from './lines.ts';
import type { Result } from './rows.ts';

/** How the run itself is over: by itself, by the owner's word, or by whatever broke it off. */
export type Over = 'well' | 'stopped' | 'broken';
export interface AtEnd {
  reached: Reached;
  /** What the owner was asked for and did not say. */
  missing: readonly string[];
  /** How the rules stood at the end of the leg before. */
  rules: readonly RuleRow[];
  /** It has worked on the task, whatever of that code can see. */
  hasWorked?: boolean;
  /** What the answer shows in rows. Null: there is none that code can read. */
  result: Result | null;
}
export interface Closing {
  sources: SourceRow[];
  rules: RuleRow[];
}

/** Every place of the task as the calls and the rows of the answer have it. */
function sourcesAt(task: TaskJson, { reached, result }: AtEnd): SourceRow[] {
  return task.sources.map((s): SourceRow => {
    const was = reached.sources.find((x) => x.id === s.id);
    const rows = (result?.rows ?? []).filter((r) => r.source === s.id).length || (was?.rows ?? 0);
    // What stands in the answer was read, by whatever way it came.
    if (rows > 0) return { id: s.id, state: 'read', rows };
    return was ?? { id: s.id, state: 'waiting', rows: 0 };
  });
}
/**
 * The checks at the end of a leg and of the run. What a leg before has checked in its rows stays, when nothing that came
 * later has rows to check it by.
 */
export function closingOf(task: TaskJson, now: AtEnd): Closing {
  const sources = sourcesAt(task, now);
  const rules = rulesAt(task, { result: now.result, sources }).map((row) => {
    const was = now.rules.find((x) => x.id === row.id);
    return now.result === null && row.state === 'not_checked' && was !== undefined ? was : row;
  });
  return { sources, rules };
}

const flat = (s: string, most = 100): string => {
  const line = s.replace(/\s+/g, ' ').trim();
  return line.length <= most ? line : `${line.slice(0, most - 1)}…`;
};
const named = (n: number, { text }: TaskStep): string => `step ${n} ("${flat(text)}")`;

/** What of the task is not there, a line each, by the record and never by what a model says of it. */
export function missingLines(task: TaskJson, now: AtEnd, { sources }: Closing): string[] {
  const ids = stepIds(task.steps);
  const steps = task.steps.flatMap((s, i) => {
    const row = now.reached.steps.find((x) => x.id === ids[i]);
    // Its place is in the answer, so it was read in another way.
    const isThere = sources.some((x) => x.id === s.source && x.rows > 0);
    if (row?.state === 'done' || (row === undefined && (!isSeen(task, s) || isThere))) return [];
    if (row?.state === 'unknown') return [`Nobody knows whether ${named(s.n, s)} was done.`];
    return [
      row?.why === undefined
        ? `No sign that ${named(s.n, s)} was done.`
        : row.isSaid === true
          ? `Not done: ${named(s.n, s)}. The bot says: ${WHY_NOT[row.why]}.`
          : `Not done: ${named(s.n, s)}, as ${WHY_NOT[row.why]}.`,
    ];
  });
  const ofSteps = new Set(task.steps.map((s) => s.source));
  // A step that code can see has its line above, which names the place.
  const isSaid = (id: string): boolean => task.steps.some((s) => s.source === id && isSeen(task, s));
  // A rule of the owner on the places has its own line.
  const isRuled = task.rules.some((r) => r.check?.kind === 'sources_all');
  const isCompared = task.result.form === 'comparison';
  const places = task.sources.flatMap((s) => {
    const row = sources.find((x) => x.id === s.id);
    if (row !== undefined && (row.rows > 0 || row.state === 'read')) return [];
    const why = row?.why;
    if (why === undefined)
      return isSaid(s.id) || isRuled || isCompared
        ? []
        : [`No sign that anything was looked up here: ${flat(s.label)}.`];
    return ofSteps.has(s.id) ? [] : [`Not checked: ${flat(s.label)}, as ${WHY_NOT[why]}.`];
  });
  const left = isRuled ? [] : missingOf(task, { result: now.result, sources });
  return [
    ...steps,
    ...places,
    ...[...new Set(left)].map((what) => `Not in the comparison: ${what}.`),
    ...(now.missing.length === 0 ? [] : [`Left open: ${now.missing.join(', ')}.`]),
  ];
}

/** Whether a step that code can see is neither done nor closed. */
export const hasOpenStep = (task: TaskJson, { reached }: AtEnd, { sources }: Closing): boolean => {
  const ids = stepIds(task.steps);
  return task.steps.some(
    (s, i) =>
      isSeen(task, s) &&
      !reached.steps.some((x) => x.id === ids[i]) &&
      !sources.some((x) => x.id === s.source && x.rows > 0),
  );
};

export function endOf(over: Over, now: AtEnd, c: Closing, missing: readonly string[]): RunEnd {
  if (over === 'stopped') return 'stopped';
  const hasBegun =
    now.hasWorked === true ||
    now.reached.steps.some((s) => s.state === 'done') ||
    c.sources.some((s) => s.state === 'read');
  if (over === 'broken') return hasBegun ? 'partly' : 'failed';
  const needs = [...c.sources, ...now.reached.steps].some((x) => x.why === 'sign_in' || x.why === 'by_hand');
  if (needs) return 'needs_you';
  return missing.length > 0 || c.rules.some((r) => r.state === 'broken') ? 'partly' : 'done';
}

const SAYS: Readonly<Record<RunEnd, string>> = {
  done: 'This is done.',
  partly: 'Not all of this was done.',
  needs_you: 'Not all of this was done: a part of it needs you.',
  stopped: 'You stopped this before it was done.',
  failed: 'This ended before anything of it was done.',
};
/** Beside an answer that came without a look at anything. */
export const nothingDone = ({ title }: Pick<TaskJson, 'title'>): string =>
  `Nothing was done for ${flat(title)} in this answer.`;
/** The words of code at the end of a run (rules 32, 34 and 35). Empty: everything is done and the answer says it. */
export function wordsAtEnd(
  task: TaskJson,
  end: RunEnd,
  { rules }: Closing,
  missing: readonly string[],
  hasAnswer: boolean,
): string {
  const kept = ruleLines(task.rules, rules).map(({ state, text }) => (state === 'kept' ? `${text}.` : text));
  const says = end === 'done' && hasAnswer ? [] : [SAYS[end]];
  return [...says, ...missing, ...kept].join('\n');
}
