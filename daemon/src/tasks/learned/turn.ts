import type { HomeView } from '../../bots/home-repo.ts';
import { type Reader, readRun } from '../../engine/rows.ts';
import type { CodeWork } from '../../runtime/code-work.ts';
import type { Store } from '../../store/index.ts';
import { offersOf } from '../compare/store.ts';
import { mendedFor } from '../ends/close.ts';
import { type InputValue, shownValue } from '../inputs/resolve.ts';
import type { SiteSource } from '../lookup/desk.ts';
import { type TaskRun, taskRunsOf } from '../pick/runs.ts';
import { spokenPlainly } from '../route/spoken.ts';
import { checksOf } from '../rules/held.ts';
import type { RuleCheck, TaskJson, TaskSource } from '../schema/types.ts';
import { actsNamed } from '../teach/bans.ts';
import { taskOf } from '../teach/files.ts';
import type { SiteSteps } from './book.ts';

/** Rules that code holds by itself: at each call, or in the comparison. Any other one wants somebody who reads it. */
const HELD: readonly RuleCheck['kind'][] = [
  ...(['sources_all', 'never_act', 'only_sites', 'never_site', 'account_at', 'leave_out'] as const),
  ...(['limit', 'order', 'must_show', 'ask_before'] as const),
];
/**
 * What may stand beside the name of a task and its values without asking for anything more. Every other word is for a
 * model: this list lets code begin, and nothing is refused by it.
 */
const BESIDE = new Set('for in at on to the a my do run start and of'.split(' '));
const tokens = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const withoutOrdinal = (word: string): string => word.replace(/^(\d{1,2})(?:st|nd|rd|th)$/u, '$1');

/** Whether the words are the name of the task and the values that were read from them, and nothing else. */
export function saysOnly(
  words: string,
  task: Pick<TaskJson, 'title' | 'name'>,
  inputs: readonly Pick<InputValue, 'value'>[],
): boolean {
  const known = new Set([
    ...tokens(task.title),
    ...tokens(task.name),
    ...inputs.flatMap(({ value }) => {
      const shown = tokens(shownValue(value));
      // "12 Mar" for "12 March".
      return [
        ...tokens(value),
        ...shown,
        ...shown.filter((w) => /^\p{L}{4,}$/u.test(w)).map((w) => w.slice(0, 3)),
      ];
    }),
  ]);
  // "from 12 to 19 March" are days. Any other "from" is of a place that nobody has asked this task for.
  const said = tokens(spokenPlainly(words).replace(/\bfrom (?=\d)/gu, ''));
  return said.length > 0 && said.every((w) => known.has(withoutOrdinal(w)) || BESIDE.has(w));
}

/** How every lookup begins, whatever the task is called. */
const LOOKS = new Set('search look check find compare'.split(' '));
/** "The way I do" says that the other steps are how. */
const AS_TAUGHT = / (?:the way|as|like) i do(?: it)?$/u;
/** Every comparison ends with its one pick. */
const ONE_PICK = /^(?:(?:and|then) )*one pick$/u;
/**
 * "When I give you a place and dates, search the trip the way I do. ... Then one pick.": what the owner says of the whole of
 * it is kept as a step too. It asks for nothing beside the places and their comparison when it is the title and no more.
 */
function isOfTheWhole(text: string, title: string): boolean {
  const plain = spokenPlainly(text);
  if (ONE_PICK.test(plain)) return true;
  const said = tokens(plain.replace(AS_TAUGHT, ''));
  const called = tokens(title);
  return (
    LOOKS.has(said[0] ?? '') &&
    actsNamed(plain).length === 0 &&
    called.every((w) => said.includes(w)) &&
    said.every((w, i) => i === 0 || called.includes(w) || BESIDE.has(w))
  );
}

