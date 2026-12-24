import type { HomeRepo } from '../bots/home-repo.ts';
import type { Reader } from '../engine/rows.ts';
import { textTokens } from '../prompt/estimate.ts';
import { sessionOf } from '../skills/hints.ts';
import { type TaskRun, taskRunsOf } from './pick/runs.ts';
import { shownValue } from './inputs/resolve.ts';
import type { TaskJson } from './schema/types.ts';
import { taskAt } from './teach/files.ts';
import { rulesOf } from './teach/rules.ts';
import type { Placed } from './teach/keep.ts';
import { taughtOf } from './teach/taught.ts';

/** Below `TASK_TOKENS`, over which a run does not begin. */
const MOST_TOKENS = 650;
const MOST_NEWS = 6;
const flat = (s: string, max = 300): string => s.replace(/\s+/g, ' ').trim().slice(0, max);

/** The task that a run works on, as it stands beside the message: the owner's rules whole, the steps as short as it takes. */
export function blockOf(task: TaskJson, run: Pick<TaskRun, 'inputs' | 'missing'>, most: number): string {
  const { rules, steps } = task;
  const text = (words: number, shown: number): string =>
    [
      `The owner asks for "${task.title}" (${task.name}), which they taught you. Do it as they said.`,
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
            `Still missing: ${run.missing.join(', ')}. Take what the message says of it. Otherwise ask for all of it in one question with ask_owner; there is no second one.`,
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
  const wordsAt = (view: Parameters<typeof rulesOf>[0]): Set<string> =>
    new Set(rulesOf(view, w.bot, w.space).map((x) => flat(x.words)));
  const [before, now] = [wordsAt(home.sides(r, then).after), wordsAt(home.view(r))];
  const [come, gone] = [[...now].filter((x) => !before.has(x)), [...before].filter((x) => !now.has(x))];
  return [
    ...come.slice(-MOST_NEWS).map((x) => `New rule of the owner, in force now: ${x}`),
    ...gone.slice(-MOST_NEWS).map((x) => `No longer a rule of the owner: ${x}`),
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
  of: { messageIds: readonly string[]; statements: readonly Placed[] },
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
  const doubtful = of.statements.filter(
    (s) =>
      !s.sure &&
      s.setting !== true &&
      s.act === undefined &&
      ['task', 'task_rule', 'bot_rule', 'all_bots_rule'].includes(s.home) &&
      !kept.some((k) => k.messageId === s.messageId && k.start < s.end && s.start < k.end),
  );
  const act = of.statements.find(
    (s) => s.act !== undefined && !kept.some((k) => k.messageId === s.messageId && k.start === s.start),
  );
  if (act !== undefined)
    lines.push(
      `The owner may want something that they taught you gone, renamed or as it was before. If they mean that, call skill.teach with messageIds ["${act.messageId}"]. If they mean something else, do that.`,
    );
  const [first] = doubtful;
  if (first !== undefined)
    lines.push(
      `The owner may be teaching you something for good here. If they mean it for every time and not for now alone, call skill.teach with messageIds ["${first.messageId}"]${first.task === undefined ? '' : ` and task "${first.task}"`}, and nothing else is needed. If they mean it for now, just do it.`,
    );
  if (of.statements.some((s) => s.setting === true))
    lines.push(
      'What the owner says here of your mode, or of what you may do without asking, is a setting and no rule to write down. Change it with the tool for it, or say where they change it.',
    );
  const text = lines.join('\n');
  const runs = taskRunsOf(r, w.runId).flatMap((run) => {
    const task = taskAt(view, w.bot, run.task);
    return task === null ? [] : [{ run, task }];
  });
  const [current] = runs;
  if (current === undefined) return text;
  const block = blockOf(current.task, current.run, MOST_TOKENS - textTokens(text) - 5);
  return text === '' ? block : `${block}\n${text}`;
}
