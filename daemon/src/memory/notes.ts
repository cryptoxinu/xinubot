import type { Labels, Origin } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { frontOf } from '../bots/front-matter.ts';
import { botOf, kindOf, spaceOf } from '../bots/home-paths.ts';
import type { HomeView } from '../bots/home-repo.ts';
import type { IdPrefix } from '../ids.ts';
import { NotPlain } from '../plain-yaml.ts';
import type { Tx } from '../store/index.ts';
import { masked } from './secrets.ts';

const MOST = 1_200;

export interface Piece {
  heading: string;
  text: string;
  origin?: Origin;
}

/** A note in pieces that recall finds: at its headings, then its paragraphs, then its sentences. */
export function pieces(text: string): Piece[] {
  const out: Piece[] = [];
  let heading = '';
  let part = '';
  const close = (): void => {
    if (part.trim() !== '') out.push({ heading, text: part.trim() });
    part = '';
  };
  const add = (s: string, between: string): void => {
    if (part !== '' && part.length + between.length + s.length > MOST) close();
    part = part === '' ? s : part + between + s;
  };
  for (const block of text.replace(/^---\n[\s\S]*?\n?---(?:\n|$)/, '').split(/\n{2,}|\n(?=#{1,6} )/)) {
    const [first = '', ...rest] = block.trim().split('\n');
    const title = /^#{1,6}\s+(.*)$/.exec(first)?.[1];
    if (title !== undefined) {
      close();
      heading = title.slice(0, 200);
    }
    const body = (title === undefined ? block.trim() : rest.join('\n').trim()).trim();
    if (body === '') continue;
    if (body.length <= MOST) add(body, '\n\n');
    else for (const s of body.split(/(?<=[.!?])\s+|\n/)) for (const x of cut(s)) add(x, ' ');
  }
  close();
  return out;
}
const cut = (s: string): string[] => s.match(new RegExp(`[\\s\\S]{1,${MOST}}`, 'g')) ?? [];

const LINE = /^- (\d{2}:\d{2}) \[([^\]]+)\] (.*) \{src: ([^;}]*); origin: ([a-z]+)\}$/;
export interface JournalLine {
  /** `HH:MM` in the owner's zone. */
  time: string;
  space: string;
  text: string;
  /** Ids. */
  sources: string[];
  origin: Origin;
}
/** One line for each thing. What would end it is taken out of the text. */
export const journalText = (l: JournalLine): string =>
  `- ${l.time} [${l.space}] ${l.text.replace(/[{}\s]+/g, ' ').trim()} {src: ${l.sources.join(', ')}; origin: ${l.origin}}`;
export function readJournal(text: string): JournalLine[] {
  return text.split('\n').flatMap((s): JournalLine[] => {
    const [, time, space, said, src, origin] = LINE.exec(s) ?? [];
    if (time === undefined || space === undefined || said === undefined) return [];
    return [{ time, space, text: said, sources: (src ?? '').split(', '), origin: origin as Origin }];
  });
}

/** What a file of `home/` gives to the index, by scope. Null for a file that has none. */
function chunksIn(path: string, text: string): { scope: string; space: string; pieces: Piece[] }[] | null {
  const kind = kindOf(path);
  if (kind === 'space_note') {
    const space = spaceOf(path) ?? '';
    return [{ scope: `space:${space}`, space, pieces: pieces(text) }];
  }
  const bot = botOf(path) ?? '';
  if (kind === 'journal') {
    const day = /(\d{4}-\d{2}-\d{2})\.md$/.exec(path)?.[1] ?? '';
    // What was read from outside is written down and never found again as knowledge.
    const lines = readJournal(text).filter((l) => l.origin !== 'untrusted' && l.origin !== 'imported');
    return [...new Set(lines.map((l) => l.space))].map((space) => ({
      ...{ scope: `bot:${bot}@${space}`, space },
      pieces: lines
        .filter((l) => l.space === space)
        .map((l) => ({ heading: `${day} ${l.time}`, text: l.text, origin: l.origin })),
    }));
  }
  if (kind !== 'note') return null;
  const space = spaceOfNote(text);
  return space === null ? [] : [{ scope: `bot:${bot}@${space}`, space, pieces: pieces(text) }];
}
/** The space that the front matter of a bot's note names. Without one nobody finds the note. */
export function spaceOfNote(text: string): string | null {
  try {
    const { space } = frontOf(text);
    return typeof space === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(space) ? space : null;
  } catch (e) {
    if (e instanceof NotPlain) return null;
    throw e;
  }
}

