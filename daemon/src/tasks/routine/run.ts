import type { JsonObject, Labels } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { TaskAutomation } from '../../scheduler/forms.ts';
import type { JobInput, JobOutput } from '../../scheduler/registries.ts';
import { unionLabels } from '../../store/tx.ts';
import { NONE } from '../../tools/labels.ts';
import { isWithin, mended } from '../ends/checks.ts';
import type { Result, ResultRow } from '../ends/rows.ts';
import { checksOf } from '../rules/held.ts';
import type { TaskJson, TaskSource } from '../schema/types.ts';
import { type SourceRead, readerOf } from './class.ts';
import type { Fits } from './fit.ts';
import { reportOf } from './report.ts';
import { changesOf, keyOf, readSeen, seenFor, seenNow } from './watch.ts';

/** So many places are read at one time. */
const AT_ONCE = 2;
const FIELDS_SHOWN = 6;

/** What a routine goes by. `now`: the task as it is, where the routine goes on by an earlier one. */
export interface Goes extends Pick<Fits, 'task' | 'space'> {
  now?: TaskJson;
}
export interface RunParts {
  /** The task that this routine goes by now, with its space. Null: there is none any more. */
  find: (bot: string, a: TaskAutomation) => Goes | null;
  /** Right before it reads anything for this task. */
  begins: (task: TaskJson) => void;
  /** What the rules of these tasks say of addresses that code is about to open: why not, or null. */
  mayOpen: (
    bot: string,
    a: TaskAutomation,
    tasks: readonly TaskJson[],
    addresses: readonly string[],
  ) => string | null;
}

/** Places in their order. The first failure is thrown once those beside it have ended, so that nothing goes on unseen. */
async function readAll(
  sources: readonly TaskSource[],
  read: (s: TaskSource) => Promise<SourceRead>,
): Promise<[TaskSource, SourceRead][]> {
  const all: [TaskSource, SourceRead][] = [];
  for (let at = 0; at < sources.length; at += AT_ONCE) {
    const some = sources.slice(at, at + AT_ONCE);
    const settled = await Promise.allSettled(some.map(read));
    for (const [i, x] of settled.entries()) {
      if (x.status === 'rejected') throw x.reason;
      const source = some[i];
      if (source !== undefined) all.push([source, x.value]);
    }
  }
  return all;
}

const fieldsOf = (task: TaskJson, rows: readonly ResultRow[]): string[] => {
  const asked = task.result.fields ?? [];
  if (asked.length > 0) return asked;
  const all = new Set(rows.flatMap((r) => Object.keys(r.fields)));
  return [...all].filter((f) => f !== 'currency').slice(0, FIELDS_SHOWN);
};
/** The rows by the rules of the owner, as those of any other result: what is over a limit goes, and it is said. */
function byRules(
  task: TaskJson,
  rows: ResultRow[],
): { result: Result; said: string[]; unchecked: Set<string> } {
  const { result, said } = mended(task, { rows, fields: fieldsOf(task, rows) });
  const limits = task.rules.flatMap((rule) => checksOf(rule, task.sources)).filter((c) => c.kind === 'limit');
  const unchecked = new Set<string>();
  const within = result.rows.filter((r) => {
    const verdicts = limits.map((c) => isWithin(r, c));
    if (verdicts.includes('no')) return false;
    if (verdicts.includes('unknown')) unchecked.add(keyOf(r));
    return !unchecked.has(keyOf(r));
  });
  const n = result.rows.length - within.length - unchecked.size;
  return {
    result: { ...result, rows: within },
    unchecked,
    said: [
      ...said.map((s) => s.words),
      ...(n === 0 ? [] : [`left out ${n} ${n === 1 ? 'row' : 'rows'} beyond your limit`]),
    ],
  };
}

/**
 * One firing of a routine that code does alone (rules 43 and 44): its places are read, the owner's rules are held against
 * the rows, and the rows against the last ones. A place that could not be read is a failure and never "nothing changed". A
 * system that stands still is told once, and again when it stands still for another reason. A place that a rule keeps it
 * from is not asked for anything, not even for its robots.txt.
 */
export async function runTask(
  p: RunParts,
  i: Pick<JobInput, 'bot' | 'state'>,
  a: TaskAutomation,
  signal: AbortSignal,
): Promise<JobOutput> {
  const { bot } = i;
  const { inputs, watch } = a.task;
  const found = p.find(bot, a);
  if (found === null) throw new XinuError('not_found', 'this bot has no such task', { reason: 'task_gone' });
  const { task, space, now } = found;
  p.begins(task);
  const mayOpen = (addresses: readonly string[]): string | null =>
    p.mayOpen(bot, a, now === undefined ? [task] : [now, task], addresses);
  const all = await readAll(task.sources, (source) => {
    const reader = readerOf(source.route);
    if (reader === undefined)
      throw new XinuError('unsupported', 'no code reads this place', { reason: 'no_reader' });
    const why = mayOpen([source.page, source.origin].filter((x) => x !== undefined));
    if (why !== null) return Promise.resolve({ is: 'not_checked', why });
    return reader.read({ bot, space, source, automation: a.slug, mayOpen }, signal);
  });
  signal.throwIfAborted();
  const asks = all.flatMap(([, x]) => x.mayTell ?? []);
  const mayTell = (r: Reader): boolean => asks.every((may) => may(r));
  const read = all.flatMap(([, x]) => (x.is === 'read' ? [x] : []));
  const labels = read.reduce<Labels>((sum, x) => unionLabels(sum, x.labels), NONE);
  const open = Object.fromEntries(all.flatMap(([s, x]) => (x.is === 'read' ? [] : [[s.id, x.why]])));
  const rows = read.flatMap((x) => x.rows);
  const { result, said, unchecked } = byRules(task, rows);
  const checked = rows.filter((r) => !unchecked.has(keyOf(r)));
  const card = (markdown: string): Pick<JobOutput, 'card'> => ({
    card: { kind: 'text', body: { markdown } },
  });

  const of = seenFor({ task: task.id, inputs, watch });
  const before = readSeen(i.state, of);
  const { sources } = task;
  const state = seenNow(of, before, checked, { sources, open, unchecked }) as unknown as JsonObject;
  if (watch === undefined)
    return {
      result: 'report',
      ...card(reportOf(task, { result, said, open, unchecked: [...unchecked] })),
      ...{ state, labels, mayTell },
    };
  const changes = changesOf(before, checked, {
    unchecked,
    ...{ watch, sources, unread: new Set(Object.keys(open)) },
    isTold: (row) => byRules(task, [row]).result.rows.length > 0,
  });
  const news = Object.fromEntries(Object.entries(open).filter(([id, why]) => before?.open[id] !== why));
  const earlier = new Set(before?.unchecked);
  const missed = [...unchecked].filter((key) => !earlier.has(key));
  if (missed.length === 0 && changes.length === 0 && Object.keys(news).length === 0)
    return { result: 'nothing', state, labels, mayTell };
  return {
    ...{ result: 'report', state, labels, mayTell },
    ...card(reportOf(task, { result, changes, said, open: news, unchecked: missed })),
  };
}
