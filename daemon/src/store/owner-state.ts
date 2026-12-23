import type { Json, JsonObject, MessageBlock } from '@xinu/proto';
import { moveOffset } from '../redact/pattern-redactor.ts';
import { addRef, dropRef } from './blob-rows.ts';
import type { Row, SqlDriver } from './driver.ts';
import { type Open, type OwnerStateRow, cleaned, deepFreeze, fail, isObject, json, num, text } from './tx.ts';

const KEY = /^(?:roster|(?:read|unsent):thr_[0-9A-Z]{26})$/;

export const MAX_TEXT = 100_000;
const MAX_FILES = 100;

type Range = NonNullable<Extract<MessageBlock, { type: 'text' }>['ranges']>[number];

/** Redacts text and moves the ranges that point into it, in one step. */
export function cleanRanged<R extends { start: number; end: number }>(
  o: Open,
  words: string,
  ranges: readonly R[],
): { text: string; ranges: R[] } {
  const { text: out, edits } = o.redactor.redact(words, 'store');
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

export function readStates(db: SqlDriver, q: { after: number } | { key: string }): OwnerStateRow[] {
  const rows =
    'key' in q
      ? db.prepare('SELECT * FROM owner_state WHERE key = ?').all([q.key])
      : db.prepare('SELECT * FROM owner_state WHERE state_seq > ? ORDER BY state_seq').all([q.after]);
  return rows.map(toState);
}

/** Unsent text becomes a message, so it has the limits of one. */
function checkSize({ text: words, attachments }: JsonObject): void {
  if (typeof words === 'string' && words.length > MAX_TEXT) fail('invalid_argument', 'the text is too long');
  if (Array.isArray(attachments) && attachments.length > MAX_FILES) {
    fail('invalid_argument', 'too many files are attached');
  }
}

/** Stores a value the owner expects on the other device (R-096). Null clears it; the row stays with a higher `rev`. */
export function putState(o: Open, s: { key: string; value: Json | null; deviceId: string }): OwnerStateRow {
  if (!KEY.test(s.key)) fail('invalid_argument', 'no such key of owner state');
  const old = readState(o.db, s.key);
  const ranged = isObject(s.value) && typeof s.value['text'] === 'string';
  let value: Json = cleaned(o, ranged ? { ...(s.value as JsonObject), text: '' } : s.value);
  if (isObject(s.value) && isObject(value) && typeof s.value['text'] === 'string') {
    const ranges = (Array.isArray(s.value['ranges']) ? s.value['ranges'] : []) as unknown as Range[];
    const clean = cleanRanged(o, s.value['text'], ranges);
    value = {
      ...value,
      text: clean.text,
      ...(ranges.length > 0 ? { ranges: clean.ranges as unknown as Json } : {}),
    };
  }
  if (isObject(value)) checkSize(value);
  const row: OwnerStateRow = {
    key: s.key,
    rev: (old?.rev ?? 0) + 1,
    stateSeq: num(
      o.db.prepare('SELECT ifnull(max(state_seq), 0) + 1 AS n FROM owner_state').get() ?? {},
      'n',
    ),
    deviceId: s.deviceId,
    at: o.clock.now(),
    value,
  };
  // The new references first, so that a blob in both values is never without one.
  for (const sha of blobsOf(value)) addRef(o.db, sha);
  for (const sha of blobsOf(old?.value ?? null)) dropRef(o.db, sha);
  o.db
    .prepare(
      `INSERT INTO owner_state (key, value, rev, state_seq, device_id, updated_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, rev = excluded.rev, state_seq = excluded.state_seq,
         device_id = excluded.device_id, updated_at = excluded.updated_at`,
    )
    .run([row.key, JSON.stringify(value), row.rev, row.stateSeq, row.deviceId, row.at, row.at]);
  o.states.push(deepFreeze(row));
  if (s.key.startsWith('read:')) o.inboxTouched = true;
  return row;
}
