import type { ErrorCode, Json } from '@xinu/proto';
import type { FolderPlace } from '../documents/files.ts';
import type { OnlinePlace } from '../documents/online/source.ts';
import type { TableRef } from '../documents/types.ts';
import type { Reader } from '../engine/rows.ts';
import type { Row, Tx } from '../store/index.ts';

/** A sheet of an account in the cloud. `name`: what it was called there when the list came in. */
export type OnlineSheet = OnlinePlace & { name: string };
/** Where a sheet is: in a folder of the owner, or online. */
export type SheetPlace = FolderPlace | OnlineSheet;

/** A tracker and the sheet that it was filled from. There is one for a tracker at most. */
export interface Link {
  space: string;
  collection: string;
  /** `known`: a list was read from it. `on`: it is followed. `held`: it waits for the next version of the file. */
  state: 'known' | 'on' | 'held' | 'ended';
  why: Why | null;
  /** `first`: the values of the sheet are noted. `fresh`: the sheet is taken as it stands, whatever it was before. */
  next: 'first' | 'fresh' | 'step';
  file: SheetPlace;
  table: TableAt;
  /** Column to field. */
  columns: Record<string, string>;
  fills: string[];
  seen: string | null;
  tag: string;
  /**
   * What the owner has said of what others may have written in a sheet online. Null: nobody else could open it. Empty: they
   * have to see what that would change. Else what they were shown, with a `?` before it until they say yes to it (R-629).
   */
  agreed: string | null;
  last: LastStep | null;
  /** `both`: what was changed in the tracker alone goes into the sheet, too (rule 12). Only the owner says so. */
  goes: 'in' | 'both';
  wrote: Wrote | null;
  threadId: string | null;
  cardId: string | null;
  /** The run or the device that asked for it. */
  askedBy: string | null;
}
/** `shared`, `review` and `account`: of a sheet online alone. `failed`: its last steps failed, and it is tried again. */
export type Why =
  'gone' | 'unreadable' | 'outside' | 'shape' | 'undone' | 'shared' | 'review' | 'account' | 'failed';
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

/** What was tried last to bring the sheet in step with the tracker. */
export interface Wrote {
  /** Of the version of the sheet, and of all that was to go into it. The same is not tried again. */
  digest: string;
  at: number;
  cells: number;
  /** Values that stay in the tracker, as their cell holds a formula or no cell can hold them. */
  left: number;
  /** By this the edit can be taken back. */
  editId?: string;
  /** Why nothing went out. */
  why?: ErrorCode;
  /**
   * The version that the cells went into, until a step has taken another one. The lines are known to hold more than it does,
   * so if it is there again, that is an Undo, and none of what was looked at before.
   */
  into?: string;
}

const text = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const parsed = (v: unknown): Json => JSON.parse(String(v)) as Json;

function placeOfRow(row: Row): SheetPlace {
  const [folderId, name] = [text(row['folder_id']), String(row['rel_path'])];
  return folderId === null
    ? { account: String(row['account_id']), fileId: String(row['file_id']), name }
    : { folderId, relPath: name };
}
function linkOfRow(row: Row): Link {
  return {
    ...{ space: String(row['space']), collection: String(row['collection']) },
    ...{ state: row['state'] as Link['state'], why: text(row['why']) as Why | null },
    ...{ next: row['next'] as Link['next'], tag: String(row['tag']), seen: text(row['seen']) },
    ...{ file: placeOfRow(row), agreed: text(row['agreed']) },
    table: parsed(row['place']) as unknown as TableAt,
    columns: parsed(row['columns']) as Record<string, string>,
    fills: parsed(row['fills']) as string[],
    last: row['last'] === null ? null : (parsed(row['last']) as unknown as LastStep),
    goes: row['goes'] as Link['goes'],
    wrote: row['wrote'] === null ? null : (parsed(row['wrote']) as unknown as Wrote),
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
  const at = isOnline(l.file)
    ? [null, l.file.account, l.file.fileId, l.file.name]
    : [l.file.folderId, null, null, l.file.relPath];
  t.prepare(
    `INSERT INTO sheet_links (space, collection, state, why, next, folder_id, account_id, file_id, rel_path, place, columns,
       fills, seen, tag, agreed, last, thread_id, card_id, asked_by, goes, wrote,
       created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22)
     ON CONFLICT (space, collection) DO UPDATE SET state = ?3, why = ?4, next = ?5, folder_id = ?6, account_id = ?7,
       file_id = ?8, rel_path = ?9, place = ?10, columns = ?11, fills = ?12, seen = ?13, tag = ?14, agreed = ?15,
       last = ?16, thread_id = ?17, card_id = ?18, asked_by = ?19, goes = ?20, wrote = ?21`,
  ).run([
    ...[l.space, l.collection, l.state, l.why, l.next, ...at],
    ...[JSON.stringify(l.table), JSON.stringify(l.columns), JSON.stringify(l.fills), l.seen, l.tag, l.agreed],
    ...[l.last === null ? null : JSON.stringify(l.last), l.threadId, l.cardId, l.askedBy],
    ...[l.goes, l.wrote === null ? null : JSON.stringify(l.wrote), now],
  ]);
}
export function dropLink(t: Tx, { space, collection }: Pick<Link, 'space' | 'collection'>): void {
  for (const table of ['sheet_base', 'sheet_links'] as const)
    t.prepare(`DELETE FROM ${table} WHERE space = ? AND collection = ?`).run([space, collection]);
}

/** What a tracker is called in a sentence. */
export const nameOf = (collection: string): string =>
  collection.charAt(0).toUpperCase() + collection.slice(1).replaceAll('-', ' ');
export const isOnline = (at: SheetPlace): at is OnlineSheet => 'fileId' in at;
export const isSamePlace = (a: SheetPlace, b: SheetPlace): boolean =>
  isOnline(a)
    ? isOnline(b) && a.account === b.account && a.fileId === b.fileId
    : !isOnline(b) && a.folderId === b.folderId && a.relPath === b.relPath;
/** The name of the file, without the way to it. Empty once a purge has taken it. */
export const fileOf = ({ file }: Pick<Link, 'file'>): string =>
  isOnline(file) ? file.name : (file.relPath.split('/').at(-1) ?? file.relPath);
