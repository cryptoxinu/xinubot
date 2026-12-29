import type { Json } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { digests } from '../memory/tombstones.ts';
import { placeholder } from '../redact/patterns.ts';
import type { Tx } from '../store/index.ts';

// A name or an address in a right of a routine can turn out later to be a value for the vault. Nobody can read it there from
// then on, and the right goes on: a digest with the key of this database stands in its place, which is only ever compared.

const MARK = 'digest:';
// In hex, as the digest leaves out signs that make another address.
export const markOf = (r: Reader): ((text: string) => string) => {
  const digest = digests(r);
  return (text) => `${MARK}${digest(Buffer.from(text).toString('hex'))}`;
};

/** Whether what stands in a right is this. */
export const sameAs = (r: Reader): ((stored: string, text: string) => boolean) => {
  const mark = markOf(r);
  return (stored, text) => stored === text || (stored.startsWith(MARK) && stored === mark(text));
};

const eachText = (v: Json, of: (text: string) => string): Json => {
  if (typeof v === 'string') return of(v);
  if (typeof v !== 'object' || v === null) return v;
  if (Array.isArray(v)) return v.map((x) => eachText(x, of));
  return Object.fromEntries(Object.entries(v).map(([name, x]) => [name, eachText(x, of)]));
};
/** For the page that shows a right. */
export const readable = <T>(v: T): T =>
  eachText(v as Json, (s) => (s.startsWith(MARK) ? placeholder('password') : s)) as T;

/** Each text of the right in this row that `isSaid` tells of becomes a mark. */
export function hideInOrder(t: Tx, row: number, isSaid: (text: string) => boolean): void {
  const mark = markOf(t);
  const x = t.prepare('SELECT people, only_this FROM standing_orders WHERE rowid = ?').get([row]);
  if (x === undefined) return;
  const [people, only] = [x['people'], x['only_this']].map((stored) =>
    JSON.stringify(eachText(JSON.parse(String(stored)) as Json, (s) => (isSaid(s) ? mark(s) : s))),
  );
  t.prepare('UPDATE standing_orders SET people = ?, only_this = ? WHERE rowid = ?').run([
    ...[people ?? '[]', only ?? '{}', row],
  ]);
}
