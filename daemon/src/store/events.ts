import { EVENT_TYPES, type EventPayloads, type EventType, type Json } from '@xinu/proto';
import { validateEventFrame } from '@xinu/proto/validators';
import type { Row, SqlDriver } from './driver.ts';
import { type EventRow, type Open, cleaned, deepFreeze, fail, json, num, text } from './tx.ts';

/** An event with the payload that belongs to its type. */
export type NewEvent = {
  [K in EventType]: { type: K; threadId?: string; payload: EventPayloads[K] };
}[EventType];

/** Adds an event. `seq` has no gap: it is the highest stored one plus one, and a rollback gives the number back. */
export function append(o: Open, e: NewEvent): EventRow {
  // `message.delta` and `state.changed` are sent live and never stored.
  if (!EVENT_TYPES.includes(e.type)) fail('invalid_argument', 'no such type of a stored event');
  const at = o.clock.now();
  const payload = cleaned(o, e.payload as unknown as Json);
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
  o.db
    .prepare(
      'INSERT INTO events (seq, thread_id, tseq, type, payload, at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run([seq, row.threadId ?? null, row.tseq ?? null, row.type, JSON.stringify(payload), at, at]);
  o.events.push(row);
  // A thread that is archived or comes back changes what the inbox counts.
  if (e.type === 'thread.updated') o.inboxTouched = true;
  return row;
}

const toEvent = (r: Row): EventRow => ({
  seq: num(r, 'seq'),
  ...(r['thread_id'] === null ? {} : { threadId: text(r, 'thread_id'), tseq: num(r, 'tseq') }),
  type: text(r, 'type') as EventType,
  payload: json(r, 'payload'),
  at: num(r, 'at'),
});

export function readEvents(
  db: SqlDriver,
  q: { after: number; limit: number; threadId?: string },
): EventRow[] {
  const rows =
    q.threadId === undefined
      ? db.prepare('SELECT * FROM events WHERE seq > ? ORDER BY seq LIMIT ?').all([q.after, q.limit])
      : db
          .prepare('SELECT * FROM events WHERE thread_id = ? AND seq > ? ORDER BY tseq LIMIT ?')
          .all([q.threadId, q.after, q.limit]);
  return rows.map(toEvent);
}
