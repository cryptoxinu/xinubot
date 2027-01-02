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

/** A change of the rules with the files as they were before and after it. */
interface Sides {
  change: { paths: readonly string[] };
  before: HomeView | null;
  after: HomeView;
}
const linesIn = (view: HomeView | null, path: string): string[] =>
  (view?.read(path) ?? '').split('\n').filter((x) => x !== '');
/** What a line says, and the space that it is for; null for all of them. */
function saidIn(path: string, line: string): { words: string; space: string | null } {
  const [read] = path === STANDING ? [] : readJournal(line);
  return read === undefined
    ? { words: line.replace(/^\s*[-*]\s*/u, ''), space: null }
    : { words: read.text, space: read.space };
}
/**
 * Whether a rule that came after a change holds in the place of a line that the change took out. One for all bots does so
 * only where it ended what this bot had of its own: beside a rule of its own that still holds, it says nothing (R-529).
 */
function isEnded(now: HomeView | null, { before, after }: Sides, path: string, line: string): boolean {
  const old = saidIn(path, line);
  const [was, is, has] = [linesIn(before, path), linesIn(after, path), linesIn(now, path)];
  const isOwn = is.some((x) => !was.includes(x) && has.includes(x));
  const homes = isOwn || path === STANDING ? [path] : [path, STANDING];
  return homes.some((home) => {
    const then = linesIn(after, home);
    return linesIn(now, home)
      .filter((x) => !then.includes(x))
      .map((x) => saidIn(home, x))
      .some(
        (x) =>
          (x.space === null || x.space === old.space) &&
          (letters(x.words) === letters(old.words) || takesThePlaceOf(x.words, old.words)),
      );
  });
}
/** Whether these files bring a rule back that a newer one has ended. */
export const bringsBackEnded = (now: HomeView | null, sides: Sides, files: readonly HomeFile[]): boolean =>
  files.some(({ path, text }) => {
    const has = linesIn(now, path);
    return (text ?? '').split('\n').some((x) => x !== '' && !has.includes(x) && isEnded(now, sides, path, x));
  });

/**
 * What takes one change of the rules back line by line, where later lines keep the whole file from going back: a line that
 * came goes, and one that went comes back at the end, unless a newer rule holds in its place.
 */
export function rulesBack(now: HomeView | null, sides: Sides): HomeFile[] {
  const { change, before, after } = sides;
  return change.paths.flatMap((path): HomeFile[] => {
    const [was, is, has] = [linesIn(before, path), linesIn(after, path), linesIn(now, path)];
    const came = is.filter((x) => !was.includes(x) && has.includes(x));
    const went = was.filter((x) => !is.includes(x) && !has.includes(x) && !isEnded(now, sides, path, x));
    if (came.length === 0 && went.length === 0) return [];
    return [{ path, text: `${[...has.filter((x) => !came.includes(x)), ...went].join('\n')}\n` }];
  });
}
