import { sha256Hex } from '@xinu/proto/signing';
import type { CommitInfo } from '../../bots/home-repo.ts';
import { namedTask } from '../route/read.ts';
import { spokenPlainly } from '../route/spoken.ts';
import type { TaskJson, TaskRule } from '../schema/types.ts';
import type { Receipt } from './last.ts';
import type { Doubted } from './proposal.ts';
import type { RuleLine } from './rules.ts';
import { type Unchecked, linesOf } from './unchecked.ts';
import { meant, shared } from './words.ts';

export interface Found {
  task?: TaskJson;
  line?: RuleLine;
  rule: string;
  words: string;
}
export const same = (a: TaskJson, b: TaskJson): boolean => JSON.stringify(a) === JSON.stringify(b);
export const numbered = (steps: TaskJson['steps']): TaskJson['steps'] =>
  steps.map((s, i) => ({ ...s, n: i + 1 }));
/**
 * What each line of a list is called on a screen: by its words, since a number or a name becomes that of the next one when
 * it goes. Of several that say the same each says which of how many it is, so a tap on an older list never takes the other.
 */
function lineIds(texts: readonly string[]): string[] {
  const all = Map.groupBy(texts, (x) => x);
  const seen = new Map<string, number>();
  return texts.map((text) => {
    const id = sha256Hex(text).slice(0, 16);
    const of = all.get(text)?.length ?? 1;
    const n = (seen.get(text) ?? 0) + 1;
    seen.set(text, n);
    return of === 1 ? id : `${id}-${n}-${of}`;
  });
}
/** Whether a name is one of these. A card from before them calls a rule "r1". */
export const isLineId = (id: string): boolean => /^[0-9a-f]{16}(?:-\d+-\d+)?$/.test(id);
export const stepIds = (steps: TaskJson['steps']): string[] => lineIds(steps.map((s) => s.text));
export const ruleIds = (rules: TaskJson['rules']): string[] => lineIds(rules.map((r) => r.words));
/** The rule that a list or a card has shown under this name. */
export const ruleAs = (task: TaskJson, id: string): TaskRule | undefined =>
  task.rules[ruleIds(task.rules).indexOf(id)];
export const titlesIn = (tasks: readonly TaskJson[]): string[] =>
  tasks.flatMap((x) => [x.title, x.name.replaceAll('-', ' ')]);
export const withoutTitles = (words: string, tasks: readonly TaskJson[]): string =>
  titlesIn(tasks).reduce((w, title) => w.replaceAll(new RegExp(escaped(title), 'giu'), ' '), words);
const escaped = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
export const namesIt = (tasks: readonly TaskJson[], words: string, name: string): boolean =>
  titlesIn(tasks.filter((x) => x.name === name)).some((title) =>
    words.toLowerCase().includes(title.toLowerCase()),
  );
export const nothingSaidOf = (words: string): boolean =>
  /(?<!\p{L})(?:that|this|the last|the new|the) rule\s*$/u.test(spokenPlainly(words));
/** The tasks that words like "the one about travel" can mean. */
export const tasksLike = (tasks: readonly TaskJson[], words: string): TaskJson[] => {
  const about = words.replace(/(?<!\p{L})tasks?(?!\p{L})/giu, ' ');
  return tasks.filter((x) => shared(about, `${x.title} ${x.when}`) >= 0.5);
};
/** Every task that the words name. "Van hire Lisbon" is that one alone, though "Van hire" is a part of its name. */
export function tasksNamed(tasks: readonly TaskJson[], words: string): TaskJson[] {
  const name = namedTask(words, tasks);
  const first = tasks.find((x) => x.name === name);
  if (first === undefined) return [];
  const others = tasks.filter((x) => x !== first);
  return [first, ...tasksNamed(others, withoutTitles(words, [first]))];
}
const OF_ANY_TASK = meant(
  'task for good delete cancel stop unlearn thanks vergiss lösche diese aufgabe olvida tarea',
);
/** "Forget that task": it says that one is to go, and nothing of which. */
const saysNoOther = (words: string): boolean => [...meant(words)].every((w) => OF_ANY_TASK.has(w));
/** Whether the owner's words mean this very task. A name that they hold counts more than whatever else is like it. */
export function meansIt(tasks: readonly TaskJson[], words: string, task: TaskJson): boolean {
  const named = tasksNamed(tasks, words);
  if (named.length > 0) return named.length === 1 && named[0]?.id === task.id;
  return tasksLike(tasks, words).some((x) => x.id === task.id) || (tasks.length === 1 && saysNoOther(words));
}
/** The new name in the letters that the owner wrote. */
export function titled(words: string, to: string | undefined): string | null {
  if (to === undefined) return null;
  const at = words.toLowerCase().lastIndexOf(to);
  const said = (at < 0 ? to : words.slice(at, at + to.length)).replace(/^["“'‘]|["”'’]$/gu, '').trim();
  return said === '' ? null : said;
}

/** A genuine ambiguity in the owner's words warrants a question, whatever the thread has read. */
export const isAskedFirst = (w: { tapped?: boolean }, s: { asks?: boolean }): boolean =>
  w.tapped !== true && s.asks === true;

const MOST_LINES = 3;
export function receiptOf(
  change: Receipt['change'],
  info: Pick<CommitInfo, 'changeId'>,
  task: TaskJson,
  notSure: readonly Doubted[] = [],
  /** That a limit is not checked is said however much else is open. */
  unchecked: readonly Unchecked[] = [],
): Receipt {
  const last = linesOf(unchecked, Math.max(1, MOST_LINES - notSure.length));
  const open = [...notSure.slice(0, MOST_LINES - last.length), ...last];
  const lines = open.map(({ what, say, isVault, isLine }) => ({
    text: (isLine === true ? what : `Not sure: ${what}${what.endsWith('?') ? '' : '.'}`).slice(0, 300),
    ...(isVault === true
      ? { action: 'open_vault' as const }
      : // A line that asks for nothing has no button.
        {
          action: 'say' as const,
          ...(isLine === true && say === undefined ? {} : { say: `Change ${task.title}: ${say ?? ''}` }),
        }),
  }));
  return {
    ...{ type: 'receipt', change, version: info.changeId },
    ...{ task: task.id, title: [...task.title].slice(0, 100).join(''), lines },
  };
}
