import type { HomeFile, HomeView } from '../../bots/home-repo.ts';
import { type JournalLine, journalText, readJournal } from '../../memory/notes.ts';
import type { Home } from '../schema/types.ts';
import { takesThePlaceOf } from './matter.ts';

export type RuleHome = Extract<Home, 'bot_rule' | 'all_bots_rule'>;
export const STANDING = 'owner/STANDING.md';
export const fileOfRules = (home: RuleHome, bot: string): string =>
  home === 'all_bots_rule' ? STANDING : `bots/${bot}/corrections.md`;

/** One rule of the owner that is no part of a task. */
export interface RuleLine {
  home: RuleHome;
  /** The line as it stands in its file. */
  line: string;
  words: string;
}
const letters = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const oneLine = (s: string): string => s.replace(/[{}\s]+/g, ' ').trim();

/** The rules of a bot in one space, and those of the owner for all bots. */
export function rulesOf(view: HomeView | null, bot: string, space: string): RuleLine[] {
  const own = (view?.read(fileOfRules('bot_rule', bot)) ?? '').split('\n').flatMap((line): RuleLine[] => {
    const [read] = readJournal(line);
    return read === undefined || read.space !== space || read.origin !== 'owner'
      ? []
      : [{ home: 'bot_rule', line, words: read.text }];
  });
  const all = (view?.read(STANDING) ?? '').split('\n').flatMap((line): RuleLine[] => {
    const words = line.replace(/^\s*[-*]\s*/u, '').trim();
    return words === '' || words.startsWith('#') ? [] : [{ home: 'all_bots_rule', line, words }];
  });
  return [...own, ...all];
}

/**
 * The rules that a newer one on the same matter ends. One for this bot leaves those for all bots alone, for they hold for
 * the others; one for all bots ends that of the bot which is told as well.
 */
export const endedBy = (
  view: HomeView | null,
  bot: string,
  home: RuleHome,
  l: { space: string; words: string },
): RuleLine[] =>
  rulesOf(view, bot, l.space).filter(
    (r) => (r.home === home || home === 'all_bots_rule') && takesThePlaceOf(l.words, r.words),
  );
/** The file with one more rule, without those that it ends. The same rule said twice stands there once, in its new words. */
export function withRuleLine(
  view: HomeView | null,
  bot: string,
  home: RuleHome,
  l: Pick<JournalLine, 'time' | 'space'> & { words: string; messageId: string },
  ended: readonly RuleLine[] = [],
): HomeFile {
  const path = fileOfRules(home, bot);
  const text = oneLine(l.words);
  const line =
    home === 'all_bots_rule'
      ? `- ${text}`
      : journalText({ time: l.time, space: l.space, text, sources: [l.messageId], origin: 'owner' });
  const same = rulesOf(view, bot, l.space).filter(
    (r) => r.home === home && letters(r.words) === letters(text),
  );
  const gone = [...same, ...ended.filter((r) => r.home === home)];
  const before = (view?.read(path) ?? '').split('\n').filter((x) => !gone.some((r) => r.line === x));
  return { path, text: `${before.join('\n').trimEnd()}\n${line}\n`.replace(/^\n+/u, '') };
}
export function withoutRuleLine(view: HomeView | null, bot: string, r: RuleLine): HomeFile {
  const path = fileOfRules(r.home, bot);
  const lines = (view?.read(path) ?? '').split('\n');
  const at = lines.indexOf(r.line);
  return { path, text: lines.filter((_, i) => i !== at).join('\n') };
}
/** The file of a bot without several of its lines. None, no file. */
export function withoutRuleLines(view: HomeView | null, bot: string, gone: readonly RuleLine[]): HomeFile[] {
  return [...Map.groupBy(gone, (r) => fileOfRules(r.home, bot))].map(([path, lines]) => ({
    path,
    text: (view?.read(path) ?? '')
      .split('\n')
      .filter((x) => !lines.some((l) => l.line === x))
      .join('\n'),
  }));
}

/**
 * What takes one change of the rules back line by line, where later lines keep the whole file from going back: a line that
 * came goes, and one that went comes back at the end.
 */
export function rulesBack(
  now: HomeView | null,
  {
    change,
    before,
    after,
  }: { change: { paths: readonly string[] }; before: HomeView | null; after: HomeView },
): HomeFile[] {
  return change.paths.flatMap((path): HomeFile[] => {
    const [was, is, has] = [before, after, now].map((v) =>
      (v?.read(path) ?? '').split('\n').filter((x) => x !== ''),
    );
    if (was === undefined || is === undefined || has === undefined) return [];
    const came = is.filter((x) => !was.includes(x) && has.includes(x));
    const went = was.filter((x) => !is.includes(x) && !has.includes(x));
    if (came.length === 0 && went.length === 0) return [];
    return [{ path, text: `${[...has.filter((x) => !came.includes(x)), ...went].join('\n')}\n` }];
  });
}
