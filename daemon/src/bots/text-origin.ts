import type { Labels, Origin } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { readBot } from './bot-file.ts';
import { changesFrom, changesOf, originsOf } from './home-log.ts';
import type { HomeRepo } from './home-repo.ts';

const OUTSIDE: readonly Origin[] = ['untrusted', 'imported'];
/** Beyond this nobody looks at each of them: the file then counts as text from outside. */
const MOST_CHANGES = 50;

const linesIn = (text: string | null | undefined): string[] =>
  (text ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '');

/**
 * Whether a line of this text came with a change whose words were not those of the owner or of a bot that had read
 * nothing from outside. It ends when the owner has written all such lines anew, or taken them out.
 */
export const isFromOutside = (r: Reader, home: HomeRepo, path: string, text: string): boolean =>
  cameFromOutside(r, home, path, linesIn(text), linesIn);

/** The same for what `BOT.yaml` says that a bot is for, in whatever form the file writes it. */
export const isRoleFromOutside = (r: Reader, home: HomeRepo, slug: string, role: string): boolean =>
  cameFromOutside(r, home, `bots/${slug}/BOT.yaml`, role === '' ? [] : [role], (text) => {
    try {
      return [readBot(text ?? '').file.role];
    } catch (e) {
      if (e instanceof XinuError) return [];
      throw e;
    }
  });

/** `partsOf`: what of a text is looked at. */
function cameFromOutside(
  r: Reader,
  home: HomeRepo,
  path: string,
  parts: readonly string[],
  partsOf: (text: string | null | undefined) => string[],
): boolean {
  const now = new Set(parts);
  if (now.size === 0) return false;
  const changes = changesFrom(r, path, OUTSIDE, MOST_CHANGES + 1);
  if (changes.length > MOST_CHANGES) return true;
  return changes.some((id) => {
    try {
      const { before, after } = home.sides(r, id);
      const old = new Set(partsOf(before?.read(path)));
      return partsOf(after.read(path)).some((line) => now.has(line) && !old.has(line));
    } catch (e) {
      // Of a change that is no longer whole nobody knows what it brought.
      if (e instanceof XinuError) return true;
      throw e;
    }
  });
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

/** A text without what its form asks for: the keys above it and the name, which has to stay. */
function ownPart(text: string): string {
  const all = text.normalize('NFKC').toLowerCase().replace(/\r\n?/g, '\n');
  return all.replace(/^\uFEFF?---\n[\s\S]*?\n---(?=\n|$)/, (front) =>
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
