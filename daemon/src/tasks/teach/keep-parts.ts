import { sha256Hex } from '@xinu/proto/signing';
import type { CommitInfo } from '../../bots/home-repo.ts';
import type { Reader } from '../../engine/rows.ts';
import { spokenPlainly } from '../route/spoken.ts';
import type { TaskJson } from '../schema/types.ts';
import type { Receipt } from './last.ts';
import type { Doubted } from './proposal.ts';
import type { RuleLine } from './rules.ts';
import { shared } from './words.ts';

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
 * What each step is called in a list on a screen: by its words, since its number becomes that of the next one when it
 * goes. The second of two that say the same has a number behind it.
 */
export function stepIds(steps: TaskJson['steps']): string[] {
  const seen = new Map<string, number>();
  return steps.map(({ text }) => {
    const id = sha256Hex(text).slice(0, 16);
    const n = (seen.get(id) ?? 0) + 1;
    seen.set(id, n);
    return n === 1 ? id : `${id}-${n}`;
  });
}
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
/** The new name in the letters that the owner wrote. */
export function titled(words: string, to: string | undefined): string | null {
  if (to === undefined) return null;
  const at = words.toLowerCase().lastIndexOf(to);
  const said = (at < 0 ? to : words.slice(at, at + to.length)).replace(/^["“'‘]|["”'’]$/gu, '').trim();
  return said === '' ? null : said;
}

/** One of the owner's rules does not go on words alone once this conversation has read text from outside (R-373). */
export function isTainted(r: Reader, threadId: string): boolean {
  const labels = r.prepare('SELECT labels FROM threads WHERE id = ?').get([threadId])?.['labels'];
  return (JSON.parse(String(labels ?? '{}')) as { untrusted?: boolean }).untrusted === true;
}

const MOST_LINES = 3;
export function receiptOf(
  change: Receipt['change'],
  info: Pick<CommitInfo, 'changeId'>,
  task: TaskJson,
  notSure: readonly Doubted[] = [],
): Receipt {
  const lines = notSure.slice(0, MOST_LINES).map(({ what, say = '', isVault }) => ({
    text: `Not sure: ${what}${what.endsWith('?') ? '' : '.'}`.slice(0, 300),
    ...(isVault === true
      ? { action: 'open_vault' as const }
      : { action: 'say' as const, say: `Change ${task.title}: ${say}` }),
  }));
  return {
    ...{ type: 'receipt', change, version: info.changeId },
    ...{ task: task.id, title: [...task.title].slice(0, 100).join(''), lines },
  };
}