const isSite = (s: TaskSource): s is SiteSource => s.origin !== undefined;
/** Whether every line of the task is one that code carries out: a look at one of its places, or a rule that it holds. */
export function isForCode({ title, sources, steps, rules, exact, result, tool }: TaskJson): boolean {
  const isAtPlace = ({ source, text }: TaskJson['steps'][number]): boolean =>
    source !== undefined || sources.some((s) => text.toLowerCase().includes(s.label.toLowerCase()));
  const isHeld = (rule: TaskJson['rules'][number]): boolean => {
    const checks = checksOf(rule, sources);
    return checks.length > 0 && checks.every((c) => HELD.includes(c.kind));
  };
  return (
    !exact &&
    tool === undefined &&
    result.form === 'comparison' &&
    sources.length > 0 &&
    sources.every(isSite) &&
    steps.every((s) => isAtPlace(s) || isOfTheWhole(s.text, title)) &&
    rules.every(isHeld)
  );
}

export interface TurnParts {
  store: () => Store;
  view: (r: Reader) => HomeView | null;
  steps: SiteSteps;
  /** Whether a code of the owner is to be typed at this place, which a model does. */
  hasCode: (r: Reader, runId: string, s: SiteSource) => boolean;
}
interface Known {
  row: TaskRun;
  task: TaskJson;
  places: { source: SiteSource; signIn?: boolean }[];
}

/**
 * Whose prices the last run of the task showed at a place. The owner's words of that time said it, and a model read them.
 * Null: nobody knows it.
 */
function signInAsLast(r: Reader, row: TaskRun, source: SiteSource): { signIn?: boolean } | null {
  // The account stands in the task itself.
  if (source.account !== undefined) return {};
  const last = r
    .prepare(
      `SELECT o.account FROM task_offers o JOIN task_runs x ON x.run_id = o.run_id
       WHERE x.bot = ? AND x.task = ? AND x.id <> ? AND o.source = ? ORDER BY o.rowid DESC LIMIT 1`,
    )
    .get([row.bot, row.task, row.id, source.id]);
  return last === undefined ? null : { signIn: last['account'] !== null };
}

/**
 * The owner asks for a task by its name, gives what it needs, and code has learned the way at every place of it: then code
 * does all of it, and no model is asked (rule 85). Whatever does not fit in that is for a model, with what was read so far.
 */
export function learnedTurn(p: TurnParts): CodeWork {
  const known = (r: Reader, m: { words: string; runId: string }): Known | null => {
    const [row, ...more] = taskRunsOf(r, m.runId);
    // What a bot remembers is private, and code does not weigh whether a site may have it.
    const isOpen = (i: InputValue): boolean => i.isOpen === true || i.from === 'memory';
    if (
      row === undefined ||
      more.length > 0 ||
      row.asked ||
      row.missing.length > 0 ||
      row.inputs.some(isOpen)
    )
      return null;
    const task = taskOf(p.view(r), row.bot, row.task);
    if (task === null || !isForCode(task) || !saysOnly(m.words, task, row.inputs)) return null;
    const places = task.sources.filter(isSite).flatMap((source) => {
      const as = signInAsLast(r, row, source);
      const isKnown = p.steps.usable(r, { row, task, source }) !== null && !p.hasCode(r, m.runId, source);
      return as === null || !isKnown ? [] : [{ source, ...as }];
    });
    return places.length === task.sources.length ? { row, task, places } : null;
  };

  return async (m, call) => {
    const work = p.store().readTx((r) => known(r, m));
    if (work === null) return null;
    const { row, places } = work;
    for (const { source, signIn } of places) {
      const args = { source: source.label, ...(signIn === undefined ? {} : { signIn }) };
      const { code, isError } = await call('lookup', 'open', args);
      const isRead = p.store().readTx((r) => offersOf(r, row.runId).some((o) => o.source === source.id));
      if (code !== undefined || isError === true || !isRead) return null;
    }
    const { code, isError } = await call('lookup', 'compare', {});
    if (code !== undefined || isError === true) return null;
    const text = p.store().readTx((r) => mendedFor(r, p.view, m.runId, ''));
    if (text === '') return null;
    return (t) => {
      const { threadId } = readRun(t, m.runId);
      t.putMessage({
        ...{ role: 'bot', source: 'bot', origin: 'agent', threadId, runId: m.runId },
        blocks: [{ type: 'text', text }],
      });
    };
  };
}
