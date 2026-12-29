import type { JsonObject, Labels, RunState } from '@xinu/proto';
import { ownerStopped } from '../engine/links.ts';
import { type Reader, isActive } from '../engine/rows.ts';
import type { Store, Tx } from '../store/index.ts';
import {
  type Check,
  DRAFTS,
  type Handoff,
  type JobFault,
  type JobKind,
  type JobRow,
  type JobState,
  type Output,
  type Review,
} from './types.ts';

/** How long a job that is over is known. The files that came of it lie with their cards for as long as those do. */
const KEPT_MS = 30 * 24 * 60 * 60 * 1000;

/** Some system holds need the owner to resume them. Only the device or host actually asked to stop work. */
export const ownerPause = (by: string): boolean => by === 'owner' || by === 'host' || by.startsWith('dev_');

/** Everything that a job has given, in one column: a report belongs to a result as its files do. */
export interface Given {
  files: Output[];
  notes: string[];
  report?: JsonObject;
  /** What a job waits for. Its end takes it out. */
  review?: Review;
  handoff?: Handoff;
  /** It is over, and neither its run nor the owner has heard of that yet. */
  isUntold?: true;
  /** It is over, and it was a file that the owner gave back. */
  isReturned?: true;
}
const json = (v: unknown): string => JSON.stringify(v);
/** Digests and ids of ours are no words, and a filter of secrets could take one for a key. */
const NOT_WORDS = new Set(['blob', 'sha256', 'tag', 'card', 'pictures', 'digest', 'picture']);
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
  const { files, notes, report, review, handoff, isReturned } = parsed<Given>('outputs');
  return {
    ...{ id: text('id'), threadId: text('thread_id'), runId: text('run_id'), bot: text('bot') },
    ...{ space: text('space'), kind: text('kind') as JobKind, route: text('route') as JobRow['route'] },
    ...{ state: text('state') as JobState, draft: r['draft'] === 1, labels: parsed<Labels>('labels') },
    ...{ args: parsed<JobRow['args']>('args'), checks: parsed<Check[]>('checks'), outputs: files, notes },
    ...(report === undefined ? {} : { report }),
    ...(review === undefined ? {} : { review }),
    ...(handoff === undefined ? {} : { handoff }),
    ...(isReturned === undefined ? {} : { isReturned }),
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

  /** `handoff`: nobody here does it, so it waits for the owner from the start. */
  add(
    row: Pick<JobRow, 'id' | 'threadId' | 'runId' | 'bot' | 'space' | 'labels' | 'args' | 'handoff'>,
    at: number,
  ): void {
    this.#store().tx((t) => {
      const { id, threadId, runId, bot, space, labels, args, handoff } = row;
      const { kind } = args.options;
      const [route, state] = handoff === undefined ? ['library', 'queued'] : ['owner', 'review'];
      const given: Given = { files: [], notes: [], ...(handoff === undefined ? {} : { handoff }) };
      t.prepare(
        `INSERT INTO file_jobs (id, thread_id, run_id, bot, space, kind, route, state, draft, labels, args, checks,
           outputs, fault, is_giving, ended_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, NULL, 0, NULL, ?)`,
      ).run([
        ...[id, threadId, runId, bot, space, kind, route, state, DRAFTS.includes(kind) ? 1 : 0],
        ...[json(labels), cleaned(t, args, threadId), cleaned(t, given, threadId), at],
      ]);
      said(t, threadId, id, state as JobState);
    });
  }

  read(id: string): JobRow | null {
    return this.#store().readTx((r) => JobRows.in(r, id));
  }
  static in(r: Reader, id: string): JobRow | null {
    const row = r.prepare('SELECT * FROM file_jobs WHERE id = ?').get([id]);
    return row === undefined ? null : rowOf(row);
  }

  /** From now on the owner has the word. False when it is over already. */
  waits(id: string, review: Review): boolean {
    return this.#store().tx((t) => {
      const row = JobRows.in(t, id);
      if (row === null || row.endedAt !== null) return false;
      t.prepare("UPDATE file_jobs SET state = 'review' WHERE id = ?").run([id]);
      JobRows.change(t, row, { review });
      said(t, row.threadId, id, 'review');
      return true;
    });
  }
  /** What a job waits for, as it is now. */
  static change(t: Tx, row: JobRow, now: Pick<Given, 'review' | 'handoff'>): void {
    const given: Given = { files: row.outputs, notes: row.notes, ...now };
    t.prepare('UPDATE file_jobs SET outputs = ? WHERE id = ?').run([cleaned(t, given, row.threadId), row.id]);
  }
  /** The jobs that nobody is at and that are not over: of a run, or all. */
  resting(runId?: string): JobRow[] {
    const of = runId === undefined ? '' : 'AND run_id = ?';
    return this.#store().readTx((r) =>
      r
        .prepare(
          `SELECT * FROM file_jobs WHERE state IN ('review', 'queued') AND ended_at IS NULL ${of} ORDER BY rowid`,
        )
        .all(runId === undefined ? [] : [runId])
        .map(rowOf),
    );
  }
  /** Whether the run is there that would take the result. */
  isWanted(job: Pick<JobRow, 'runId'>): boolean {
    return this.#store().readTx((r) => JobRows.isWantedIn(r, job));
  }
  static isWantedIn(r: Reader, { runId }: Pick<JobRow, 'runId'>): boolean {
    const row = r.prepare('SELECT state FROM runs WHERE id = ?').get([runId]);
    return row !== undefined && isActive(String(row['state']) as RunState);
  }
  /** Whether the owner has stopped the run that wanted it. */
  static isStoppedIn(r: Reader, { runId }: Pick<JobRow, 'runId'>): boolean {
    const read = r.prepare('SELECT state, state_reason, parent_id FROM runs WHERE id = ?');
    const seen = new Set<string>();
    while (!seen.has(runId)) {
      seen.add(runId);
      const row = read.get([runId]);
      if (row === undefined) return false;
      const state = row['state'];
      const reason = row['state_reason'];
      if (state !== 'cancelled' && state !== 'outcome_unknown') return false;
      if (reason !== 'parent')
        return reason === 'undo' || reason === 'host' || ownerStopped({ state, reason });
      if (typeof row['parent_id'] !== 'string') return false;
      runId = row['parent_id'];
    }
    return false;
  }
  /** The jobs that are over without anybody having heard of it, and no run is left that would say so. */
  static untold(r: Reader): JobRow[] {
    return r
      .prepare(
        "SELECT * FROM file_jobs WHERE ended_at IS NOT NULL AND outputs ->> '$.isUntold' = 1 ORDER BY rowid",
      )
      .all()
      .map(rowOf)
      .filter((job) => !JobRows.isWantedIn(r, job) && !JobRows.isStoppedIn(r, job));
  }
  /** Its run has the result, or the owner was told. */
  static heard(t: Tx, id: string): void {
    t.prepare("UPDATE file_jobs SET outputs = json_remove(outputs, '$.isUntold') WHERE id = ?").run([id]);
  }
  heard(id: string): void {
    this.#store().tx((t) => JobRows.heard(t, id));
  }

  /** A daemon was gone in the middle of it: it begins anew. Gives how often that has happened. */
  again(id: string): number {
    return this.#store().tx((t) => {
      const row = t
        .prepare(
          `UPDATE file_jobs SET state = 'queued', is_giving = 0,
             args = json_set(args, '$.tries', ifnull(args ->> '$.tries', 0) + 1)
           WHERE id = ? AND ended_at IS NULL RETURNING thread_id, args ->> '$.tries' AS tries`,
        )
        .get([id]);
      if (row !== undefined) said(t, String(row['thread_id']), id, 'queued');
      return Number(row?.['tries'] ?? 0);
    });
  }

  /** False when it is over already: the end of a job is written once. */
  move(id: string, state: JobState): boolean {
    return this.#store().tx((t) => {
      const row = t
        .prepare(
          'UPDATE file_jobs SET state = ?, is_giving = 0 WHERE id = ? AND ended_at IS NULL RETURNING thread_id',
        )
        .get([state, id]);
      if (row !== undefined) said(t, String(row['thread_id']), id, state);
      return row !== undefined;
    });
  }
  /** From here on its file is on the way to the conversation. It is there only once the end of the job is written. */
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
      const row = JobRows.in(t, id);
      if (row === null || row.endedAt !== null) return false;
      const { threadId, handoff } = row;
      const kept: Given = {
        ...given,
        isUntold: true,
        ...(handoff?.returned === undefined ? {} : { isReturned: true as const }),
      };
      t.prepare(
        'UPDATE file_jobs SET state = ?, checks = ?, outputs = ?, fault = ?, ended_at = ? WHERE id = ?',
      ).run([
        ...[state, cleaned(t, checks, threadId), cleaned(t, kept, threadId)],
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

  /** What an earlier daemon has left behind. */
  left(): JobRow[] {
    return this.#store().readTx((r: Reader) =>
      r.prepare('SELECT * FROM file_jobs WHERE ended_at IS NULL ORDER BY rowid').all().map(rowOf),
    );
  }
  tidy(now: number): void {
    this.#store().tx((t) => t.prepare('DELETE FROM file_jobs WHERE ended_at < ?').run([now - KEPT_MS]));
  }
}

export function said(t: Tx, threadId: string, jobId: string, state: JobState): void {
  t.append({ type: 'filejob.changed', threadId, payload: { jobId, state } });
}
