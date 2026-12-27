import type { Labels, Origin } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { readBot } from './bot-file.ts';
import { changesFrom, changesOf, originsOf } from './home-log.ts';
import type { HomeRepo } from './home-repo.ts';

const OUTSIDE: readonly Origin[] = ['untrusted', 'imported'];
/** Beyond this nobody looks at each of them: the file then counts as text from outside. */
const MOST_CHANGES = 50;

/**
 * Whether a line of this text came with a change whose words were not those of the owner or of a bot that had read
 * nothing from outside. Lines are known by their words: with another bullet, broken in two, put into a sentence or with
 * a word changed it is still the same line. It ends when the owner has written all such lines anew, or taken them out.
 */
export const isFromOutside = (r: Reader, home: HomeRepo, path: string, text: string): boolean =>
  cameFromOutside(r, home, path, text, (all) => all ?? '');

/**
 * Whose words a part of a file is, after a change by `last`. A letter that the owner has changed in a line from outside
 * does not make the line theirs, and neither does taking a change back.
 */
export function originOfPart(r: Reader, home: HomeRepo, path: string, text: string, last: Origin): Origin {
  if (isStrange(last) || !isFromOutside(r, home, path, text)) return last;
  return originsOf(r, path).includes('untrusted') ? 'untrusted' : 'imported';
}

/** The same for what `BOT.yaml` says that a bot is for, in whatever form the file writes it. */
export const isRoleFromOutside = (r: Reader, home: HomeRepo, slug: string, role: string): boolean =>
  cameFromOutside(r, home, `bots/${slug}/BOT.yaml`, role, (text) => {
    try {
      return readBot(text ?? '').file.role;
    } catch (e) {
      if (e instanceof XinuError) return '';
      throw e;
    }
  });

/** `partOf`: what of a file is looked at. */
function cameFromOutside(
  r: Reader,
  home: HomeRepo,
  path: string,
  text: string,
  partOf: (text: string | null | undefined) => string,
): boolean {
  if (text.trim() === '') return false;
  const changes = changesFrom(r, path, OUTSIDE, MOST_CHANGES + 1);
  if (changes.length > MOST_CHANGES) return true;
  const now = wordLines(text);
  return changes.some((id) => {
    try {
      const { before, after } = home.sides(r, id);
      return keepsOf(now, wordLines(partOf(before?.read(path))), wordLines(partOf(after.read(path))));
    } catch (e) {
      // Of a change that is no longer whole nobody knows what it brought.
      if (e instanceof XinuError) return true;
      throw e;
    }
  });
}

/** So many words in a row are nobody's by chance. */
const RUN = 5;
/** A line of fewer words is only known whole. */
const SHORTEST = 3;
/** Whether anything that a change brought is still in the lines of now. What stood there before it is not its own. */
function keepsOf(now: readonly string[][], before: readonly string[][], after: readonly string[][]): boolean {
  const own = new Set(before.map((line) => line.join(' ')));
  const brought = after.filter((line) => !own.has(line.join(' ')));
  const runsBefore = new Set(before.flatMap((line) => runsOf(line, RUN)));
  const runs = new Set(brought.flatMap((line) => runsOf(line, RUN)).filter((run) => !runsBefore.has(run)));
  // A short one inside of a longer line.
  const short = brought.filter((line) => line.length >= SHORTEST && line.length < RUN);
  const whole = new Set(brought.map((line) => line.join(' ')));
  // A line may have been broken in two, so the runs are looked for across the ends of the lines.
  if (runsOf(now.flat(), RUN).some((run) => runs.has(run))) return true;
  return now
    .filter((line) => !own.has(line.join(' ')))
    .some(
      (line) =>
        whole.has(line.join(' ')) ||
        short.some((theirs) => runsOf(line, theirs.length).includes(theirs.join(' '))) ||
        brought.some((theirs) => isNearly(line, theirs)),
    );
}
const runsOf = (words: readonly string[], n: number): string[] =>
  words.length < n
    ? []
    : Array.from({ length: words.length - n + 1 }, (_, i) => words.slice(i, i + n).join(' '));

