import type { MessageBlock } from '@xinu/proto';
import { dropRef } from './blob-rows.ts';
import { mirrorMessage } from './fts.ts';
import type { Store, Tx } from './index.ts';
import { openOf } from './index.ts';
import { type Open, json } from './tx.ts';

export const REMOVED = '[removed]';
const LEFT: MessageBlock[] = [{ type: 'text', text: REMOVED }];
/** The blocks of a message whose content was purged. */
export const NOTHING_LEFT = JSON.stringify(LEFT);
/** A row of `messages` that holds what a run wrote down between two legs of long work. */
export const IS_CHECKPOINT = "ifnull(json_extract(blocks, '$[#-1].checkpoint'), 0) = 1";
/** What stands in a column whose content was purged. */
export const marker = (tombstoneId: string): string => JSON.stringify({ purged: tombstoneId });
/** Unsent text, and what else the owner's devices share. */
export const STATE = 'owner_state.value';
const STATE_REF = 'state:';
export const sharedState = (store: Store): { ref: string; at: number; value: string }[] =>
  store
    .ownerState({ after: 0 })
    .map((s) => ({ ref: `${STATE_REF}${s.key}`, at: s.at, value: JSON.stringify(s.value) }));
export function clearState(t: Tx, refs: readonly string[]): void {
  for (const ref of refs)
    if (ref.startsWith(STATE_REF))
      t.putState({ key: ref.slice(STATE_REF.length), value: null, deviceId: 'daemon' });
}

const NOT_YET = "json_extract(%, '$.purged') IS NULL";

/** The tables that only the store writes, each with how the content of a row goes. Doing it again changes nothing. */
const OWN = {
  /** Clients drop an event by its number, so the row stays without its payload. */
  events: ({ db }: Open, seq: string, id: string) =>
    void db
      .prepare(`UPDATE events SET payload = ? WHERE seq = ? AND ${NOT_YET.replace('%', 'payload')}`)
      .run([marker(id), Number(seq)]),
  messages(o: Open, message: string) {
    const { db } = o;
    const row = db.prepare('SELECT blocks FROM messages WHERE id = ?').get([message]);
    if (row === undefined) return;
    for (const b of json(row, 'blocks') as unknown as MessageBlock[])
      if (b.type === 'attachment') letGo(o, b.blob);
    // The apps leave out what a run wrote down for itself, and go on doing so.
    const last = (json(row, 'blocks') as unknown as MessageBlock[]).at(-1);
    const isNoted = last?.type === 'text' && last.checkpoint === true;
    const left = isNoted ? JSON.stringify(LEFT.map((b) => ({ ...b, checkpoint: true }))) : NOTHING_LEFT;
    db.prepare('UPDATE messages SET blocks = ? WHERE id = ?').run([left, message]);
    mirrorMessage(db, message, LEFT);
  },
  cards(o: Open, card: string, id: string) {
    const { db } = o;
    const row = db
      .prepare(`SELECT kind, body FROM cards WHERE id = ? AND ${NOT_YET.replace('%', 'body')}`)
      .get([card]);
    if (row === undefined) return;
    const body = json(row, 'body') as { blob?: unknown };
    if (row['kind'] === 'file' && typeof body.blob === 'string') letGo(o, body.blob);
    db.prepare(
      "UPDATE cards SET body = ?, fallback = NULL, state = iif(state = 'open', 'superseded', state) WHERE id = ?",
    ).run([marker(id), card]);
  },
  client_ops: ({ db }: Open, op: string, id: string) =>
    void db
      .prepare(
        `UPDATE client_ops SET response = ? WHERE device_id || ':' || client_op_id = ? AND response IS NOT NULL`,
      )
      .run([marker(id), op]),
} as const;
export type OwnTable = keyof typeof OWN;

/** Takes the content of rows that belong to the store, in the caller's transaction (L12's purge alone). */
export function purgeOwn(t: Tx, table: OwnTable, keys: readonly string[], tombstoneId: string): void {
  const o = openOf(t);
  for (const key of keys) OWN[table](o, key, tombstoneId);
  if (table === 'cards' || table === 'messages') o.inboxTouched = true;
}

/** A purge that began before a crash may have dropped it already, or deleted the file. */
function letGo(o: Open, sha256: string): void {
  const row = o.db.prepare('SELECT refs FROM blobs WHERE sha256 = ?').get([sha256]);
  if (row !== undefined && Number(row['refs']) > 0) dropRef(o, sha256);
}

/** Drops a reference that a purge may have taken already. */
export const letGoIn = (t: Tx, sha256: string): void => letGo(openOf(t), sha256);
