import type { Swap } from '../redact/withheld.ts';
import type { Row, SqlDriver, Tx } from '../store/index.ts';
import { REMOVED } from './chip.ts';
import type { Other, Value } from './elsewhere.ts';
import type { SealedItem, Source } from './items.ts';
import type { StaysKind } from './withdraw-signed.ts';
import type { Words } from './withdraw-files.ts';

/*
 * A withdrawal that goes on behind its message (L80b, rule 27e), as it is written down. It has the words, as after a
 * restart nobody else would know what to look for. They stand in the older messages of the same database just as long, and
 * go with the last of them, in one transaction.
 */

type Reader = Pick<SqlDriver, 'prepare'>;

/** How a value was found, for the log of the audit. */
export type By = 'reader' | 'model' | 'intake' | 'owner';
/** `isForgotten`: the owner wants it kept nowhere, so its words go all the same and only the marker stands there. */
export type JobValue = Value & { isForgotten?: true };
export interface Job {
  /** Of the removal that it ends with. */
  tombstone: string;
  threadId: string;
  space: string;
  source: Source;
  /** Null: nobody has seen the words in the message itself. */
  since: number | null;
  was: string[];
  /** The words are of a device that may be a stranger's: see `Words`. */
  isInQuestion?: boolean;
  values: JobValue[];
  by: By;
  sealed: Pick<SealedItem, 'item' | 'how'>[];
  /** What is done of it: what the owner said and is written anew, or is still to be. */
  said: Source[];
  actions: { id: string; waited: boolean }[];
  /** For the apps, at the end. */
  seqs: number[];
  reworded: string[];
  /** The conversations in which the words stood, and the first time that they did. */
  threads: string[];
  from: number | null;
  stays: StaysKind[];
  /** Imported conversations that are out of the index and go into it again. */
  chats: string[];
}
/** Other words of the owner with a value. `n`: so many places its words were sealed of, for "Undo". */
export interface Waiting {
  source: Source;
  items: (Pick<SealedItem, 'item' | 'version' | 'said'> & { n: number })[];
}

const KEY = 'vault_withdrawal:';
const keyOf = (tombstone: string): string => `${KEY}${tombstone}`;
const parsedOf = <T>(v: unknown): T => JSON.parse(String(v)) as T;
const parsed = <T>(x: Row): T => parsedOf<T>(x['value']);

export const wordsOfJob = ({ threadId, space, source, since, was, isInQuestion, values }: Job): Words => ({
  ...{ threadId, space, source, since: since ?? Infinity, was, others: [] },
  isInQuestion: isInQuestion === true,
  swaps: values.map(({ words, item, standIn, isForgotten }): Swap =>
    isForgotten === true ? { words, item: '', standIn: REMOVED, named: standIn } : { words, item, standIn },
  ),
});
/** `others`: with how often each value stands there. */
export function begin(t: Tx, job: Job, others: readonly Other[], now: number): void {
  const add = t.prepare('INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?)');
  add.run([keyOf(job.tombstone), JSON.stringify(job), now]);
  for (const [i, { source, items, counts }] of others.entries()) {
    const waiting: Waiting = {
      source,
      items: items.map(({ item, version, said }) => ({ item, version, said, n: counts.get(item) ?? 0 })),
    };
    add.run([`${keyOf(job.tombstone)}:${String(i).padStart(6, '0')}`, JSON.stringify(waiting), now]);
  }
}
export const keep = (t: Tx, job: Job): void =>
  void t.prepare('UPDATE meta SET value = ? WHERE key = ?').run([JSON.stringify(job), keyOf(job.tombstone)]);
export function end(t: Tx, { tombstone }: Job): void {
  t.prepare("DELETE FROM meta WHERE key = ?1 OR key GLOB ?1 || ':*'").run([keyOf(tombstone)]);
}
/** Those that an earlier daemon has left, the oldest first. */
export const allJobs = (r: Reader): Job[] =>
  r
    .prepare(`SELECT value FROM meta WHERE key GLOB '${KEY}*' AND key NOT GLOB '${KEY}*:*' ORDER BY key`)
    .all()
    .map((x) => asItStands(r, parsed<Job>(x)));
export const waitingOf = (r: Reader, { tombstone }: Job): string[] =>
  r
    .prepare("SELECT key FROM meta WHERE key GLOB ? || ':*' ORDER BY key")
    .all([keyOf(tombstone)])
    .map((x) => String(x['key']));
/** Takes it off the list, in the transaction that writes it. */
export function take(t: Tx, key: string): Waiting | null {
  const row = t.prepare('DELETE FROM meta WHERE key = ? RETURNING value').get([key]);
  return row === undefined ? null : parsed<Waiting>(row);
}
/** What was sealed of the words of others, and is written with them later. A new key for the item needs it as well. */
export interface Sealed {
  key: string;
  source: Source;
  said: string;
}
export const sealedOf = (r: Reader, item: string, version: number): Sealed[] =>
  r
    .prepare(
      `SELECT m.key, m.value -> '$.source' AS source, i.value ->> '$.said' AS said
       FROM meta m, json_each(m.value, '$.items') i
       WHERE m.key GLOB '${KEY}*:*' AND i.value ->> '$.item' = ? AND i.value ->> '$.version' = ? ORDER BY m.key`,
    )
    .all([item, version])
    .map((x) => ({ key: String(x['key']), source: parsedOf(x['source']), said: String(x['said']) }));
/** It is sealed anew. False: it is on no list any more, as it was written meanwhile. */
export function sealAnew(t: Tx, { key, said }: Sealed, next: string): boolean {
  const row = t.prepare('SELECT value FROM meta WHERE key = ?').get([key]);
  if (row === undefined) return false;
  const { source, items } = parsed<Waiting>(row);
  const now: Waiting = { source, items: items.map((i) => (i.said === said ? { ...i, said: next } : i)) };
  t.prepare('UPDATE meta SET value = ? WHERE key = ?').run([JSON.stringify(now), key]);
  return true;
}
/** Nothing has become of its items since the job was read. */
export const isAsItStands = (r: Reader, job: Job): boolean =>
  isSameStanding(job.values, asItStands(r, job).values);
export const isSameStanding = (a: readonly JobValue[], b: readonly JobValue[]): boolean =>
  a.length === b.length && a.every((v, i) => v.item === b[i]?.item && v.isForgotten === b[i]?.isForgotten);
/**
 * The job with what the owner has said of its items meanwhile. One that is no secret after all is none of its business
 * any more, and one that was purged is: of that nothing may stay, in the vault or in older words.
 */
export function asItStands(r: Reader, job: Job): Job {
  const items = JSON.stringify([...new Set(job.values.map((v) => v.item))]);
  const those = (sql: string): Set<string> =>
    new Set(
      r
        .prepare(sql)
        .all([items])
        .map((x) => String(x['item'])),
    );
  const there = those(
    "SELECT id AS item FROM vault_items WHERE state <> 'removed' AND id IN (SELECT value FROM json_each(?))",
  );
  const purged = those(
    `SELECT match ->> '$.item' AS item FROM tombstones WHERE kind = 'vault_item' AND mode = 'purge'
       AND match ->> '$.item' IN (SELECT value FROM json_each(?))`,
  );
  return {
    ...job,
    values: job.values.flatMap(({ words, item, standIn, title }): JobValue[] => {
      const value = { words, item, standIn, title };
      return purged.has(item) ? [{ ...value, isForgotten: true }] : there.has(item) ? [value] : [];
    }),
    sealed: job.sealed.filter((s) => !purged.has(s.item)),
  };
}
