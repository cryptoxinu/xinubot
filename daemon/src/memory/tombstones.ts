import { createHmac } from 'node:crypto';
import type { Row } from '../store/driver.ts';
import type { Tx } from '../store/index.ts';
import type { Key, Reader } from './types.ts';

/** Ids and digests only: a tombstone never holds what it is about. */
export interface Match {
  refs: string[];
  keyDigests: string[];
  valueDigests: string[];
}

/** A value as it is compared: without case, spaces at the ends or marks around it. */
export const plain = (text: string): string =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[“”„«»"'‘’`]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.,;:!?]+|[\s.,;:!?]+$/g, '');

/** Whether the words of `part` stand in `text` one after another, and not inside other words. */
export const holds = (text: string, part: string): boolean =>
  part !== '' &&
  ` ${text.replace(/[^\p{L}\p{N}]+/gu, ' ')} `.includes(` ${part.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `);

const digestKey = (r: Reader): string =>
  String(r.prepare("SELECT value FROM meta WHERE key = 'digest_key'").get()?.['value']);
export function digests(r: Reader): (text: string) => string {
  const key = digestKey(r);
  return (text) => createHmac('sha256', key).update(plain(text)).digest('hex');
}
export const keyText = (k: Key): string => [k.scope, k.subject, k.predicate].join('\n');

/** For a condition in the statement of every search: what is named here is not found. */
export const HIDDEN = "SELECT r.value FROM tombstones t, json_each(t.match, '$.refs') r";

export function putTombstone(
  t: Tx,
  o: {
    id: string;
    kind: string;
    match: Match;
    reason: string;
    mode: 'suppress' | 'purge';
    gitObjects?: string[];
    at: number;
  },
): void {
  t.prepare(
    `INSERT INTO tombstones (id, kind, match, reason, mode, git_objects, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run([
    ...[o.id, o.kind, JSON.stringify(o.match), o.reason, o.mode],
    ...[o.gitObjects === undefined ? null : JSON.stringify(o.gitObjects), o.at],
  ]);
}

/**
 * What a tombstone over these ids names: the rows, the messages they come from with the round of talk around each, and
 * the digests by which the same thing is known again. A session that is read later finds none of it.
 */
export function matchOf(r: Reader, refs: readonly string[]): Match {
  const digest = digests(r);
  const facts = r
    .prepare('SELECT * FROM facts WHERE id IN (SELECT value FROM json_each(?))')
    .all([JSON.stringify(refs)]);
  const messages = facts.flatMap((f) => (typeof f['source_msg'] === 'string' ? [f['source_msg']] : []));
  const rounds = r
    .prepare(
      `SELECT DISTINCT c.path FROM messages m JOIN chunks c ON c.kind = 'round' AND c.file_sha = m.run_id
       WHERE m.id IN (SELECT value FROM json_each(?))`,
    )
    .all([JSON.stringify([...refs, ...messages])])
    .map((c) => String(c['path']));
  const key = (f: Row): string =>
    keyText({
      ...{ scope: String(f['scope']), subject: String(f['subject']), predicate: String(f['predicate']) },
    });
  return {
    refs: [...new Set([...refs, ...messages, ...rounds])],
    keyDigests: [...new Set(facts.map((f) => digest(key(f))))],
    valueDigests: [...new Set(facts.map((f) => digest(String(f['value']))))],
  };
}

/**
 * Whether the owner has had this forgotten. Only a new statement of the owner brings it back: `saidAt` is when the
 * owner said it, and what they had forgotten after that stays forgotten.
 */
export function isTombstoned(r: Reader, f: Key & { value: string }, saidAt = 0): boolean {
  const digest = digests(r);
  return (
    r
      .prepare(
        `SELECT 1 AS n FROM tombstones t WHERE EXISTS (SELECT 1 FROM json_each(t.match, '$.keyDigests') WHERE value = ?)
           AND EXISTS (SELECT 1 FROM json_each(t.match, '$.valueDigests') WHERE value = ?) AND t.created_at >= ? LIMIT 1`,
      )
      .get([digest(keyText(f)), digest(f.value), saidAt]) !== undefined
  );
}
