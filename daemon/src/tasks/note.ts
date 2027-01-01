import { available } from './pick/available.ts';
import type { HomeRepo } from '../bots/home-repo.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { GIVEN_TOKENS } from '../prompt/built-in-sources.ts';
import { textTokens } from '../prompt/estimate.ts';
import { sessionOf } from '../skills/hints.ts';
import { type TaskRun, taskOfRun, taskRunsOf } from './pick/runs.ts';
import { type From, type InputValue, shownValue } from './inputs/resolve.ts';
import type { TaskJson, TaskRule } from './schema/types.ts';
import type { RuleRow } from './plan-types.ts';
import { soFar } from './rules/so-far.ts';
import { type RuleHome, rulesOf } from './teach/rules.ts';
import type { Doubted } from './teach/teacher.ts';
import { tasksOf } from './teach/files.ts';
import { listed } from './teach/receipt.ts';
import { taughtOf } from './teach/taught.ts';

/** Below `NOTE_TOKENS`, over which no note may be. */
const MOST_TOKENS = 650;
const MOST_NEWS = 6;
/** In one line. A long one ends with a whole word, as the half of a value that is found later would stay. */
function flat(s: string, max = 300): string {
  const line = s.replace(/\s+/g, ' ').trim();
  return line.length <= max ? line : line.slice(0, line.lastIndexOf(' ', max)).slice(0, max);
}

const NOT_SETTLED =
  '; the owner has said something else of it too, and it is not settled: say so with the result';
const valueLine = (i: InputValue): string =>
  `${i.name}: ${shownValue(i.value)} (from: ${i.from}${i.isOpen === true ? NOT_SETTLED : ''})`;
/** Where a value stands whole when the note has no room for it. */
const READ_IN: Readonly<Record<From, string>> = {
  ...{ message: "the owner's message", thread: 'an earlier message of the owner', memory: 'your memory' },
  ...{ calendar: 'the calendar', trips: 'their trips', default: 'the skill', answer: "the owner's answer" },
};
/** The values without room, each by its name. A half of one would be taken for the whole. */
function valuesLeftOut(task: TaskJson, out: readonly InputValue[], isNamed: boolean): string[] {
  if (out.length === 0) return [];
  const where = Map.groupBy(out, (i) => READ_IN[i.from]);
  const named = [...where].map(([at, of]) => `${of.map((i) => i.name).join(', ')} (in ${at})`).join('; ');
  const counted = `${out.length} values (in ${listed([...where.keys()])})`;
  return [
    `Given, but too long to stand here. Read them there before you begin: ${isNamed ? named : counted}. The skill is ${task.name}.`,
  ];
}

/**
 * The task that a message names or a run works on, as it stands beside the message: the owner's rules whole, the steps
 * as short as it takes, and a value whole or not at all. Whether it is asked for, only the message says.
 */
export function blockOf(
  task: TaskJson,
  run: Pick<TaskRun, 'inputs' | 'missing' | 'reached' | 'rules'>,
  most: number,
): string {
  const { rules, steps } = task;
  interface Shown {
    /** Of each step. */
    words?: number;
    rules?: readonly TaskRule[];
    hasPlaces?: boolean;
    /** So many of the longest values are left out. */
    out?: number;
    /** What is left out or missing is called by its name, and not only counted. */
    isNamed?: boolean;
  }
  const so = run.reached === undefined ? null : soFar(task, run.reached);
  const broken = notKept(task, run.rules ?? []);
  const longest = run.inputs.toSorted((a, b) => textTokens(valueLine(b)) - textTokens(valueLine(a)));
  const text = ({ words = 0, rules: shown = rules, hasPlaces = false, out = 0, isNamed = true }: Shown) => {
    const without = longest.slice(0, out);
    return [
      `A task that the owner taught you: "${task.title}" (${task.name}). When their message asks for it, do it as they said. When it only speaks of it, or says that it is not wanted now, answer that and do not run it.`,
      ...(task.sources.length === 0
        ? []
        : hasPlaces
          ? [
              `Where: ${task.sources.map((s) => flat(s.label, 80)).join('; ')}`,
              ...(isLookedUp(task) ? [LOOK_UP] : []),
            ]
          : []),
      ...(steps.length === 0 || words === 0
        ? []
        : [
            `Steps${task.exact ? ', in exactly this order' : ''}: ${steps
              .map((s) => `${s.n}. ${s.text.split(/\s+/).slice(0, words).join(' ')}`.trim())
              .join('; ')}`,
            GIVE_UP,
          ]),
      ...(so === null ? [] : [so]),
      ...(broken === null ? [] : [broken]),
      ...shown.map(ruleLine),
      ...leftOut(task, [
        ...(hasPlaces || task.sources.length === 0 ? [] : ['the places']),
        ...(words > 0 || steps.length === 0 ? [] : ['the steps']),
        ...(rules.length > shown.length ? [`${rules.length - shown.length} more rules`] : []),
      ]),
      ...run.inputs.filter((i) => !without.includes(i)).map(valueLine),
      ...valuesLeftOut(task, without, isNamed),
      ...(run.missing.length === 0
        ? []
        : [
            `Still missing: ${isNamed ? run.missing.join(', ') : `${run.missing.length} things that the skill ${task.name} asks for`}. When you do the task, take what the message says of it. Otherwise ask for all of it in one question with ask_owner; there is no second one.`,
          ]),
    ].join('\n');
  };
  const isRoom = (shown: Shown, room = most): boolean => textTokens(text(shown)) <= room;
  for (const words of [40, 12, 6, 0]) {
    const shown = { words, hasPlaces: true };
    if (isRoom(shown)) return text(shown);
  }
  // The rules are the last to be cut, so the values make room for them, the longest first.
  const outs = Array.from({ length: longest.length + 1 }, (_, out) => out);
  for (const out of outs) if (isRoom({ out })) return text({ out });
  const all = longest.length;
  if (isRoom({ out: all, isNamed: false })) return text({ out: all, isNamed: false });
  // Not even so: half of the room for the rules, and what is short stays.
  const out = outs.find((n) => isRoom({ rules: [], out: n }, most / 2)) ?? all;
  const base = { out, isNamed: isRoom({ rules: [], out }) };
  // Never half a rule: what it makes an exception of can stand at its end.
  const kept: TaskRule[] = [];
  for (const rule of rules) if (isRoom({ ...base, rules: [...kept, rule] })) kept.push(rule);
  return text({ ...base, rules: kept });
}
/**
 * What a run is told of the work that another one has given it: all the rules of the owner for it, word for word (R-376,
 * point 2). None is ever left out here. What there is to do stands in its order. Null: no rule holds.
 */
