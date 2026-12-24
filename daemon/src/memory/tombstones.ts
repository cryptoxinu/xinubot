import { createHmac } from 'node:crypto';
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
  o: { id: string; kind: string; match: Match; reason: string; mode: 'suppress' | 'purge'; at: number },
): void {
  t.prepare(
    'INSERT INTO tombstones (id, kind, match, reason, mode, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run([o.id, o.kind, JSON.stringify(o.match), o.reason, o.mode, o.at]);
}

/** Whether the owner has had this forgotten. Only a new statement of the owner brings it back. */
export function isTombstoned(r: Reader, f: Key & { value: string }): boolean {
  const digest = digests(r);
  return (
    r
      .prepare(
        `SELECT 1 AS n FROM tombstones t WHERE EXISTS (SELECT 1 FROM json_each(t.match, '$.keyDigests') WHERE value = ?)
           AND EXISTS (SELECT 1 FROM json_each(t.match, '$.valueDigests') WHERE value = ?) LIMIT 1`,
      )
      .get([digest(keyText(f)), digest(f.value)]) !== undefined
  );
}
