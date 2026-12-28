import { EVENT_TYPES, type EventPayloads, type EventType, type Json } from '@xinu/proto';
import { validateEventFrame } from '@xinu/proto/validators';
import type { Row, SqlDriver } from './driver.ts';
import { type EventRow, type Open, cleaned, deepFreeze, fail, json, num, text } from './tx.ts';

/** An event with the payload that belongs to its type. */
export type NewEvent = {
  [K in EventType]: { type: K; threadId?: string; payload: EventPayloads[K] };
}[EventType] & { vaultChipThread?: string };

/**
 * The most bytes of one thing that is sent whole: an event, a message, a card or a value of owner state, as the UTF-8 of
 * its JSON. So a page, a part of a snapshot and a frame stay about this small.
 */
export const MAX_ITEM_BYTES = 1024 * 1024;
const COUNTED: ReadonlySet<string> = new Set(['thread.updated', 'proposal.created', 'proposal.resolved']);
/** What stands around the content of an item. */
const ENVELOPE_BYTES = 1024;

/** Refuses content that would make an item larger than `MAX_ITEM_BYTES`; `spare` is kept free for what is added later. */
export function checkItem(json: string, spare = 0): string {
  if (Buffer.byteLength(json) > MAX_ITEM_BYTES - ENVELOPE_BYTES - spare) {
    fail('invalid_argument', 'this is too large to send in one piece', { maxBytes: MAX_ITEM_BYTES });
  }
  return json;
}

/** Adds an event. `seq` has no gap: it is the highest stored one plus one, and a rollback gives the number back. `isOwners`: it is of words of theirs. */
export function append(o: Open, e: NewEvent, isOwners = false): EventRow {
  // `message.delta` and `state.changed` are sent live and never stored.
  if (!EVENT_TYPES.includes(e.type)) fail('invalid_argument', 'no such type of a stored event');
  const at = o.clock.now();
  const payload = cleaned(o, e.payload as unknown as Json, isOwners ? null : { thread: e.threadId ?? null });
  const seq = num(o.db.prepare('SELECT ifnull(max(seq), 0) + 1 AS n FROM events').get() ?? {}, 'n');
  const thread =
    e.threadId === undefined
      ? {}
      : {
          threadId: e.threadId,
          tseq: num(
            o.db
              .prepare('SELECT ifnull(max(tseq), 0) + 1 AS n FROM events WHERE thread_id = ?')
              .get([e.threadId]) ?? {},
            'n',
          ),
        };
  const row: EventRow = deepFreeze({ seq, ...thread, type: e.type, payload, at });
  // Every client has to be able to read what is stored.
  if (!validateEventFrame(row)) {
    const { path = '', rule = '' } = validateEventFrame.faults[0] ?? {};
    fail('invalid_argument', `the event ${e.type} has the wrong form: ${rule} at ${path || 'the top'}`);
  }
  // A purge may not fail for its size: its lists are the one item without a limit.
  const words = JSON.stringify(payload);
  if (e.type !== 'purge.applied') checkItem(words);
  const values = [seq, row.threadId ?? null, row.tseq ?? null, row.type, words, at, at];
  // Ordinary events can also be written before the Vault migration. An empty talk means shared.
  if (e.vaultChipThread === undefined) {
    o.db
      .prepare(
        `INSERT INTO events (seq, thread_id, tseq, type, payload, at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(values);
  } else {
    o.db
      .prepare(
        `INSERT INTO events (seq, thread_id, tseq, type, payload, at, created_at, vault_chip_thread)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run([...values, e.vaultChipThread]);
  }
  o.events.push(row);
  // Others than cards and messages that change what the inbox counts: a thread that is archived or comes back.
  if (COUNTED.has(e.type)) o.inboxTouched = true;
  return row;
}

export const eventRow = (r: Row): EventRow => ({
  seq: num(r, 'seq'),
  ...(r['thread_id'] === null ? {} : { threadId: text(r, 'thread_id'), tseq: num(r, 'tseq') }),
  type: text(r, 'type') as EventType,
  payload: json(r, 'payload'),
  at: num(r, 'at'),
});

/** What stands around a payload or a value in the JSON of a page, at most. */
const AROUND_BYTES = 200;

/** How many rows of these sizes, from the first on, fit into so many bytes. One that is larger by itself fits alone. */
export function fitting(sizes: readonly Row[], maxBytes: number): number {
  let sum = 0;
  const n = sizes.findIndex((r) => (sum += num(r, 'size') + AROUND_BYTES) > maxBytes);
  return n === -1 ? sizes.length : Math.max(1, n);
}

export interface EventQuery {
  after: number;
  limit: number;
  threadId?: string;
  /** Ends the page at a whole event before this many bytes. Only the sizes of the others are read. */
  maxBytes?: number;
}

export function readEvents(db: SqlDriver, q: EventQuery): EventRow[] {
  const rows = (columns: string, limit: number): Row[] =>
    q.threadId === undefined
      ? db.prepare(`SELECT ${columns} FROM events WHERE seq > ? ORDER BY seq LIMIT ?`).all([q.after, limit])
      : db
          .prepare(`SELECT ${columns} FROM events WHERE thread_id = ? AND seq > ? ORDER BY tseq LIMIT ?`)
          .all([q.threadId, q.after, limit]);
  const limit =
    q.maxBytes === undefined ? q.limit : fitting(rows('octet_length(payload) AS size', q.limit), q.maxBytes);
  return rows('*', limit).map(eventRow);
}
