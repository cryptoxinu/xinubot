import type { Labels, Origin } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { HomeRepo } from './home-repo.ts';
import { changesFrom } from './home-log.ts';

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
export function isFromOutside(r: Reader, home: HomeRepo, path: string, text: string): boolean {
  const now = new Set(linesIn(text));
  if (now.size === 0) return false;
  const changes = changesFrom(r, path, OUTSIDE, MOST_CHANGES + 1);
  if (changes.length > MOST_CHANGES) return true;
  return changes.some((id) => {
    try {
      const { before, after } = home.sides(r, id);
      const old = new Set(linesIn(before?.read(path)));
      return linesIn(after.read(path)).some((line) => now.has(line) && !old.has(line));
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