export function rulesForPart(tasks: readonly TaskJson[]): string | null {
  const ruled = tasks.filter((t) => t.rules.length > 0);
  if (ruled.length === 0) return null;
  const rules = new Set(ruled.flatMap((t) => t.rules.map(ruleLine)));
  return [
    `This is a part of ${listed(ruled.map((t) => `"${flat(t.title, 60)}"`))}, which the owner has taught. All their rules for it hold here too:`,
    ...rules,
  ].join('\n');
}
/** The same for work that is about to go out. Without room for each rule it does not go. */
export function rulesToGive(tasks: readonly TaskJson[]): string | null {
  const rules = rulesForPart(tasks);
  const tokens = rules === null ? 0 : textTokens(rules);
  if (tokens > GIVEN_TOKENS)
    throw new XinuError(
      'policy_blocked',
      `the owner's rules for this work take ${tokens} tokens and at most ${GIVEN_TOKENS} can go along, and no part of it goes to anybody without all of them. Do the work yourself, in this run`,
      { reason: 'task_rules' },
    );
  return rules;
}
/** Code types what the owner said and reads the figures, so a comparison of sites goes that way (R-380). */
const isLookedUp = ({ result, sources }: TaskJson): boolean =>
  result.form === 'comparison' && sources.some((s) => s.origin !== undefined);
const LOOK_UP =
  'Look the places up with the tool lookup and not with browser: open, search and read for each, then compare.';
/** How a step that cannot be done is closed, so that the end says why. */
const GIVE_UP = 'A step that cannot be done: close it with skill.close (step, why).';
/** The rules that the last rows did not keep, as code has checked them. */
function notKept({ rules }: TaskJson, rows: readonly RuleRow[]): string | null {
  const broken = rows.flatMap(({ id, state, by }) => {
    const rule = state === 'broken' ? rules.find((r) => r.id === id) : undefined;
    return rule === undefined
      ? []
      : [`"${flat(rule.words, 60)}"${by === undefined ? '' : ` (${flat(by, 60)})`}`];
  });
  const [first] = broken;
  if (first === undefined) return null;
  const more = broken.length === 1 ? '' : ` and ${broken.length - 1} more`;
  return `Not kept so far, by the record: ${first}${more}.`;
}
const leftOut = (task: TaskJson, what: string[]): string[] =>
  what.length === 0 ? [] : [`${listed(what)}: load the skill ${task.name} and read them before you begin.`];
const ruleLine = (r: TaskRule): string => `Rule: ${flat(r.words, Infinity)}`;

