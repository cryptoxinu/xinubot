import type { JsonObject, Labels } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Store, Tx } from '../store/index.ts';
import type { Check, JobFault, JobKind, JobRow, JobState, Output } from './types.ts';

/** How long a job that is over is known. The files that came of it lie with their cards for as long as those do. */
const KEPT_MS = 30 * 24 * 60 * 60 * 1000;

/** Everything that a job has given, in one column: a report belongs to a result as its files do. */
export interface Given {
  files: Output[];
  notes: string[];
  report?: JsonObject;
}
const json = (v: unknown): string => JSON.stringify(v);
/** Digests and ids of ours are no words, and a filter of secrets could take one for a key. */
const NOT_WORDS = new Set(['blob', 'sha256', 'tag', 'card', 'pictures']);
/** The same value with other words. */
export function inWords(v: unknown, change: (text: string) => string, key = ''): unknown {
  if (typeof v === 'string') return NOT_WORDS.has(key) ? v : change(v);
  if (Array.isArray(v)) return v.map((x) => inWords(x, change, key));
  if (typeof v !== 'object' || v === null) return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, inWords(x, change, k)]));
}
/** As it is stored: every word in it has gone through the filter of the store, as one of this conversation. */
const cleaned = (t: Tx, v: unknown, threadId: string): string =>
  json(inWords(v, (text) => t.clean(text, threadId)));

function rowOf(r: Record<string, unknown>): JobRow {
  const text = (name: string): string => String(r[name]);
  const parsed = <T>(name: string): T => JSON.parse(text(name)) as T;
  const { files, notes, report } = parsed<Given>('outputs');
  return {
    ...{ id: text('id'), threadId: text('thread_id'), runId: text('run_id'), bot: text('bot') },
    ...{ space: text('space'), kind: text('kind') as JobKind, route: text('route') as JobRow['route'] },
    ...{ state: text('state') as JobState, draft: r['draft'] === 1, labels: parsed<Labels>('labels') },
    ...{ args: parsed<JobRow['args']>('args'), checks: parsed<Check[]>('checks'), outputs: files, notes },
    ...(report === undefined ? {} : { report }),
    fault: r['fault'] === null ? null : parsed<JobFault>('fault'),
    isGiving: r['is_giving'] === 1,
    endedAt: r['ended_at'] === null ? null : Number(r['ended_at']),
    createdAt: Number(r['created_at']),
  };
}

export type Ending = Extract<JobState, 'done' | 'declined' | 'failed' | 'cancelled' | 'unknown'>;

/** The rows of `file_jobs`. A change of the state is an event in the same transaction. */
export class JobRows {
  readonly #store: () => Store;
  constructor(store: () => Store) {
    this.#store = store;
  }

  add(
    row: Pick<JobRow, 'id' | 'threadId' | 'runId' | 'bot' | 'space' | 'labels' | 'args'>,
    at: number,
  ): void {
    this.#store().tx((t) => {
      const { id, threadId, runId, bot, space, labels, args } = row;
      t.prepare(
        `INSERT INTO file_jobs (id, thread_id, run_id, bot, space, kind, route, state, draft, labels, args, checks,
           outputs, fault, is_giving, ended_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'library', 'queued', 0, ?, ?, '[]', ?, NULL, 0, NULL, ?)`,
      ).run([
        ...[id, threadId, runId, bot, space, args.options.kind, json(labels)],
        ...[cleaned(t, args, threadId), json({ files: [], notes: [] } satisfies Given), at],
      ]);
      said(t, threadId, id, 'queued');
    });
  }

  read(id: string): JobRow | null {
    const row = this.#store().readTx((r) => r.prepare('SELECT * FROM file_jobs WHERE id = ?').get([id]));
    return row === undefined ? null : rowOf(row);
  }

  /** False when it is over already: the end of a job is written once. */
  move(id: string, state: JobState): boolean {
    return this.#store().tx((t) => {
      const row = t
        .prepare('UPDATE file_jobs SET state = ? WHERE id = ? AND ended_at IS NULL RETURNING thread_id')
        .get([state, id]);
      if (row !== undefined) said(t, String(row['thread_id']), id, state);
      return row !== undefined;
    });
  }
  /** From here on a crash leaves a job of which nobody can say whether it was carried out. */
  gives(id: string): void {
    this.#store().tx((t) => t.prepare('UPDATE file_jobs SET is_giving = 1 WHERE id = ?').run([id]));
  }

  /** `may`: asked inside the transaction, right before the end is written. `also`: what is written together with it. */
  end(
    id: string,
    state: Ending,
    o: { at: number; checks?: Check[]; given?: Given; fault?: JobFault },
    may: () => boolean = () => true,
    also: (t: Tx) => void = () => undefined,
  ): boolean {
    const { at, checks = [], given = { files: [], notes: [] }, fault } = o;
    return this.#store().tx((t) => {
      if (!may()) return false;
      const row = t.prepare('SELECT thread_id FROM file_jobs WHERE id = ? AND ended_at IS NULL').get([id]);
      if (row === undefined) return false;
      const threadId = String(row['thread_id']);
      t.prepare(
        'UPDATE file_jobs SET state = ?, checks = ?, outputs = ?, fault = ?, ended_at = ? WHERE id = ?',
      ).run([
        ...[state, cleaned(t, checks, threadId), cleaned(t, given, threadId)],
        ...[fault === undefined ? null : cleaned(t, fault, threadId), at, id],
      ]);
      said(t, threadId, id, state);
      also(t);
      return true;
    });
  }

  /** Inside the transaction that makes the card of this file. */
  static shown(t: Tx, id: string, file: number, card: string): void {
    const change = 'UPDATE file_jobs SET outputs = json_set(outputs, ?, ?) WHERE id = ?';
    t.prepare(change).run([`$.files[${file}].card`, card, id]);
  }

  /** What an earlier daemon has left behind. Nothing of it is ever begun again by itself. */
  left(): JobRow[] {
    return this.#store().readTx((r: Reader) =>
      r.prepare('SELECT * FROM file_jobs WHERE ended_at IS NULL ORDER BY rowid').all().map(rowOf),
    );
  }
  tidy(now: number): void {
    this.#store().tx((t) => t.prepare('DELETE FROM file_jobs WHERE ended_at < ?').run([now - KEPT_MS]));
  }
}

function said(t: Tx, threadId: string, jobId: string, state: JobState): void {
  t.append({ type: 'filejob.changed', threadId, payload: { jobId, state } });
}
