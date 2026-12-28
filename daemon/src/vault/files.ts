import type { VaultChip } from '@xinu/proto';
import { sentenceOf, type KeptWords } from '../redact/kept.ts';
import type { SqlDriver, Tx } from '../store/index.ts';
import type { AuditSink, Clock } from '../ports.ts';
import { REMOVED } from './chip.ts';
import { standInsOf } from './file-text.ts';
import { type SealedItem, writeItems, writeTakes } from './items.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

/** A place in `home/` where an item stands. */
export interface InFile {
  source: string;
  item: string;
  path: string;
  standIn: string;
}
const placeOf = (x: Record<string, unknown>): InFile => ({
  ...{ source: String(x['source']), item: String(x['item_id']) },
  ...{ path: String(x['path']), standIn: String(x['stand_in']) },
});

/** Where the item of this card stands; undefined for a card that is no line about a file. */
export function inFile(r: Reader, source: string, item: string): InFile | undefined {
  const row = r.prepare('SELECT * FROM vault_files WHERE source = ? AND item_id = ?').get([source, item]);
  return row === undefined ? undefined : placeOf(row);
}

/** The stand-ins that are this file's own: those in force, and those that were put into it and may not be in force yet. */
export const standsOf = (r: Reader, path: string, inForce: string | null): Set<string> =>
  new Set([
    ...standInsOf(inForce ?? ''),
    ...r
      .prepare('SELECT stand_in FROM vault_files WHERE path = ?')
      .all([path])
      .map((x) => String(x['stand_in'])),
  ]);

/** Writes the items of one file, each with the place where it stands. */
export function writeFileItems(
  t: Tx,
  o: {
    source: string;
    path: string;
    space: string;
    items: readonly SealedItem[];
    text: string;
    clock: Clock;
    audit: AuditSink;
  },
): VaultChip[] {
  const { source, path, space, items, clock, audit } = o;
  const chips = writeItems(t, { space, items, stamp: null, threadId: '', clock, audit });
  writeTakes(t, { source, items, clock });
  const add = t.prepare(
    'INSERT INTO vault_files (source, item_id, path, stand_in, created_at) VALUES (?, ?, ?, ?, ?)',
  );
  for (const { item, at } of items)
    add.run([source, item, path, o.text.slice(at.range.start, at.range.end), clock.now()]);
  return chips;
}

/** A text with the owner's words where the stand-in is, the n-th of them at its n-th place. Null: it is not there. */
export function wordsBack(
  text: string,
  standIn: string,
  said: readonly string[],
): { text: string; places: { start: number; end: number }[] } | null {
  const parts = text.split(standIn);
  if (parts.length === 1) return null;
  const places: { start: number; end: number }[] = [];
  let out = parts[0] ?? '';
  for (const [n, part] of parts.slice(1).entries()) {
    const words = said[n] ?? said.at(-1) ?? '';
    places.push({ start: out.length, end: out.length + words.length });
    out += words + part;
  }
  return { text: out, places };
}

/** The words that come back into these texts of the file, in the sentences they come to stand in. */
export const keptInFile = (
  { path, standIn }: InFile,
  texts: readonly string[],
  said: readonly string[],
): KeptWords[] =>
  texts.flatMap((text) => {
    const back = wordsBack(text, standIn, said);
    return back === null ? [] : back.places.map((p) => sentenceOf(path, back.text, p));
  });

/** Remembers for the redactor of a new start what the owner put back. */
export function noteKeptInFile(t: Tx, { source, item }: InFile, kept: readonly KeptWords[]): void {
  t.prepare('UPDATE vault_files SET kept = ? WHERE source = ? AND item_id = ?').run([
    ...[JSON.stringify(kept), source, item],
  ]);
}
/** The words that came back, for the file on the disk, which follows after the commit. */
export function saidBack(r: Reader, { source, item }: Pick<InFile, 'source' | 'item'>): string[] {
  const row = r.prepare('SELECT kept FROM vault_files WHERE source = ? AND item_id = ?').get([source, item]);
  const kept = JSON.parse(String(row?.['kept'] ?? '[]')) as KeptWords[];
  return kept.map((k) => k.text.slice(k.start, k.end));
}
export const keptInFiles = (r: Reader): KeptWords[] =>
  r
    .prepare('SELECT kept FROM vault_files WHERE kept IS NOT NULL')
    .all()
    .flatMap((x) => JSON.parse(String(x['kept'])) as KeptWords[]);

/** Every place of an item that goes, which is noted no more. `[vault: removed]` comes to stand there. */
export function leaveFiles(t: Tx, item: string): InFile[] {
  const there = t.prepare('SELECT * FROM vault_files WHERE item_id = ?').all([item]).map(placeOf);
  t.prepare('DELETE FROM vault_files WHERE item_id = ?').run([item]);
  return there;
}
export const withoutItem = (text: string, standIn: string): string => text.replaceAll(standIn, REMOVED);