export interface IndexParts {
  newId: (p: IdPrefix) => string;
  now: () => number;
  arrived: (id: string) => void;
}
/** Whose words a piece is, which stands there with its heading. */
type OriginOf = (path: string, piece: string) => Origin;
/** Brings the index to what one file says now. A piece whose heading and words are the same keeps its id. */
export function indexFile(t: Tx, p: IndexParts, path: string, text: string | null, originOf: OriginOf): void {
  const wanted = text === null ? [] : chunksIn(path, text);
  if (wanted === null) return;
  const sha = text === null ? '' : sha256Hex(text);
  const there = t
    .prepare(
      "SELECT id, scope, heading, text FROM chunks WHERE path = ? AND kind IN ('note', 'journal') ORDER BY n",
    )
    .all([path]);
  // The same words under the same heading can stand there more than once, each time as a row of its own.
  const known = Map.groupBy(there, (c) => keyOf(c['scope'], c['heading'], c['text']));
  const kind = kindOf(path) === 'journal' ? 'journal' : 'note';
  for (const w of wanted)
    for (const piece of w.pieces) {
      const x = { ...piece, heading: masked(piece.heading), text: masked(piece.text) };
      const same = known.get(keyOf(w.scope, x.heading, x.text))?.shift();
      if (same !== undefined) {
        t.prepare('UPDATE chunks SET file_sha = ? WHERE id = ?').run([sha, String(same['id'])]);
        continue;
      }
      const from = x.origin ?? originOf(path, `${piece.heading}\n${piece.text}`);
      const made = p.newId('chk');
      t.prepare(
        `INSERT INTO chunks (id, kind, scope, space, path, heading, text, origin, labels, file_sha, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run([
        ...[made, kind, w.scope, w.space, path, x.heading, x.text, from],
        ...[JSON.stringify(labelsOf(w.space, from)), sha, p.now()],
      ]);
      p.arrived(made);
    }
  const gone = t.prepare('DELETE FROM chunks WHERE id = ?');
  for (const left of known.values()) for (const c of left) gone.run([String(c['id'])]);
}
const keyOf = (...of: unknown[]): string => JSON.stringify(of);
const labelsOf = (space: string, origin: Origin): Labels => ({
  ...{ spaces: [space], private: false, privateSources: [] },
  untrusted: origin === 'untrusted' || origin === 'imported',
});

/** At a start: files that the index has not read, as after a restore or the first start with this part. */
export function indexAll(t: Tx, p: IndexParts, view: HomeView, originOf: OriginOf): string[] {
  const read = Map.groupBy(
    t.prepare("SELECT DISTINCT path, file_sha FROM chunks WHERE kind IN ('note', 'journal')").all(),
    (c) => String(c['path']),
  );
  const nowhere: string[] = [];
  for (const path of [...view.list('bots'), ...view.list('spaces')]) {
    const kind = kindOf(path);
    if (kind !== 'note' && kind !== 'space_note' && kind !== 'journal') continue;
    const text = view.read(path) ?? '';
    if (kind === 'note' && spaceOfNote(text) === null) nowhere.push(path);
    // A row of an older version beside those of this one is too many.
    const [first, ...older] = read.get(path) ?? [];
    if (first?.['file_sha'] !== sha256Hex(text) || older.length > 0)
      indexFile(t, p, path, text, originOf);
    read.delete(path);
  }
  for (const path of read.keys()) indexFile(t, p, path, null, originOf);
  return nowhere;
}
/** Notes that no bot finds, since they do not say to which space they belong. */
export const nowhereIn = (view: HomeView): string[] =>
  view.list('bots').filter((p) => kindOf(p) === 'note' && spaceOfNote(view.read(p) ?? '') === null);
