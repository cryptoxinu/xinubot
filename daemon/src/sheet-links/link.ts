import type { Json } from '@xinu/proto';
import type { FolderPlace } from '../documents/files.ts';
import type { TableRef } from '../documents/types.ts';
import type { Reader } from '../engine/rows.ts';
import type { Row, Tx } from '../store/index.ts';

/** A tracker and the sheet that it was filled from. There is one for a tracker at most. */
export interface Link {
  space: string;
  collection: string;
  /** `known`: a list was read from it. `on`: it is followed. `held`: it waits for the next version of the file. */
  state: 'known' | 'on' | 'held' | 'ended';
  why: Why | null;
  /** `first`: the values of the sheet are noted. `fresh`: the sheet is taken as it stands, whatever it was before. */
  next: 'first' | 'fresh' | 'step';
  file: FolderPlace;
  table: TableAt;
  /** Column to field. */
  columns: Record<string, string>;
  fills: string[];
  seen: string | null;
  tag: string;
  last: LastStep | null;
  threadId: string | null;
  cardId: string | null;
  /** The run or the device that asked for it. */
  askedBy: string | null;
}
export type Why = 'gone' | 'unreadable' | 'outside' | 'shape' | 'undone';
/** By a name that the file gives it or a range of the owner, or by its sheet: then the columns say which one it is. */
export type TableAt = { ref: TableRef } | { sheet: string };

export interface Counts {
  added: number;
  changed: number;
  removed: number;
  /** Rows that stay although their line is gone: somebody else has written in them. */
  keptHere: number;
  /** Values that were changed in the tracker and in the sheet: that of the sheet stands. */
  replacedHere: number;
  /** Lines that no row could be made of. */
  leftOut: number;
}
export interface LastStep extends Counts {
  at: number;
  change: string;
}

const text = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const parsed = (v: unknown): Json => JSON.parse(String(v)) as Json;

function linkOfRow(row: Row): Link {
  return {
    ...{ space: String(row['space']), collection: String(row['collection']) },
    ...{ state: row['state'] as Link['state'], why: text(row['why']) as Why | null },
    ...{ next: row['next'] as Link['next'], tag: String(row['tag']), seen: text(row['seen']) },
    file: { folderId: String(row['folder_id']), relPath: String(row['rel_path']) },
    table: parsed(row['place']) as unknown as TableAt,
    columns: parsed(row['columns']) as Record<string, string>,
    fills: parsed(row['fills']) as string[],
    last: row['last'] === null ? null : (parsed(row['last']) as unknown as LastStep),
    ...{ threadId: text(row['thread_id']), cardId: text(row['card_id']), askedBy: text(row['asked_by']) },
  };
}
export function linkOf(r: Reader, space: string, collection: string): Link | null {
  const row = r
    .prepare('SELECT * FROM sheet_links WHERE space = ? AND collection = ?')
    .get([space, collection]);
  return row === undefined ? null : linkOfRow(row);
}
export const linksIn = (r: Reader, ...states: Link['state'][]): Link[] =>
  r
    .prepare(
      `SELECT * FROM sheet_links WHERE state IN (SELECT value FROM json_each(?)) ORDER BY space, collection`,
    )
    .all([JSON.stringify(states)])
    .map(linkOfRow);

export function putLink(t: Tx, l: Link, now: number): void {
  t.prepare(
    `INSERT INTO sheet_links (space, collection, state, why, next, folder_id, rel_path, place, columns, fills, seen, tag,
       last, thread_id, card_id, asked_by, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)
     ON CONFLICT (space, collection) DO UPDATE SET state = ?3, why = ?4, next = ?5, folder_id = ?6, rel_path = ?7,
       place = ?8, columns = ?9, fills = ?10, seen = ?11, tag = ?12, last = ?13, thread_id = ?14, card_id = ?15,
       asked_by = ?16`,
  ).run([
    ...[l.space, l.collection, l.state, l.why, l.next, l.file.folderId, l.file.relPath],
    ...[JSON.stringify(l.table), JSON.stringify(l.columns), JSON.stringify(l.fills), l.seen, l.tag],
    ...[l.last === null ? null : JSON.stringify(l.last), l.threadId, l.cardId, l.askedBy, now],
  ]);
}
export function dropLink(t: Tx, { space, collection }: Pick<Link, 'space' | 'collection'>): void {
  for (const table of ['sheet_base', 'sheet_links'] as const)
    t.prepare(`DELETE FROM ${table} WHERE space = ? AND collection = ?`).run([space, collection]);
}

/** What a tracker is called in a sentence. */
export const nameOf = (collection: string): string =>
  collection.charAt(0).toUpperCase() + collection.slice(1).replaceAll('-', ' ');
/** The name of the file, without the way to it. */
export const fileOf = (l: Pick<Link, 'file'>): string => l.file.relPath.split('/').at(-1) ?? l.file.relPath;
