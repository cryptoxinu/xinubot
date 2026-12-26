import type { HomeRepo } from '../bots/home-repo.ts';
import type { Reader } from '../engine/rows.ts';
import { textTokens } from '../prompt/estimate.ts';
import { sessionOf } from '../skills/hints.ts';
import { type TaskRun, taskRunsOf } from './pick/runs.ts';
import { shownValue } from './inputs/resolve.ts';
import type { TaskJson } from './schema/types.ts';
import { type RuleHome, rulesOf } from './teach/rules.ts';
import type { Doubted } from './teach/teacher.ts';
import { taskOf, tasksOf } from './teach/files.ts';
import { taughtOf } from './teach/taught.ts';

/** Below `TASK_TOKENS`, over which a run does not begin. */
const MOST_TOKENS = 650;
const MOST_NEWS = 6;
/** In one line. A long one ends with a whole word, as the half of a value that is found later would stay. */
function flat(s: string, max = 300): string {
  const line = s.replace(/\s+/g, ' ').trim();
  return line.length <= max ? line : line.slice(0, line.lastIndexOf(' ', max)).slice(0, max);
}

/**
 * The task that a message names or a run works on, as it stands beside the message: the owner's rules whole, the steps
 * as short as it takes. Whether it is asked for, only the message says.
 */
export function blockOf(task: TaskJson, run: Pick<TaskRun, 'inputs' | 'missing'>, most: number): string {
  const { rules, steps } = task;
  const text = (words: number, shown: number): string =>
    [
      `A task that the owner taught you: "${task.title}" (${task.name}). When their message asks for it, do it as they said. When it only speaks of it, or says that it is not wanted now, answer that and do not run it.`,
      ...(task.sources.length === 0
        ? []
        : [`Where: ${task.sources.map((s) => flat(s.label, 80)).join('; ')}`]),
      ...(steps.length === 0
        ? []
        : [
            `Steps${task.exact ? ', in exactly this order' : ''}: ${steps
              .map((s) => `${s.n}. ${s.text.split(/\s+/).slice(0, words).join(' ')}`.trim())
              .join('; ')}`,
          ]),
      ...rules.slice(0, shown).map((r) => `Rule: ${flat(r.words)}`),
      ...(rules.length > shown
        ? [`${rules.length - shown} more rules: load the skill ${task.name} and read them before you begin.`]
        : []),
      ...run.inputs.map((i) => `${i.name}: ${shownValue(i.value)} (from: ${i.from})`),
      ...(run.missing.length === 0
        ? []
        : [
            `Still missing: ${run.missing.join(', ')}. When you do the task, take what the message says of it. Otherwise ask for all of it in one question with ask_owner; there is no second one.`,
          ]),
    ].join('\n');
  for (const words of [40, 12, 6, 0]) {
    const block = text(words, rules.length);
    if (textTokens(block) <= most) return block;
  }
  let shown = rules.length;
  while (shown > 0 && textTokens(text(0, shown)) > most) shown -= 1;
  return text(0, shown);
}

/** The rules that hold now and that the conversation did not begin with, and those that hold no more (rule 4). */
function newsOfRules(r: Reader, home: HomeRepo, w: { runId: string; bot: string; space: string }): string[] {
  const session = sessionOf(r, w.runId);
  if (session === null) return [];
  const then = r
    .prepare('SELECT change_id FROM home_changes WHERE created_at <= ? ORDER BY n DESC LIMIT 1')
    .get([session.since])?.['change_id'];
  if (typeof then !== 'string') return [];
  const wordsAt = (view: Parameters<typeof rulesOf>[0]): Map<string, RuleHome> =>
    new Map(rulesOf(view, w.bot, w.space).map((x) => [flat(x.words), x.home]));
  const [before, now] = [wordsAt(home.sides(r, then).after), wordsAt(home.view(r))];
  const [come, gone] = [
    [...now].filter(([x]) => !before.has(x)),
    [...before.keys()].filter((x) => !now.has(x)),
  ];
  return [
    ...come
      .slice(-MOST_NEWS)
      .map(([x, home]) =>
        home === 'bot_rule'
          ? `New rule of the owner, in force now: ${x}`
          : `New rule of the owner for all bots, in force now, except where a rule for you alone says otherwise: ${x}`,
      ),
    ...gone.slice(-MOST_NEWS).map((x) => `No longer a rule of the owner: ${x}`),
  ];
}

