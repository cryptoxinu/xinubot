import { sha256Hex } from '@xinu/proto/signing';
import type { CommitInfo } from '../../bots/home-repo.ts';
import type { Reader } from '../../engine/rows.ts';
import { spokenPlainly } from '../route/spoken.ts';
import type { TaskJson, TaskRule } from '../schema/types.ts';
import type { Receipt } from './last.ts';
import type { Doubted } from './proposal.ts';
import type { RuleLine } from './rules.ts';
import { unclearIn } from './checks.ts';
import { voiced } from './voice.ts';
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

/** The rules that came with a change and that can be read two ways: that nothing checks them, and what each reading is. */
export const uncheckedIn = (was: TaskJson | null, is: TaskJson): Doubted[] =>
  is.rules
    .filter((r) => was?.rules.some((x) => x.words === r.words) !== true)
    .flatMap((r) => {
      const [least, most] = unclearIn(r.words, is.sources)?.readings ?? [];
      if (least === undefined || most === undefined) return [];
      const rule = voiced(r.words)
        .replace(/\s+/gu, ' ')
        .replace(/[\s.!]+$/u, '');
      const said = rule.length <= 120 ? rule : `${rule.slice(0, 119)}…`;
      const first = `${least.say.charAt(0).toUpperCase()}${least.say.slice(1)}`;
      return [
        {
          what: `"${said}" can be read two ways, so it is not checked automatically. ${first}?`,
          ...{ say: least.say, isLine: true as const },
        },
        { what: `Or ${most.say}?`, say: most.say, isLine: true as const },
      ];
    });

const MOST_LINES = 3;
export function receiptOf(
  change: Receipt['change'],
  info: Pick<CommitInfo, 'changeId'>,
  task: TaskJson,
  notSure: readonly Doubted[] = [],
  /** That a rule is not checked is said however much else is open. */
  unchecked: readonly Doubted[] = [],
): Receipt {
  const open = [...notSure.slice(0, unchecked.length > 0 ? MOST_LINES - 1 : MOST_LINES), ...unchecked];
  const lines = open.slice(0, MOST_LINES).map(({ what, say = '', isVault, isLine }) => ({
    text: (isLine === true ? what : `Not sure: ${what}${what.endsWith('?') ? '' : '.'}`).slice(0, 300),
    ...(isVault === true
      ? { action: 'open_vault' as const }
      : { action: 'say' as const, say: `Change ${task.title}: ${say}` }),
  }));
  return {
    ...{ type: 'receipt', change, version: info.changeId },
    ...{ task: task.id, title: [...task.title].slice(0, 100).join(''), lines },
  };
}
