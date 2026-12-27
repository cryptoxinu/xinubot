import type { JsonObject, Labels } from '@xinu/proto';
import type { HomeView } from '../../bots/home-repo.ts';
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
import { spaceOf, taskAt } from '../teach/files.ts';
import { type SourceRead, readerOf } from './class.ts';
import { reportOf } from './report.ts';
import { changesOf, readSeen, seenFor, seenNow } from './watch.ts';

/** So many places are read at one time. */
const AT_ONCE = 2;
const FIELDS_SHOWN = 6;

export interface RunParts {
  readTx: <T>(fn: (r: Reader) => T) => T;
  view: (r: Reader) => HomeView | null;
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
function byRules(task: TaskJson, rows: ResultRow[]): { result: Result; said: string[] } {
  const { result, said } = mended(task, { rows, fields: fieldsOf(task, rows) });
  const limits = task.rules
    .flatMap((rule) => checksOf(rule, task.sources))
    .filter((c) => c.kind === 'limit');
  const within = result.rows.filter((r) => limits.every((c) => isWithin(r, c) !== 'no'));
  const n = result.rows.length - within.length;
  return {
    result: { ...result, rows: within },
    said: [
      ...said.map((s) => s.words),
      ...(n === 0 ? [] : [`left out ${n} ${n === 1 ? 'row' : 'rows'} beyond your limit`]),
    ],
  };
}

/**
 * One firing of a routine that code does alone (rules 43 and 44): its places are read, the owner's rules are held against
 * the rows, and the rows against the last ones. A place that could not be read is a failure and never "nothing changed". A
 * system that stands still is told once, and again when it stands still for another reason.
 */
export async function runTask(
  p: RunParts,
  i: Pick<JobInput, 'bot' | 'state'>,
  a: TaskAutomation,
  signal: AbortSignal,
): Promise<JobOutput> {
  const { bot } = i;
  const { name, inputs, watch } = a.task;
  const found = p.readTx((r) => {
    const view = p.view(r);
    const task = taskAt(view, bot, name);
    return task === null ? null : { task, space: spaceOf(view, bot, name) ?? '' };
  });
  if (found === null) throw new XinuError('not_found', 'this bot has no such task', { reason: 'task_gone' });
  const { task, space } = found;
  const all = await readAll(task.sources, (source) => {
    const reader = readerOf(source.route);
    if (reader === undefined)
      throw new XinuError('unsupported', 'no code reads this place', { reason: 'no_reader' });
    return reader.read({ bot, space, source }, signal);
  });
  signal.throwIfAborted();
  const read = all.flatMap(([, x]) => (x.is === 'read' ? [x] : []));
  const labels = read.reduce<Labels>((sum, x) => unionLabels(sum, x.labels), NONE);
  const open = Object.fromEntries(all.flatMap(([s, x]) => (x.is === 'read' ? [] : [[s.id, x.why]])));
  const { result, said } = byRules(
    task,
    read.flatMap((x) => x.rows),
  );
  const card = (markdown: string): Pick<JobOutput, 'card'> => ({ card: { kind: 'text', body: { markdown } } });

  const of = seenFor({ task: task.id, inputs, watch });
  const before = readSeen(i.state, of);
  const state = seenNow(of, before, result.rows, open) as unknown as JsonObject;
  if (watch === undefined)
    return { result: 'report', ...card(reportOf(task, { result, said, open })), state, labels };
  // The first time there is nothing to compare with.
  const changes =
    before === null ? [] : changesOf(before, result.rows, { watch, unread: new Set(Object.keys(open)) });
  const news = Object.fromEntries(Object.entries(open).filter(([id, why]) => before?.open[id] !== why));
  if (changes.length === 0 && Object.keys(news).length === 0) return { result: 'nothing', state, labels };
  return {
    ...{ result: 'report', state, labels },
    ...card(reportOf(task, { result, changes, said, open: news })),
  };
}
