import type { Labels, Origin } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { readBot } from './bot-file.ts';
import { changesFrom } from './home-log.ts';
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
