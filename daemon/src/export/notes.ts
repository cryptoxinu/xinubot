import { spaceOfLine, spacesOfName } from '../bots/file-spaces.ts';
import { readCommit } from '../bots/git/commits.ts';
import { Repository } from '../bots/git/branch.ts';
import { filesUnder } from '../bots/git/trees.ts';
import { HOME_FOLDERS, botOf, kindOf } from '../bots/home-paths.ts';
import type { HomeView } from '../bots/home-repo.ts';
import type { Reader } from '../engine/rows.ts';
import { spacesOf } from '../policy/settings.ts';
import { SETTINGS } from './what.ts';

export interface Note {
  /** As it stands in `home/`. */
  path: string;
  text: string;
}
export interface NotesFound {
  notes: Note[];
  /** Files and lines of which nobody can tell the space. The export of Personal has them (R-533). */
  unknown: number;
}

/** The spaces in which each bot works. */
export type Works = Readonly<Record<string, readonly string[]>>;
/**
 * Asked in the daemon itself: how a rule of the owner stands hangs on what Xinu Host has said, and no copy of the
 * database holds that.
 */
export function worksOf(r: Reader, home: HomeView | null): Works {
  const bots = new Set((home?.list('bots') ?? []).flatMap((path) => botOf(path) ?? []));
  return Object.fromEntries([...bots].map((bot) => [bot, spacesOf(r, bot)]));
}

/** The space whose export takes what belongs to no single one. */
export const HOME_SPACE = 'personal';

/**
 * The files of `home/` that belong to a space, as they were at a commit (E3). It reads the objects of that commit alone,
 * so what is written meanwhile changes nothing.
 */
export function notesOf(
  r: Reader,
  o: { git: string; commit: string; space: string; works: Works },
): NotesFound {
  const { objects } = new Repository(o.git);
  const files = filesUnder(objects, readCommit(objects, o.commit).tree);
  const read = (path: string): string | null => {
    const oid = files.get(path);
    return oid === undefined ? null : objects.body(oid, 'blob').toString('utf8');
  };
  const works = (bot: string): string[] => [...(o.works[bot] ?? [])];
  const where = {
    home: { view: () => ({ read }) },
    roster: { find: (_: Reader, bot: string) => ({ rights: { spaces: works(bot) } }) },
  };
  const found: NotesFound = { notes: [], unknown: 0 };
  for (const path of files.keys()) {
    const kind = kindOf(path);
    if (kind === null || SETTINGS.has(kind) || !HOME_FOLDERS.some((f) => path.startsWith(`${f}/`))) continue;
    const text = read(path) ?? '';
    if (text.trim() === '') continue;
    if (kind === 'journal' || kind === 'corrections') {
      const only = works(path.split('/')[1] ?? '');
      const { mine, unknown } = linesOf(text, o.space, only.length === 1 ? (only[0] ?? null) : null);
      if (mine !== null) found.notes.push({ path, text: mine });
      found.unknown += unknown;
      continue;
    }
    const spaces = spacesOfName(r, where, path);
    const [of = null] = spaces?.length === 1 ? spaces : [];
    if (of === o.space || (of === null && o.space === HOME_SPACE)) found.notes.push({ path, text });
    else if (of === null) found.unknown += 1;
  }
  return found;
}

/** Of a file whose lines name their space, the lines of one. A line under another belongs to it. */
function linesOf(
  text: string,
  space: string,
  /** Where a line without a mark belongs; null: nobody knows. */
  unmarked: string | null,
): { mine: string | null; unknown: number } {
  const mine: string[] = [];
  let [of, unknown, has]: [string | null, number, boolean] = [null, 0, false];
  for (const line of text.split('\n')) {
    if (line.startsWith('#') || line.trim() === '') {
      mine.push(line);
      continue;
    }
    const isUnder = /^\s/.test(line);
    const named = spaceOfLine(line);
    if (!isUnder || named !== null) {
      of = named ?? unmarked;
      if (of === null && space !== HOME_SPACE) unknown += 1;
    }
    if (of !== space && !(of === null && space === HOME_SPACE)) continue;
    mine.push(line);
    has = true;
  }
  return { mine: has ? mine.join('\n').replace(/\n{3,}/g, '\n\n') : null, unknown };
}
