import type { Reader } from '../engine/rows.ts';
import { frontOf } from './front-matter.ts';
import { botOf, kindOf, spaceOf } from './home-paths.ts';
import type { HomeFile, HomeRepo } from './home-repo.ts';
import type { Roster } from './roster.ts';

/** The value of `space` that a text names, when it can be read. */
function said(text: string | null, read: (text: string) => unknown): string[] {
  if (text === null) return [];
  try {
    const space = (read(text) as { space?: unknown } | null)?.space;
    return typeof space === 'string' ? [space] : [];
  } catch {
    return []; // Whoever wrote it so is told when it is checked. Here it names no space.
  }
}

/**
 * The spaces whose chats may show a change of these files: the one that a text belongs to, all those of the bot for a
 * text that it has everywhere, null for one that every bot reads. Texts of two spaces go together into no chat.
 */
export function spacesOfFiles(
  r: Reader,
  o: { home: HomeRepo; roster: Roster },
  files: readonly HomeFile[],
  /** Of a bot that is not there yet. */
  ofNew?: readonly string[],
): string[] | null {
  const view = o.home.view(r);
  const bots = new Map(o.roster.all(r).map((b) => [b.slug, b.rights.spaces]));
  const both = (path: string): (string | null)[] => [
    view?.read(path) ?? null,
    files.find((f) => f.path === path)?.text ?? null,
  ];
  function spacesOf(path: string): readonly string[] | null {
    const space = spaceOf(path) ?? /^bots\/[^/]+\/memory\/([^/]+)\//.exec(path)?.[1];
    if (space !== undefined) return [space];
    const bot = botOf(path);
    if (bot === null) return null;
    const kind = kindOf(path);
    const job = kind === 'automation' ? path.split('/').slice(0, 4).join('/') : '';
    const named =
      kind === 'note'
        ? both(path).flatMap((x) => said(x, frontOf))
        : kind === 'automation'
          ? both(`${job}/automation.json`).flatMap((x) => said(x, JSON.parse))
          : [];
    const [first] = named;
    if (first !== undefined) return named.every((s) => s === first) ? [first] : [];
    return bots.get(bot) ?? ofNew ?? null;
  }
  let all: readonly string[] | null = null;
  for (const { path } of files) {
    if (both(path).every((x) => (x ?? '') === '')) continue;
    const some = spacesOf(path);
    if (some !== null) all = all === null ? some : all.filter((s) => some.includes(s));
  }
  return all === null ? null : [...all];
}