/** Whether more than three quarters of the words of a line stand in the other one, in the same order. */
function isNearly(line: readonly string[], theirs: readonly string[]): boolean {
  const isMost = (n: number): boolean => n >= SHORTEST && n * 4 > line.length * 3;
  const there = new Set(theirs);
  if (!isMost(line.filter((w) => there.has(w)).length)) return false;
  let row = new Array<number>(theirs.length + 1).fill(0);
  for (const w of line) {
    const next = [0];
    for (const [i, other] of theirs.entries())
      next.push(w === other ? (row[i] ?? 0) + 1 : Math.max(row[i + 1] ?? 0, next[i] ?? 0));
    row = next;
  }
  return isMost(row.at(-1) ?? 0);
}

/** What a text of `home/` brings into a conversation. `space`: the one that it belongs to, when it is of one. */
export const labelsOfText = (o: { outside: boolean; space?: string }): Labels => ({
  ...{ spaces: o.space === undefined ? [] : [o.space], private: false },
  ...{ untrusted: o.outside, privateSources: [] },
});

/** Of one file. Behind so many changes nobody looks for the ones that made it the owner's. */
const MOST_LOOKED_AT = 200;
const isStrange = (o: Origin): boolean => OUTSIDE.includes(o);
/**
 * Whether a file of a skill counts as the words of somebody else. Once such words are there it does, whatever is changed
 * around them, until the owner has written it anew: no line of the stranger's text is left, and most of its words are
 * ones that the owner typed and the stranger's text did not have. Other signs, bullets or another order type no word.
 */
export function isStrangers(r: Reader, home: HomeRepo, path: string): boolean {
  if (!originsOf(r, path).some(isStrange)) return false;
  const changes = changesOf(r, path, MOST_LOOKED_AT);
  if (changes.length === MOST_LOOKED_AT) return true;
  const now = ownPart(home.view(r)?.read(path) ?? '');
  const lines = new Set(wordedLines(now));
  const [strange, typed] = [new Map<string, number>(), new Map<string, number>()];
  try {
    for (const c of changes) {
      const isTheirs = isStrange(c.origin);
      if (!isTheirs && (c.verb !== 'edit' || c.origin !== 'owner' || c.proposalId !== undefined)) continue;
      const { before, after } = home.sides(r, c.commit);
      const text = ownPart(after.read(path) ?? '');
      const words = countWords(text);
      if (isTheirs) {
        if (wordedLines(text).some((line) => lines.has(line))) return true;
        for (const [w, n] of words) strange.set(w, Math.max(n, strange.get(w) ?? 0));
        continue;
      }
      const old = countWords(ownPart(before?.read(path) ?? ''));
      for (const [w, n] of words) typed.set(w, (typed.get(w) ?? 0) + Math.max(0, n - (old.get(w) ?? 0)));
    }
  } catch (e) {
    // Of a change that is no longer whole nobody knows what it brought.
    if (e instanceof XinuError) return true;
    throw e;
  }
  let [all, own] = [0, 0];
  for (const [w, n] of countWords(now)) {
    all += n;
    own += Math.min(Math.max(0, n - (strange.get(w) ?? 0)), typed.get(w) ?? 0);
  }
  return own * 2 <= all;
}

/** One spelling for what reads alike, without the signs that nobody sees: they would make other words of the same ones. */
const plainOf = (text: string): string =>
  text
    .normalize('NFKC')
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .toLowerCase()
    .replace(/\r\n?|[\u2028\u2029]/g, '\n');

/** A text without what its form asks for: the keys above it and the name, which has to stay. */
function ownPart(text: string): string {
  return plainOf(text).replace(/^\uFEFF?---\n[\s\S]*?\n---(?=\n|$)/, (front) =>
    front.replace(/^name:.*$/gm, '').replace(/^\s*[\w-]+:/gm, ''),
  );
}
const SPLIT = new Intl.Segmenter('en', { granularity: 'word' });
/** Also of a language that writes no spaces between them. */
const wordsIn = (text: string): string[] =>
  [...SPLIT.segment(text)].flatMap((s) => (s.isWordLike === true ? [s.segment] : []));
function countWords(text: string): Map<string, number> {
  const found = new Map<string, number>();
  for (const w of wordsIn(text)) found.set(w, (found.get(w) ?? 0) + 1);
  return found;
}
/** By their words alone, so that a full stop or a bullet makes no other line of one. */
const wordedLines = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => wordsIn(line).join(' '))
    .filter((line) => line !== '');
const wordLines = (text: string): string[][] =>
  plainOf(text)
    .split('\n')
    .map(wordsIn)
    .filter((line) => line.length > 0);
