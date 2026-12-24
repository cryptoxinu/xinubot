import type { Reader } from '../engine/rows.ts';
import { frontOf } from './front-matter.ts';
import { diffOf } from './git/lines.ts';
import { botOf, kindOf, spaceOf } from './home-paths.ts';
import type { HomeFile, HomeRepo } from './home-repo.ts';
import type { Roster } from './roster.ts';

/** The space that a line of `corrections.md` or of a journal names: `- 09:30 [work] ...`. */
export const spaceOfLine = (line: string): string | null =>
  /^\s*(?:-\s*)?(?:\d\d:\d\d\s+)?\[([a-z]+)\]/.exec(line)?.[1] ?? null;

/** The value of `space` that a text names, when it can be read. */
function said(text: string | null, read: (text: string) => unknown): string[] {
  if (text === null) return [];
  try {
    const front = read(text) as { space?: unknown; delivery?: { space?: unknown } } | null;
    const space = front?.space ?? front?.delivery?.space;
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
  const both = textsOf(r, o, files);
  let all: readonly string[] | null = null;
  for (const { path } of files) {
    if (both(path).every((x) => (x ?? '') === '')) continue;
    const some = spacesOfPath(r, o, path, both, ofNew);
    if (some !== null) all = all === null ? some : all.filter((s) => some.includes(s));
  }
  return all === null ? null : [...all];
}

type Both = (path: string) => [string | null, string | null];
/** The text of a file in force, and the one that it would have. */
function textsOf(r: Reader, o: { home: HomeRepo }, files: readonly HomeFile[]): Both {
  const view = o.home.view(r);
  return (path) => [view?.read(path) ?? null, files.find((f) => f.path === path)?.text ?? null];
}

/** The spaces whose chats may show the name of a file, of which nothing else is known than what is in force. */
export const spacesOfName = (
  r: Reader,
  o: { home: HomeRepo; roster: Roster },
  path: string,
): readonly string[] | null => spacesOfPath(r, o, path, textsOf(r, o, []));

/** A skill belongs to the spaces that its first lines name, before the change and after it, and to all when they name none. */
function spacesOfSkill(path: string, both: Both, works: readonly string[] | null): readonly string[] | null {
  const folder = /^(?:bots\/[^/]+\/)?skills\/[^/]+/.exec(path)?.[0] ?? '';
  let all = works;
  for (const text of both(`${folder}/SKILL.md`)) {
    const [named] = said(text, (t) => {
      const { metadata } = frontOf(t) as { metadata?: { 'xinu-spaces'?: unknown } };
      return { space: metadata?.['xinu-spaces'] };
    });
    const some = named?.split(/\s+/).filter((s) => s !== '') ?? [];
    if (some.length > 0) all = all === null ? some : all.filter((s) => some.includes(s));
  }
  return all;
}

/** What could be of either space, and says of neither that it is, is of none: no chat shows it. */
function spacesOfPath(
  r: Reader,
  o: { roster: Roster },
  path: string,
  both: Both,
  ofNew?: readonly string[],
): readonly string[] | null {
  const space = spaceOf(path) ?? /^bots\/[^/]+\/memory\/([^/]+)\//.exec(path)?.[1];
  if (space !== undefined) return [space];
  const bot = botOf(path);
  const works = bot === null ? null : (o.roster.find(r, bot)?.rights.spaces ?? ofNew ?? null);
  if (kindOf(path) === 'skill') return spacesOfSkill(path, both, works);
  if (bot === null) return null;
  const ofOne = works === null || works.length < 2 ? works : [];
  const kind = kindOf(path);
  if (kind === 'corrections' || kind === 'journal') {
    // What the owner is shown: the lines that change, and those around them.
    const shown = diffOf(path, ...both(path))
      .split('\n')
      .slice(2);
    const lines = shown.filter((l) => !l.startsWith('@@') && !l.startsWith('\\') && l.slice(1).trim() !== '');
    const said = lines.map((l) => spaceOfLine(l.slice(1)));
    const [first] = said;
    if (first === undefined) return works;
    if (!said.every((s) => s === first)) return [];
    return first === null ? ofOne : [first];
  }
  const job = kind === 'automation' ? path.split('/').slice(0, 4).join('/') : '';
  const named =
    kind === 'note'
      ? both(path).flatMap((x) => said(x, frontOf))
      : kind === 'automation'
        ? both(`${job}/automation.json`).flatMap((x) => said(x, JSON.parse))
        : [];
  const [first] = named;
  if (first !== undefined) return named.every((s) => s === first) ? [first] : [];
  return kind === 'note' || kind === 'automation' || kind === null ? ofOne : works;
}
