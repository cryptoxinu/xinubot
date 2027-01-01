import { sha256Hex } from '@xinu/proto/signing';
import type { HomeView } from '../../bots/home-repo.ts';
import { sentByEngine } from '../../engine/registry.ts';
import { type Reader, readRun } from '../../engine/rows.ts';
import { type Action, endedUnseen, openEnd } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import { FIRST, WORK } from '../../policy/asks.ts';
import type { WorkCame, WorkRules, WorkSays } from '../../policy/registries.ts';
import { type InputValue, doubtOf } from '../inputs/resolve.ts';
import { wordsThatBegan } from '../pick/not-this.ts';
import {
  type TaskRun,
  isNotFor,
  taskOfRun,
  taskRunAt,
  taskRunsOf,
  writeNote,
  writeReached,
} from '../pick/runs.ts';
import type { SaidWhy } from '../plan-types.ts';
import type { Act, TaskJson, TaskRule } from '../schema/types.ts';
import type { Tx } from '../../store/index.ts';
import { isUnreadable, taskOf } from '../teach/files.ts';
import type { Proposed } from './acts.ts';
import { rowsAtWork } from './at-work.ts';
import { type HeldTask, verdictOf } from './before.ts';
import { isInOrder } from './order.ts';
import { isAt, placesOf } from './places.ts';
import { type NotClosed, closedByWord, reachedAfter } from './progress.ts';
import { standing } from './so-far.ts';

interface AtWork extends HeldTask {
  row: TaskRun;
}

/** Before the id of a rule that the owner gave after the version of the task by which a run goes. No id has this sign. */
const SINCE = '~';
/**
 * The task as it is now, for a run that goes on by it as it was: what the owner has forbidden since holds for that run too
 * (R-707). It has no steps to be held against. A rule that was there before in the same words keeps its id, so that a yes
 * to it counts and it is asked for once.
 */
function sinceOf(home: HomeView | null, { row, json, isLater }: AtWork): HeldTask[] {
  const now = row.asItWas === undefined ? null : taskOf(home, row.bot, row.task);
  if (now === null) return [];
  const rules = now.rules.map((rule) => ({
    ...rule,
    id: json.rules.find((x) => x.words === rule.words)?.id ?? SINCE + rule.id,
  }));
  return [{ json: { ...now, rules }, ...(isLater === true ? { isLater } : {}) }];
}
/** What was forbidden since, beside the rules of the version by which the run goes. */
const withSince = (home: HomeView | null, x: AtWork): TaskJson => {
  const more = sinceOf(home, x).flatMap(({ json }) => json.rules.filter((rule) => rule.id.startsWith(SINCE)));
  return more.length === 0 ? x.json : { ...x.json, rules: [...x.json.rules, ...more] };
};

/**
 * Where a rule wants to be asked once for a place: what the owner says yes to is its words at that place. Its id alone is
 * not enough, for a rule that comes after one that was taken away can have the same (R-707).
 */
const siteOf = ({ words }: TaskRule, origin: string): string => JSON.stringify([words, origin]);
/** The rule and, where it wants to be asked once for a place, a digest of that. No id has a dot in it. */
const idOf = (row: TaskRun, rule: string, of?: string): string =>
  [`${WORK}${row.id}`, rule, ...(of === undefined ? [] : [sha256Hex(of).slice(0, 16)])].join('.');

/** Behind a rule: the act that the call may be, for all that code can tell. */
const UNSURE = 'unsure_';
const MAY_BE: Readonly<Record<Act, string>> = {
  delete: 'takes something away',
  buy: 'buys something',
  book: 'books something',
  send: 'sends something to somebody',
  submit: 'hands something in',
};
const unsureIn = (part: string | undefined): string | undefined => {
  const act = part?.startsWith(UNSURE) === true ? part.slice(UNSURE.length) : '';
  return Object.hasOwn(MAY_BE, act)
    ? `Nobody can tell beforehand whether this ${MAY_BE[act as Act]}, so you are asked.`
    : undefined;
};

