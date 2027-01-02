import type { Json, JsonObject, MessageBlock } from '@xinu/proto';
import { moveOffset } from '../redact/edits.ts';
import type { Whose } from '../redact/withheld.ts';
import { addRef, dropRef } from './blob-rows.ts';
import type { Row, SqlDriver } from './driver.ts';
import { checkItem, fitting } from './events.ts';
import { type Open, type OwnerStateRow, cleaned, deepFreeze, fail, isObject, json, num, text } from './tx.ts';

const KEY = /^(?:roster|dayparts|alarms|noticing|(?:read|unsent|alarms):thr_[0-9A-Z]{26})$/;

export const MAX_TEXT = 100_000;
const MAX_FILES = 100;

type Range = NonNullable<Extract<MessageBlock, { type: 'text' }>['ranges']>[number];

/** Redacts text and moves the ranges that point into it, in one step. */
export function cleanRanged<R extends { start: number; end: number }>(
  o: Open,
  words: string,
  ranges: readonly R[],
  whose: Whose = null,
): { text: string; ranges: R[] } {
  const { text: out, edits } = o.redactor.redact(words, 'store', whose);
  const moved = ranges.map((r) => ({
    ...r,
    start: moveOffset(r.start, edits, 'start'),
    end: moveOffset(r.end, edits, 'end'),
  }));
  return { text: out, ranges: moved };
}

const blobsOf = (value: Json): string[] => {
  const list = isObject(value) ? value['attachments'] : undefined;
  return Array.isArray(list)
    ? list.flatMap((a) => (isObject(a) && typeof a['blob'] === 'string' ? [a['blob']] : []))
    : [];
};

const toState = (r: Row): OwnerStateRow => ({
  key: text(r, 'key'),
  rev: num(r, 'rev'),
  stateSeq: num(r, 'state_seq'),
  deviceId: text(r, 'device_id'),
  at: num(r, 'updated_at'),
  value: json(r, 'value'),
});

export function readState(db: SqlDriver, key: string): OwnerStateRow | undefined {
  const row = db.prepare('SELECT * FROM owner_state WHERE key = ?').get([key]);
  return row === undefined ? undefined : toState(row);
}

/** In the order of `stateSeq`. `maxBytes`: ends at a whole value before it; only the sizes of `limit` are read. */
export type StateQuery = { after: number; limit?: number; maxBytes?: number } | { key: string };

export function readStates(db: SqlDriver, q: StateQuery): OwnerStateRow[] {
  if ('key' in q) return db.prepare('SELECT * FROM owner_state WHERE key = ?').all([q.key]).map(toState);
  const rows = (columns: string, limit: number): Row[] =>
    db
      .prepare(`SELECT ${columns} FROM owner_state WHERE state_seq > ? ORDER BY state_seq LIMIT ?`)
      .all([q.after, limit]);
  const most = q.limit ?? -1;
  const limit =
    q.maxBytes === undefined ? most : fitting(rows('octet_length(value) AS size', most), q.maxBytes);
  return rows('*', limit).map(toState);
}

/** The threads whose unsent text has this file attached, with the media type it is attached as. */
export const unsentWith = (db: SqlDriver, sha256: string): { threadId: string; mediaType: string }[] =>
  db
    .prepare(
      `SELECT substr(s.key, length('unsent:') + 1) AS thread_id, json_extract(a.value, '$.mediaType') AS media_type
       FROM owner_state s, json_each(s.value, '$.attachments') a
       WHERE s.key GLOB 'unsent:*' AND json_extract(a.value, '$.blob') = ?`,
    )
    .all([sha256])
    .map((r) => ({ threadId: text(r, 'thread_id'), mediaType: text(r, 'media_type') }));

/** The number of the newest change. */
export const stateHead = (db: SqlDriver): number =>
  num(db.prepare('SELECT ifnull(max(state_seq), 0) AS n FROM owner_state').get() ?? {}, 'n');

/** Unsent text becomes a message, so it has the limits of one. */
function checkSize({ text: words, attachments }: JsonObject): void {
  if (typeof words === 'string' && words.length > MAX_TEXT) fail('invalid_argument', 'the text is too long');
  if (Array.isArray(attachments) && attachments.length > MAX_FILES) {
    fail('invalid_argument', 'too many files are attached');
  }
}

/** The value as it is stored: cleaned, and the ranges moved with the text they point into. */
export function asStored(o: Open, given: Json | null): Json {
  if (!isObject(given) || typeof given['text'] !== 'string') return cleaned(o, given, null);
  // The text is cleaned once, together with the ranges.
  const value = cleaned(o, { ...given, text: '' }, null);
  if (!isObject(value)) return value;
  const ranges = (Array.isArray(given['ranges']) ? given['ranges'] : []) as unknown as Range[];
  const clean = cleanRanged(o, given['text'], ranges);
  return {
    ...value,
    text: clean.text,
    ...(ranges.length > 0 ? { ranges: clean.ranges as unknown as Json } : {}),
  };
}

/** Stores a value the owner expects on the other device (R-096). Null clears it; the row stays with a higher `rev`. */
export function putState(o: Open, s: { key: string; value: Json | null; deviceId: string }): OwnerStateRow {
  if (!KEY.test(s.key)) fail('invalid_argument', 'no such key of owner state');
  const old = readState(o.db, s.key);
  const value = asStored(o, s.value);
  if (isObject(value)) checkSize(value);
  const row: OwnerStateRow = {
    key: s.key,
    rev: (old?.rev ?? 0) + 1,
    stateSeq: stateHead(o.db) + 1,
    deviceId: s.deviceId,
    at: o.clock.now(),
    value,
  };
  const words = checkItem(JSON.stringify(value));
  // The new references first, so that a blob in both values is never without one.
  for (const sha of blobsOf(value)) addRef(o.db, sha);
  for (const sha of blobsOf(old?.value ?? null)) dropRef(o, sha);
  o.db
    .prepare(
      `INSERT INTO owner_state (key, value, rev, state_seq, device_id, updated_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, rev = excluded.rev, state_seq = excluded.state_seq,
         device_id = excluded.device_id, updated_at = excluded.updated_at`,
    )
    .run([row.key, words, row.rev, row.stateSeq, row.deviceId, row.at, row.at]);
  o.states.push(deepFreeze(row));
  if (s.key.startsWith('read:')) o.inboxTouched = true;
  return row;
}
