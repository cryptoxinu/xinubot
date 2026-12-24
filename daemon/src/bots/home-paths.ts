import { XinuError } from '../errors.ts';

/** What a file of `home/` is for. Any other path is no file of `home/`. */
export type HomeKind =
  | 'profile'
  | 'standing'
  | 'audiences'
  | 'voice'
  | 'space'
  | 'accounts'
  | 'providers'
  | 'sharing'
  | 'space_note'
  | 'tracker'
  | 'wiki'
  | 'bot'
  | 'soul'
  | 'memory'
  | 'corrections'
  | 'note'
  | 'journal'
  | 'skill'
  | 'automation';

const SLUG = '[a-z0-9][a-z0-9-]{0,63}';
const NAME = '[A-Za-z0-9_][A-Za-z0-9._-]{0,99}';
const BELOW = `(?:${NAME}/){0,4}${NAME}`;
/** Limits in Unicode code points (contracts, section 10). A file without one of its own has the last. */
const KINDS: readonly [HomeKind, string, number?][] = [
  ['profile', 'owner/PROFILE\\.md', 1500],
  ['standing', 'owner/STANDING\\.md', 1000],
  ['audiences', 'owner/audiences\\.yaml'],
  ['voice', `owner/voices/(?:_shared|${SLUG})/${BELOW}`],
  ['space', `spaces/${SLUG}/SPACE\\.md`],
  ['accounts', `spaces/${SLUG}/accounts\\.yaml`],
  ['providers', `spaces/${SLUG}/providers\\.yaml`],
  ['sharing', `spaces/${SLUG}/sharing\\.yaml`],
  ['space_note', `spaces/${SLUG}/notes/${NAME}\\.md`],
  ['tracker', `spaces/${SLUG}/trackers/${SLUG}\\.yaml`],
  ['wiki', `spaces/${SLUG}/wiki/WIKI\\.md`, 2000],
  ['bot', `bots/${SLUG}/BOT\\.yaml`],
  ['soul', `bots/${SLUG}/SOUL\\.md`, 2000],
  ['memory', `bots/${SLUG}/memory/${SLUG}/MEMORY\\.md`, 2200],
  ['corrections', `bots/${SLUG}/corrections\\.md`],
  ['note', `bots/${SLUG}/notes/${NAME}\\.md`],
  ['journal', `bots/${SLUG}/journal/\\d{4}-\\d{2}-\\d{2}\\.md`],
  ['skill', `(?:bots/${SLUG}/)?skills/${SLUG}/${BELOW}`],
  ['automation', `bots/${SLUG}/automations/${SLUG}/${BELOW}`],
];
const TABLE = KINDS.map(([kind, form, cap]) => ({ kind, form: new RegExp(`^${form}$`), cap }));
/** The folders that hold such files. `rules/` belongs to the policy engine, whose copy of the policy it is. */
export const HOME_FOLDERS = ['owner', 'spaces', 'bots', 'skills'] as const;

const MAX_PATH = 400;
export const MAX_TEXT = 500_000;

export function kindOf(path: string): HomeKind | null {
  if (path.length > MAX_PATH || path.endsWith('.')) return null;
  return TABLE.find((k) => k.form.test(path))?.kind ?? null;
}
export function requirePath(path: string): HomeKind {
  const kind = kindOf(path);
  if (kind === null) throw new XinuError('invalid_argument', 'this is no file of home/', { field: 'path' });
  return kind;
}

/** Too long is refused and never cut. */
export function requireLength(path: string, text: string): void {
  const cap = TABLE.find((k) => k.form.test(path))?.cap ?? MAX_TEXT;
  // Never more code points than UTF-16 units, so the exact count is needed only beyond the limit.
  const length = text.length <= cap ? text.length : [...text].length;
  if (length > cap)
    throw new XinuError('invalid_argument', `${path} has ${length} characters, and ${cap} is the most`, {
      ...{ field: 'text', path, limit: cap },
    });
}

/** The bot or the space whose folder a path is in. */
export const botOf = (path: string): string | null => /^bots\/([^/]+)\//.exec(path)?.[1] ?? null;
export const spaceOf = (path: string): string | null => /^spaces\/([^/]+)\//.exec(path)?.[1] ?? null;

/** One form for all names that a person, or the disk of a Mac, takes for the same. */
export const foldedName = (name: string): string =>
  name.normalize('NFKC').toUpperCase().toLowerCase().normalize('NFKC');

/** The folder that holds them all, or the one file. */
export function commonPath(paths: readonly string[]): string {
  const [first = '', ...rest] = paths;
  if (rest.length === 0) return first;
  const parts = first.split('/').slice(0, -1);
  const same = parts.findIndex((p, i) => rest.some((r) => r.split('/')[i] !== p));
  return (same < 0 ? parts : parts.slice(0, same)).join('/');
}