/** In the place of a rule: the step that has to be over first, and the one that may be done already. */
const AGAIN = 'again';
/** In the place of a rule: what a lookup keeps from every tool. Behind it a digest of the place that sent the bot away. */
const OVER = 'over';
const ERRAND = 'errand';
const digestOf = (origin: string): string => sha256Hex(origin).slice(0, 16);
/** A place that sent the browser away in this run is opened by no tool again, and a lookup begins no errand (rules 61, 105). */
function keptFromLookup(tasks: readonly AtWork[], p: Proposed): string | null {
  for (const { row, json, isLater } of tasks) {
    if (isLater === true || row.look === undefined) continue;
    if (p.tool === ERRAND) return `${WORK}${row.id}.${OVER}.${ERRAND}`;
    const { over } = row.look;
    const places = over.length === 0 ? [] : placesOf(p, json.sources);
    const origins = json.sources.flatMap((s) => (over.includes(s.id) ? (s.origin ?? []) : []));
    const origin = origins.find((o) => places.some((x) => isAt(x, o)));
    if (origin !== undefined) return `${WORK}${row.id}.${OVER}.${digestOf(origin)}`;
  }
  return null;
}
const ofStep = (row: TaskRun, what: typeof FIRST | typeof AGAIN, n: number): string =>
  `${WORK}${row.id}.${what}.${n}`;
const SAYS: Readonly<Record<typeof FIRST | typeof AGAIN, (n: string, text: string) => string>> = {
  first: (n, text) =>
    `the owner wants the steps in their order, and step ${n} ("${text}") is not over yet. Do that one first. When it cannot be done, try it once, so that it is known why`,
  again: (n, text) => `step ${n} ("${text}") may be done already, and nobody knows whether it is`,
};
/** In the place of a rule: a value that the run works with, of which the owner has said two things (R-644). */
const DOUBT = 'doubt';
const ofDoubt = (row: TaskRun, i: InputValue): string => idOf(row, DOUBT, i.name);
/** What only looks or stays in here goes by the newest value, and its result says so. */
const STAYS_HERE: ReadonlySet<Proposed['effect']> = new Set(['read', 'internal_write']);
const openOf = (row: TaskRun): InputValue[] => row.inputs.filter((i) => i.isOpen === true);
const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** Writes down how far the tasks at work are after a call. What only follows a task is no step of it. */
function noteCame(t: Tx, tasks: readonly AtWork[], p: Proposed, how: WorkCame, action?: string): void {
  for (const { row, json, reached, isLater } of tasks) {
    if (isLater === true || reached === undefined) continue;
    const next = reachedAfter(json, reached, p, how, action);
    if (next !== null) writeReached(t, row, next);
  }
}
/** What the end of an action says of the step that it was for. Undefined: it is not over, or it was taken back. */
export function cameOf(a: Action): WorkCame | undefined {
  switch (a.state) {
    case 'confirmed': {
      // Of one that was done in part nobody knows here whether the step is over.
      const isOpen = openEnd(a.receipt) !== null || a.receipt?.ref['part'] === true || endedUnseen(a);
      return isOpen ? { is: 'unknown' } : { is: 'done' };
    }
    case 'unconfirmed':
      return { is: 'unknown' };
    case 'failed':
      return { is: 'failed' };
    case 'refused':
      return { is: 'failed', code: 'policy_blocked' };
    case 'expired':
      return { is: 'failed', code: 'approval_expired' };
    case 'proposed':
    case 'approved':
    case 'dispatched':
    case 'superseded':
      return undefined;
  }
}

const NOT_CLOSED: Readonly<Record<NotClosed, string>> = {
  done: 'it is done already, by the record',
  unknown: 'it may be done, and nobody knows whether it is. Say so in your answer',
  too_early: 'the owner wants the steps in their order, and one before it is still open',
  not_tried: 'nothing was tried at its place yet. Try it once first',
};
/** The bot's word that a step cannot be done. */
export interface GivenUp {
  step: number;
  why: SaidWhy;
  /** The name of the task, where a run works on more than one. */
  task?: string;
}

const unread = (): XinuError =>
  new XinuError(
    'unsupported',
    "the owner's rules for this work cannot be read now, so nothing of it is done or given away without them",
    { reason: 'task_rules' },
  );
/** Whether the owner has said yes in this run, or in one beside it, to an action for which this rule asked. */
const saidYes = (r: Reader, rootId: string, ruleId: string): boolean =>
  r
    .prepare(
      `SELECT 1 FROM actions a JOIN runs x ON x.id = a.run_id, json_each(a.decision, '$.rules') j
       WHERE x.root_id = ? AND a.authorised_by LIKE 'approval:%'
         AND a.state IN ('approved', 'dispatched', 'confirmed', 'unconfirmed', 'failed')
         AND json_extract(j.value, '$.ruleId') = ? LIMIT 1`,
    )
    .get([rootId, ruleId]) !== undefined;

/**
 * The owner's rules for a taught task, before every action of its run and of the runs below it (R-376, R-606). `view`
 * gives the tasks as they are now, so a rule that was said a moment ago holds, and one that is taken back does not.
 */