/** How the owner's rules are not what they were when the conversation began, the newest last. */
interface News {
  come: string[];
  gone: string[];
}
/** The rules that hold now and that the conversation did not begin with, and those that hold no more (rule 4). */
function newsOfRules(r: Reader, home: HomeRepo, w: { runId: string; bot: string; space: string }): News {
  const none: News = { come: [], gone: [] };
  const session = sessionOf(r, w.runId);
  if (session === null) return none;
  const then = r
    .prepare('SELECT change_id FROM home_changes WHERE created_at <= ? ORDER BY n DESC LIMIT 1')
    .get([session.since])?.['change_id'];
  if (typeof then !== 'string') return none;
  const wordsAt = (view: Parameters<typeof rulesOf>[0]): Map<string, RuleHome> =>
    new Map(rulesOf(view, w.bot, w.space).map((x) => [flat(x.words, Infinity), x.home]));
  const [before, now] = [wordsAt(available(r, home, home.sides(r, then).after)), wordsAt(available(r, home))];
  // One that is not whole here says so.
  const short = (x: string): string => (flat(x).length < x.length ? `${flat(x)} [and more]` : x);
  return {
    come: [...now]
      .filter(([x]) => !before.has(x))
      .map(([x, home]) =>
        home === 'bot_rule'
          ? `New rule of the owner, in force now: ${short(x)}`
          : `New rule of the owner for all bots, in force now, except where a rule for you alone says otherwise: ${short(x)}`,
      ),
    gone: [...before.keys()]
      .filter((x) => !now.has(x))
      .map((x) => `No longer a rule of the owner: ${short(x)}`),
  };
}
/** The newest of each kind, and how many more there are. */
function newsLines({ come, gone }: News, most: number): string[] {
  const newest = (of: string[]): string[] => of.slice(Math.max(0, of.length - most));
  const shown = [...newest(come), ...newest(gone)];
  const more = come.length + gone.length - shown.length;
  return more === 0
    ? shown
    : [...shown, `${more} more of the owner's rules changed since this conversation began.`];
}

const MOST_DOUBTS = 5;
const MOST_TASKS = 12;
/** How much of each part stands in the note. */
export interface Room {
  names: number;
  news: number;
  /** Doubtful sentences with their words, and those that only a number names. */
  sentences: number;
  numbers: number;
  changes: number;
}
const FULL: Room = {
  ...{ names: MOST_TASKS, news: MOST_NEWS, sentences: MOST_DOUBTS },
  ...{ numbers: Infinity, changes: Infinity },
};
const below = (from: number, to: number): number[] =>
  Array.from({ length: from - to }, (_, i) => from - 1 - i);
/** What goes first when it is too much: names of tasks, then the older news, then the sentences beyond the first. */
const ROOMS: readonly Room[] = [
  FULL,
  ...below(MOST_TASKS, 0).map((names) => ({ ...FULL, names })),
  ...below(MOST_NEWS, 0).map((news) => ({ ...FULL, names: 0, news })),
  ...below(MOST_DOUBTS, 1).map((sentences) => ({ ...FULL, names: 0, news: 0, sentences })),
  ...[12, 4, 0].map((n) => ({ names: 0, news: 0, sentences: 1, numbers: n, changes: Math.min(n, 3) })),
];
/**
 * What the model that answers has to decide, in the turn that it runs anyway: which sentences are meant for good, and as
 * what. The candidates are given, so that it picks and makes up nothing.
 */
