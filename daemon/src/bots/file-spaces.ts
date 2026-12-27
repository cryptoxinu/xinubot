import type { Reader } from '../engine/rows.ts';
import { frontOf } from './front-matter.ts';
import { diffOf } from './git/lines.ts';
import { botOf, kindOf, spaceOf } from './home-paths.ts';
import type { HomeFile } from './home-repo.ts';
import { mainFileOf, shownIn, spacesOfSkillText } from './skill-front.ts';

/** Where this is read: the parts of the bots, or a copy of the database with the history beside it. */
export interface Where {
  home: { view(r: Reader): { read(path: string): string | null } | null };
  roster: { find(r: Reader, bot: string): { rights: { spaces: string[] } } | null };
}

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
  o: Where,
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
function textsOf(r: Reader, o: Pick<Where, 'home'>, files: readonly HomeFile[]): Both {
  const view = o.home.view(r);
  return (path) => [view?.read(path) ?? null, files.find((f) => f.path === path)?.text ?? null];
}

/** The spaces whose chats may show the name of a file, of which nothing else is known than what is in force. */
export const spacesOfName = (r: Reader, o: Where, path: string): readonly string[] | null =>
  spacesOfPath(r, o, path, textsOf(r, o, []));

/** A skill belongs to the spaces that its first lines name, before the change and after it, and so does each file of it. */
function spacesOfSkill(path: string, both: Both, works: readonly string[] | null): readonly string[] | null {
  const texts = both(mainFileOf(path)).filter((x) => x !== null);
  const [first = null, ...more] = texts;
  return more.reduce(
    (all: readonly string[] | null, text) => shownIn(spacesOfSkillText(text), all),
    shownIn(spacesOfSkillText(first), works),
  );
}

/** What could be of either space, and says of neither that it is, is of none: no chat shows it. */
function spacesOfPath(
  r: Reader,
  o: Pick<Where, 'roster'>,
  path: string,
  both: Both,
  ofNew?: readonly string[],
): readonly string[] | null {
  const space = spaceOf(path) ?? /^bots\/[^/]+\/memory\/([^/]+)\//.exec(path)?.[1];
  if (space !== undefined) return [space];
  const bot = botOf(path);
  const works = bot === null ? null : (o.roster.find(r, bot)?.rights.spaces ?? ofNew ?? null);
  if (kindOf(path) === 'skill') return spacesOfSkill(path, both, works);
  // The house is in the space that is his own (R-460).
  if (bot === null) return path.startsWith('house/') ? ['personal'] : null;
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
  const isJob = kind === 'automation' || kind === 'system';
  const job = isJob ? path.split('/').slice(0, 4).join('/') : '';
  const named =
    kind === 'note'
      ? both(path).flatMap((x) => said(x, frontOf))
      : isJob
        ? both(`${job}/${kind}.json`).flatMap((x) => said(x, JSON.parse))
        : [];
  const [first] = named;
  if (first !== undefined) return named.every((s) => s === first) ? [first] : [];
  return kind === 'note' || isJob || kind === null ? ofOne : works;
}
