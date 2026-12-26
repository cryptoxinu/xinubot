import type { HomeFile, HomeView } from '../../bots/home-repo.ts';
import { readJournal } from '../../memory/notes.ts';
import { takesThePlaceOf } from './matter.ts';
import { listed } from './receipt.ts';
import { STANDING, fileOfRules } from './rules.ts';

/** A bot as the owner calls it. */
export interface Named {
  slug: string;
  name: string;
}
/** A bot with rules of its own on the matter of a rule for all bots, in whichever of its spaces. */
export interface Keeper extends Named {
  /** The lines as they stand in its file. */
  lines: string[];
}
const linesIn = (view: HomeView | null, path: string): string[] => (view?.read(path) ?? '').split('\n');

/** What the narrower rule is for: these bots go by their own and not by the one for all (R-529, point 5). */
export function keepersOf(view: HomeView | null, bots: readonly Named[], words: string): Keeper[] {
  return bots.flatMap(({ slug, name }) => {
    const lines = linesIn(view, fileOfRules('bot_rule', slug)).filter((line) => {
      const [read] = readJournal(line);
      return read?.origin === 'owner' && takesThePlaceOf(words, read.text);
    });
    return lines.length === 0 ? [] : [{ slug, name, lines }];
  });
}
/** The rules for all bots that came with a change, without the dash before them. */
export function forAllIn(before: HomeView | null, after: HomeView | null): string[] {
  const was = linesIn(before, STANDING);
  return linesIn(after, STANDING).flatMap((line) =>
    line.startsWith('- ') && !was.includes(line) ? [line.slice(2)] : [],
  );
}
/** The files of these bots without those lines. */
export const withoutKept = (view: HomeView | null, keepers: readonly Keeper[]): HomeFile[] =>
  keepers.map(({ slug, lines }) => {
    const path = fileOfRules('bot_rule', slug);
    return {
      path,
      text: linesIn(view, path)
        .filter((x) => !lines.includes(x))
        .join('\n'),
    };
  });

const MOST_NAMES = 3;
function namesOf(bots: readonly Named[]): string {
  const more = bots.length - MOST_NAMES;
  const names = bots.slice(0, MOST_NAMES).map((b) => b.name);
  return listed(more > 0 ? [...names, `${more} more`] : names);
}
const apart = (all: readonly Named[], speaker: string) => ({
  others: all.filter((b) => b.slug !== speaker),
  isIn: all.some((b) => b.slug === speaker),
});
/** "Dr. Eggbot keeps its own rule." No word of the rule: it can be of a space that this talk is not in. */
export function sayKept(keepers: readonly Named[], speaker: string): string {
  const { others, isIn } = apart(keepers, speaker);
  if (others.length === 0) return isIn ? 'I keep my own rule in another space.' : '';
  const keep = others.length === 1 ? 'keeps its own rule' : 'keep their own rules';
  return `${namesOf(others)} ${keep}${isIn ? ', and I keep mine in another space' : ''}.`;
}
/** After the tap that lets the rule hold for them too. */
export function sayApplied(keepers: readonly Named[], speaker: string): string {
  const { others, isIn } = apart(keepers, speaker);
  if (others.length === 0) return 'I go by that rule in every space now.';
  const who = isIn ? `${namesOf(others)} and I` : namesOf(others);
  return `${who} ${others.length === 1 && !isIn ? 'goes' : 'go'} by that rule too now.`;
}
/** After an Undo of that. */
export const sayOwnAgain = (bots: readonly Named[]): string =>
  `${namesOf(bots)} ${bots.length === 1 ? 'goes by its own rule' : 'go by their own rules'} again.`;

/** The other bots whose rules a change touched. */
export const othersIn = (paths: readonly string[], speaker: string, bots: readonly Named[]): Named[] =>
  paths.flatMap((path) => {
    const slug = /^bots\/([^/]+)\/corrections\.md$/u.exec(path)?.[1];
    if (slug === undefined || slug === speaker) return [];
    return [bots.find((b) => b.slug === slug) ?? { slug, name: slug }];
  });