export function doubtLines(
  doubts: readonly Doubted[],
  tasks: readonly Pick<TaskJson, 'name' | 'title'>[],
  /** What the last answer changed: its number is its place in this list, from 1. */
  changes: readonly string[] = [],
  room: Room = FULL,
): string[] {
  const [first] = doubts;
  if (first === undefined) return [];
  const shown = doubts.filter((d) => d.messageId === first.messageId).slice(0, room.sentences);
  // Nobody has read these either, so each is named, as many as there is room for.
  const rest = doubts.filter((d) => !shown.includes(d));
  const others = Map.groupBy(rest.slice(0, room.numbers), (d) => d.messageId);
  const unnamed = rest.length - Math.min(rest.length, room.numbers);
  const asOf = (g: NonNullable<Doubted['guess']>): string =>
    g.act === undefined
      ? g.home
      : g.act === 'undo'
        ? 'undo'
        : g.act === 'rename'
          ? 'rename_task'
          : g.home === 'task'
            ? 'remove_task'
            : 'remove_rule';
  const sentences = shown.map((d) => {
    const guess =
      d.guess === undefined
        ? ''
        : ` Perhaps ${asOf(d.guess)}${d.guess.task === undefined ? '' : ` of ${d.guess.task}`}.`;
    return `- sentence ${d.n}: "${flat(d.words, 100)}"${guess}`;
  });
  const mayBeText = shown.filter((d) => d.mayBeText === true).map((d) => d.n);
  const names = tasks.slice(0, room.names).map((t) => `${t.name} ("${t.title}")`);
  const left = tasks.length - names.length;
  const more = left === 0 ? '' : names.length === 0 ? `${left}, each among your skills` : ` and ${left} more`;
  const last = changes.slice(0, room.changes);
  return [
    'Decide what the owner means by:',
    ...sentences,
    ...(mayBeText.length === 0
      ? []
      : [
          `Just before, they gave you a text for somebody else, or said that one comes. Sentence ${mayBeText.join(', ')} may still be of that text: then it teaches nothing, and you do with it what they asked. If it speaks to you, it counts.`,
        ]),
    `If it holds from now on and not only now, or takes back what they taught you, call skill.teach with messageIds ["${first.messageId}"], sentence, as, and task where one is meant. as: "task" = a job and how to do it whenever they ask for it; "task_rule" = how one task is done, also a place that comes to it or goes; "bot_rule" = how you always answer or work; "all_bots_rule" = the same said to all bots; "remove_task", "remove_rule", "rename_task", "undo" = only when they speak of the task or rule itself.`,
    ...(last.length === 0
      ? []
      : [
          `Changed last: ${last.map((c, i) => `${i + 1} = ${flat(c, 100)}`).join('; ')}${last.length < changes.length ? ` and ${changes.length - last.length} more` : ''}. When they take back one of these, however they say it, use as "undo" with change = its number; for all of them leave change out.`,
        ]),
    ...(others.size === 0
      ? []
      : [
          `Decide the same way about: ${[...others].map(([id, of]) => `sentence ${of.map((d) => d.n).join(', ')} of ${id}`).join('; ')}.`,
        ]),
    ...(unnamed === 0 ? [] : [`${unnamed} more of their sentences may teach. Read them all the same way.`]),
    `Your tasks: ${tasks.length === 0 ? 'none yet' : `${names.join(', ')}${more}`}.`,
    'If it is a request for now, a question, a wish of the moment, something that others said, or work on the thing itself ("cancel the rental car"), do not call it: just answer. When both can be meant, do the request and take nothing away.',
  ];
}

/**
 * What stands beside the owner's message about tasks: the one that runs, the rules that came since the conversation
 * began, what code has kept of this message, and a sentence that may teach and that code is not sure of.
 */
export function taskNote(
  r: Reader,
  home: HomeRepo,
  w: { runId: string; bot: string; space: string },
  of: { messageIds: readonly string[]; doubts: readonly Doubted[]; changes?: readonly string[] },
): string {
  const view = available(r, home);
  const news = newsOfRules(r, home, w);
  const kept = taughtOf(r, of.messageIds);
  const lines: string[] = [];
  const done = kept.filter((x) => x.state === 'done');
  if (done.length > 0)
    lines.push(
      'What the owner teaches in this message is kept, and they have read the answer to it. Say nothing of it, and answer the rest.',
    );
  if (kept.some((x) => x.state === 'asked'))
    lines.push('The owner was asked on a card which of their tasks or rules they mean. Do not ask again.');
  const open = of.doubts.filter(
    (d) => !kept.some((k) => k.messageId === d.messageId && k.start < d.end && d.start < k.end),
  );
  const settings = open.filter((d) => d.guess?.setting === true);
  const doubts = open.filter((d) => d.guess?.setting !== true);
  const tasks = doubts.length === 0 ? [] : tasksOf(view, w.bot, w.space);
  const after =
    settings.length === 0
      ? []
      : [
          'What the owner says here of your mode, or of what you may do without asking, is a setting and no rule to write down. Change it with the tool for it, or say where they change it.',
        ];
  const textIn = (room: Room): string =>
    [...newsLines(news, room.news), ...lines, ...doubtLines(doubts, tasks, of.changes, room), ...after].join(
      '\n',
    );
  const runs = taskRunsOf(r, w.runId).flatMap((run) => {
    const task = taskOfRun(view, run);
    return task === null ? [] : [{ run, task }];
  });
  const [current] = runs;
  let note = '';
  let ruled: string | null = null;
  let isDone = false;
  // A run whose note is over the limit does not begin, and the owner's message would stay without an answer.
  for (const room of ROOMS) {
    const text = textIn(room);
    if (current === undefined) note = text;
    else {
      const block = blockOf(current.task, current.run, MOST_TOKENS - textTokens(text) - 5);
      note = text === '' ? block : `${block}\n${text}`;
    }
    // The rules of the task that runs are the last to be cut, and before them what it was given.
    if (textTokens(note) > MOST_TOKENS) continue;
    if (current?.task.rules.every((x) => note.includes(ruleLine(x))) === false) continue;
    ruled ??= note;
    isDone = current?.run.inputs.every((x) => note.includes(valueLine(x))) ?? true;
    if (isDone) break;
  }
  // No room is enough for all that was given, so nothing else goes for it.
  return isDone ? note : (ruled ?? note);
}
/** The rules for a part of the work with what else stands beside its order. Each has a room of its own. */
export const noteOfPart = (rules: string | null, note: string): string =>
  [rules ?? '', note].filter((x) => x !== '').join('\n');