const MOST_DOUBTS = 5;
const MOST_TASKS = 12;
/**
 * What the model that answers has to decide, in the turn that it runs anyway: which sentences are meant for good, and as
 * what. The candidates are given, so that it picks and makes up nothing.
 */
export function doubtLines(
  doubts: readonly Doubted[],
  tasks: readonly Pick<TaskJson, 'name' | 'title'>[],
  /** What the last answer changed: its number is its place in this list, from 1. */
  changes: readonly string[] = [],
): string[] {
  const [first] = doubts;
  if (first === undefined) return [];
  const shown = doubts.filter((d) => d.messageId === first.messageId).slice(0, MOST_DOUBTS);
  // Nobody has read these either, so each is named, however many there are.
  const others = Map.groupBy(
    doubts.filter((d) => !shown.includes(d)),
    (d) => d.messageId,
  );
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
  const names = tasks.slice(0, MOST_TASKS).map((t) => `${t.name} ("${t.title}")`);
  const more = tasks.length > MOST_TASKS ? ` and ${tasks.length - MOST_TASKS} more` : '';
  return [
    'Decide what the owner means by:',
    ...sentences,
    ...(mayBeText.length === 0
      ? []
      : [
          `Just before, they gave you a text for somebody else, or said that one comes. Sentence ${mayBeText.join(', ')} may still be of that text: then it teaches nothing, and you do with it what they asked. If it speaks to you, it counts.`,
        ]),
    `If it holds from now on and not only now, or takes back what they taught you, call skill.teach with messageIds ["${first.messageId}"], sentence, as, and task where one is meant. as: "task" = a job and how to do it whenever they ask for it; "task_rule" = how one task is done, also a place that comes to it or goes; "bot_rule" = how you always answer or work; "all_bots_rule" = the same said to all bots; "remove_task", "remove_rule", "rename_task", "undo" = only when they speak of the task or rule itself.`,
    ...(changes.length === 0
      ? []
      : [
          `Changed last: ${changes.map((c, i) => `${i + 1} = ${flat(c, 100)}`).join('; ')}. When they take back one of these, however they say it, use as "undo" with change = its number; for all of them leave change out.`,
        ]),
    ...(others.size === 0
      ? []
      : [
          `Decide the same way about: ${[...others].map(([id, of]) => `sentence ${of.map((d) => d.n).join(', ')} of ${id}`).join('; ')}.`,
        ]),
    `Your tasks: ${names.length === 0 ? 'none yet' : `${names.join(', ')}${more}`}.`,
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
  const view = home.view(r);
  const news = newsOfRules(r, home, w);
  const kept = taughtOf(r, of.messageIds);
  const lines = [...news];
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
  if (doubts.length > 0) lines.push(...doubtLines(doubts, tasksOf(view, w.bot, w.space), of.changes));
  if (settings.length > 0)
    lines.push(
      'What the owner says here of your mode, or of what you may do without asking, is a setting and no rule to write down. Change it with the tool for it, or say where they change it.',
    );
  const text = lines.join('\n');
  const runs = taskRunsOf(r, w.runId).flatMap((run) => {
    const task = taskOf(view, w.bot, run.task);
    return task === null ? [] : [{ run, task }];
  });
  const [current] = runs;
  if (current === undefined) return text;
  const block = blockOf(current.task, current.run, MOST_TOKENS - textTokens(text) - 5);
  return text === '' ? block : `${block}\n${text}`;
}