export function rulesOfTasks(view: (r: Reader) => HomeView | null): WorkRules & {
  /** Told of every state of an action, in its transaction. `payload`: what it carries. */
  acted(t: Tx, a: Action, payload: () => Uint8Array, now: number): void;
  /** Closes a step of the work of a run by the bot's word, or says why not. */
  close(t: Tx, runId: string, said: GivenUp, now: number): void;
  /**
   * The tasks whose rules go along with whatever a run gives to another bot or run, whichever way it goes. It throws when
   * one of them cannot be read.
   */
  given(r: Reader, runId: string, now: number): TaskJson[];
  /** Of those, the tasks that this run was not asked for itself: it is told their rules, as nobody else tells it. */
  above(r: Reader, runId: string, now: number): TaskJson[];
} {
  /** `isStrict`: a task that is there and that nobody can read is an error, and not one less. */
  const tasksAt = (r: Reader, runId: string, now: number, isStrict = false): AtWork[] => {
    const rows = rowsAtWork(r, runId, now);
    if (rows.length === 0) return [];
    const home = view(r);
    // Not to know the rules is not to have none.
    if (home === null) throw unread();
    return rows.flatMap(({ row, isLater }): AtWork[] => {
      const json = taskOfRun(home, row);
      if (json === null) {
        if (isStrict && !isLater && isUnreadable(home, row.bot, row.task)) throw unread();
        return [];
      }
      if (!isLater) return [{ row, json, ...(row.reached === undefined ? {} : { reached: row.reached }) }];
      // "Not that one": what was taken for this task had nothing to do with it.
      return isNotFor(json, wordsThatBegan(r, row.runId) ?? '') ? [] : [{ row, json, isLater }];
    });
  };
  const given = (r: Reader, runId: string, now: number, but: ReadonlySet<string> = new Set()): TaskJson[] => {
    const held = tasksAt(r, runId, now, true).filter((x) => x.isLater !== true && !but.has(x.row.id));
    const home = view(r);
    return [...new Map(held.map((x) => [`${x.row.bot}/${x.json.id}`, withSince(home, x)])).values()];
  };
  const came: WorkRules['came'] = (t, a, how, now) => {
    noteCame(t, tasksAt(t, a.runId, now), a, how);
  };
  return {
    came,
    given: (r, runId, now) => given(r, runId, now),
    above: (r, runId, now) => given(r, runId, now, new Set(taskRunsOf(r, runId).map((x) => x.id))),
    holds: (r, runId, now) =>
      tasksAt(r, runId, now).some((x) => withSince(view(r), x).rules.length > 0 || isInOrder(x.json)),
    stands(t, runId, now) {
      const own = new Set(taskRunsOf(t, runId).map((x) => x.id));
      const lines = tasksAt(t, runId, now).flatMap(({ row, json, reached, isLater }) => {
        if (isLater === true || reached === undefined) return [];
        const at = standing(json, reached);
        // Whoever works on the whole hears it: a part has the rules that hold now from the one that gave it.
        const isNews = own.has(row.id) && row.rev > row.told;
        if (isNews) writeNote(t, row, { told: row.rev });
        return [
          ...(at === null ? [] : [`Where the task ${json.name} stands, by the record: ${at}`]),
          ...(isNews
            ? [
                `The owner has changed the task ${json.name} meanwhile: load it again, and go by what it says now.`,
              ]
            : []),
        ];
      });
      return lines.length === 0 ? null : lines.join('\n');
    },
    close(t, runId, { step: n, why, task }, now) {
      const of = tasksAt(t, runId, now).flatMap(({ row, json, reached, isLater }) => {
        const step = json.steps.find((s) => s.n === n);
        const isMeant = isLater !== true && (task === undefined || json.name === task);
        return isMeant && step !== undefined && reached !== undefined ? [{ row, json, reached, step }] : [];
      });
      const [one, ...others] = of;
      if (one === undefined) throw new XinuError('not_found', `the work of this run has no open step ${n}`);
      if (others.length > 0)
        throw new XinuError('invalid_argument', 'this run works on more than one task: say which', {
          tasks: of.map((x) => x.json.name),
        });
      const next = closedByWord(one.json, one.reached, one.step, why);
      if (typeof next === 'string')
        throw new XinuError('policy_blocked', `step ${n} was not closed: ${NOT_CLOSED[next]}`, {
          reason: next,
        });
      writeReached(t, one.row, next);
    },
    acted(t, a, payload, now) {
      const how = cameOf(a);
      if (how === undefined) return;
      const tasks = tasksAt(t, a.runId, now).filter((x) => x.isLater !== true);
      if (tasks.length === 0) return;
      const { tool, operation, target, account = null, facts } = a;
      const effect = facts.effect ?? 'external_effect';
      // One that was allowed tells what it found with its result.
      if (effect === 'read' && a.state !== 'refused' && a.state !== 'expired') return;
      const p = { ...facts, tool, operation, target, account, effect, payload: payload() };
      noteCame(t, tasks, p, how, a.id);
    },
    of(r, a, now): WorkSays | null {
      const tasks = tasksAt(r, a.runId, now, true);
      if (tasks.length === 0) return null;
      const kept = keptFromLookup(tasks, a);
      if (kept !== null) return { answer: 'block', ruleIds: [kept] };
      const { rootId } = readRun(r, a.runId);
      const rowOf = (task: string): TaskRun => {
        const row = tasks.find((x) => x.json.id === task)?.row;
        if (row === undefined) throw new XinuError('not_found', 'no such task in this run');
        return row;
      };
      // Whatever else asks, its card names the doubt too, and one yes is enough for the run.
      const doubts = STAYS_HERE.has(a.effect)
        ? []
        : tasks
            .flatMap(({ row }) => openOf(row).map((i) => ofDoubt(row, i)))
            .filter((id) => !saidYes(r, rootId, id));
      const asks = (ruleIds: string[]): WorkSays => ({
        answer: 'ask',
        ruleIds: [...new Set([...ruleIds, ...doubts])],
      });
      const home = view(r);
      const held = [...tasks, ...tasks.flatMap((x) => sinceOf(home, x))];
      const v = verdictOf(held, a, ({ task, rule }, origin) =>
        saidYes(r, rootId, idOf(rowOf(task), rule.id, siteOf(rule, origin))),
      );
      switch (v.is) {
        case 'ok':
          return doubts.length === 0 ? null : asks([]);
        case 'refused':
          // Its card is the owner's own hand: a rule for the bot does not keep the owner from pressing it.
          return { answer: sentByEngine(a) ? 'ask' : 'block', ruleIds: [idOf(rowOf(v.task), v.rule.id)] };
        case 'too_early':
          return {
            answer: sentByEngine(a) ? 'ask' : 'block',
            ruleIds: [ofStep(rowOf(v.task), FIRST, v.step.n)],
          };
        case 'maybe_done':
          return asks([ofStep(rowOf(v.task), AGAIN, v.step.n)]);
        case 'asks':
          return asks(
            v.rules.flatMap(({ task, rule, origins, each, unsure }) => [
              ...(each
                ? [`${idOf(rowOf(task), rule.id)}${unsure === undefined ? '' : `.${UNSURE}${unsure}`}`]
                : []),
              ...origins.map((origin) => idOf(rowOf(task), rule.id, siteOf(rule, origin))),
            ]),
          );
      }
    },
    wordsOf(r, id) {
      const [row = '', rule = '', n] = id.slice(WORK.length).split('.');
      const at = taskRunAt(r, row);
      const task = at === null ? null : taskOfRun(view(r), at);
      if (task === null) return null;
      const work = task.title;
      if (rule === DOUBT && at !== null) {
        const i = openOf(at).find((x) => ofDoubt(at, x) === id);
        return i === undefined ? null : { work, sentence: doubtOf(i) };
      }
      if (rule === FIRST || rule === AGAIN) {
        const step = task.steps.find((s) => String(s.n) === n);
        return step === undefined ? null : { work, sentence: SAYS[rule](n ?? '', flat(step.text)) };
      }
      if (rule === OVER) {
        if (n === ERRAND)
          return {
            work,
            sentence: 'this work looks things up and compares them. It fills in and sends no form',
          };
        const site = task.sources.find((s) => s.origin !== undefined && digestOf(s.origin) === n);
        const sentence = `${flat(site?.label ?? 'this site')} sent the browser away in this run, so nothing opens it again now. Say so in the result`;
        return { work, sentence };
      }
      const isSince = at !== null && rule.startsWith(SINCE);
      const has = isSince ? taskOf(view(r), at.bot, at.task) : task;
      const words = has?.rules.find((x) => x.id === (isSince ? rule.slice(SINCE.length) : rule))?.words;
      const unsure = unsureIn(n);
      return words === undefined
        ? null
        : { work, rule: flat(words), ...(unsure === undefined ? {} : { unsure }) };
    },
  };
}
