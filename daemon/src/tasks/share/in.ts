import { XinuError } from '../../errors.ts';
import { readTask } from '../schema/check.ts';
import type { TaskJson } from '../schema/types.ts';
import { ACTS } from '../teach/bans.ts';
import { hostsIn } from '../teach/words.ts';
import { type PlainTask, plainTask, ruleWords } from './plain-task.ts';

export const MAX_TASK_BYTES = 128 * 1024;
/** Words that set a time: a task from elsewhere starts by nobody's clock. */
const TIMED =
  /(?<!\p{L})(?:(?:every|each) (?:\d+ )?(?:hours?|days?|weeks?|months?|minutes?|morning|noon|evening|night|weekday|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|hourly|daily|weekly|monthly|(?:at|by) \d{1,2}(?::\d\d)?(?: ?[ap]m)?|\d{1,2}:\d\d)(?!\p{L})/iu;
const namesSite = (s: string): boolean => /https?:/iu.test(s) || hostsIn(s).length > 0;

const wrong = (what: string): never => {
  throw new XinuError('invalid_argument', what, { field: 'task' });
};
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const KNOWN = [
  ...['v', 'id', 'name', 'title', 'when', 'notFor', 'inputs', 'sources', 'steps', 'exact', 'rules'],
  ...['result', 'madeBy', 'taughtAt'],
];

/**
 * A task that somebody else has sent (SEC-380): what it is about, and nothing that it could do here by itself. It brings no
 * site, no item, no account, no tool, no send and no time. What it says of those is left out and named, and the owner says
 * it in their own words if they want it. Its rules are words of ours, for in a prompt they stand as rules of the owner.
 */
export function takenTask(given: unknown, o: { name: string; at: number }): PlainTask {
  if (!isRecord(given)) return wrong('this is no task');
  const known = Object.fromEntries(Object.entries(given).filter(([k]) => KNOWN.includes(k)));
  const read = readTask(JSON.stringify(known));
  const left = new Set<string>();
  if (Object.keys(given).length > Object.keys(known).length) left.add('field that no shared task has');
  if (read.sources.some((s) => s.origin !== undefined)) left.add('site');
  if (namesSite(read.title)) wrong('its title is an address');

  const sources = read.sources
    .filter((s) => !namesSite(s.label))
    .map(({ origin, ...s }) => {
      void origin;
      return { ...s, route: 'by_hand' as const };
    });
  if (sources.length < read.sources.length) left.add('site');
  const steps = read.steps.filter(({ text }) => {
    const why = namesSite(text)
      ? 'step that names a site'
      : TIMED.test(text)
        ? 'step that sets a time'
        : ACTS.some(([form]) => form.test(text))
          ? 'step that sends, buys, books or deletes'
          : null;
    if (why !== null) left.add(why);
    return why === null;
  });
  const isThere = (id: string | undefined): boolean => sources.some((s) => s.id === id);
  const rules = read.rules.filter(
    ({ check }) => check !== undefined && !('origin' in check || 'origins' in check),
  );
  if (rules.length < read.rules.length) left.add('rule that only its own words say');
  const task: TaskJson = {
    ...read,
    ...{ sources, rules },
    steps: steps.map(({ source, ...s }) => ({
      ...s,
      ...(source !== undefined && isThere(source) ? { source } : {}),
    })),
  };
  // By their checks alone, so that no ban is read out of words that came with the file.
  const ofChecks = rules.map((x) => ({
    ...x,
    words: (x.check === undefined ? null : ruleWords(x.check)) ?? '-',
  }));
  const made = plainTask({ ...task, rules: ofChecks }, o);
  // What this makes is a task for certain, or it is refused here.
  return { task: readTask(JSON.stringify(made.task)), left: [...new Set([...left, ...made.left])] };
}

/** Reads `<name>.xinu-task.json`. Its text is made anew from the task, so nothing that stood beside it is taken over. */
export function takenFile(text: string, at: number): PlainTask {
  if (Buffer.byteLength(text) > MAX_TASK_BYTES) return wrong('the file is too large for a task');
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return wrong('this is no JSON');
  }
  if (!isRecord(v) || v['kind'] !== 'xinu-task' || v['v'] !== 1 || !isRecord(v['task']))
    return wrong('this is no file of a task that this version reads');
  const { name } = v['task'];
  const taken = takenTask(v['task'], { name: typeof name === 'string' ? name : '', at });
  const learned = v['learned'];
  // No step that another installation has learned is run here unproved.
  if (!Array.isArray(learned) || learned.length === 0) return taken;
  const unproved = learned.map((x) =>
    isRecord(x) ? { host: x['host'], version: x['version'], steps: x['steps'], proved: false } : null,
  );
  try {
    return { ...taken, task: readTask(JSON.stringify({ ...taken.task, learned: unproved })) };
  } catch (e) {
    if (!(e instanceof XinuError)) throw e;
    return { ...taken, left: [...taken.left, 'step that was learned elsewhere'] };
  }
}
