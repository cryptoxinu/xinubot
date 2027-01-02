import { sha256Hex } from '@xinu/proto/signing';
import type { JsonObject } from '@xinu/proto';
import type { AuditSink } from '../ports.ts';
import type { Reader } from '../engine/rows.ts';
import type { BlobStore, Store } from '../store/index.ts';
import { type StoredCall, readJson } from '../tools/stored.ts';
import { wordsOf } from './query-check.ts';
import type { Question, RungNo } from './types.ts';

export const SEARCH_TOOL = 'web_search';
/** Rule 2. */
const MOST_A_RUNG = 2;
const MOST_BEFORE_BROWSER = 5;
const MOST = 6;

export type Refused = { account: string; reason: string };
const digest = (words: string): string => sha256Hex(words);

/**
 * What was asked before in a run, from the rows of its searches in the audit log. A row is written before its request
 * leaves, so neither a crash nor a repeated call gives a question more tries.
 */
export class Searches {
  readonly #store: () => Store;
  readonly #blobs: () => BlobStore;
  readonly #audit: () => AuditSink;

  constructor(o: { store: () => Store; blobs: () => BlobStore; audit: () => AuditSink }) {
    this.#store = o.store;
    this.#blobs = o.blobs;
    this.#audit = o.audit;
  }

  /** Of this question in its run: how often each rung was asked. */
  #asked(r: Reader, runId: string, words: string): Map<number, number> {
    const counts = new Map<number, number>();
    for (const body of rowsOf(r, [runId]))
      if (body['question'] === digest(words) && typeof body['rung'] === 'number')
        counts.set(body['rung'], (counts.get(body['rung']) ?? 0) + 1);
    return counts;
  }
  #hasTry(r: Reader, runId: string, words: string, rung: RungNo): boolean {
    const asked = this.#asked(r, runId, words);
    const sum = (upTo: number): number => [...asked].reduce((n, [k, c]) => n + (k <= upTo ? c : 0), 0);
    if ((asked.get(rung) ?? 0) >= MOST_A_RUNG) return false;
    // One of the six is kept for the browser, so that providers that fail cannot use it up.
    return rung <= 4 ? sum(4) < MOST_BEFORE_BROWSER && sum(7) < MOST : sum(7) < MOST;
  }
  hasTry(q: Pick<Question, 'runId' | 'words'>, rung: RungNo): boolean {
    return this.#store().readTx((r) => this.#hasTry(r, q.runId, q.words, rung));
  }

  /** Counts a try and writes down what is sent, right before it is sent. False, and nothing is written, without one. */
  begin(q: Question, rung: RungNo, provider: string): boolean {
    return this.#store().tx((t) => {
      if (!this.#hasTry(t, q.runId, q.words, rung)) return false;
      this.#audit().append(t, {
        kind: 'search',
        body: {
          ...{ runId: q.runId, stepId: q.opts.stepId, space: q.space, question: digest(q.words) },
          ...{ rung, provider, kind: q.kind, query: q.query },
          ...(q.opts.x === undefined ? {} : { x: { ...q.opts.x } }),
        },
      });
      return true;
    });
  }

  /** An account would not answer this question, so it is asked nowhere else in this task (rule 3). */
  refuse(runId: string, account: string, query: string, reason = 'the account refused it'): void {
    this.#store().tx((t) =>
      this.#audit().append(t, {
        kind: 'search',
        body: { runId, account, reason, question: digest(wordsOf(query)), refused: true },
      }),
    );
  }
  refusedIn(runId: string, words: string): Refused | null {
    return this.#store().readTx((r) => {
      const hit = rowsOf(r, treeOf(r, runId)).find(
        (b) => b['refused'] === true && b['question'] === digest(words),
      );
      const { account, reason } = (hit ?? {}) as Partial<Refused>;
      return account === undefined || reason === undefined ? null : { account, reason };
    });
  }

  /** Whether the policy or the owner said no to this question before in this task (rule 5). */
  async deniedIn(runId: string, words: string, but: string): Promise<boolean> {
    const rows = this.#store().readTx((r) => {
      const runs = treeOf(r, runId);
      return r
        .prepare(
          `SELECT s.result_blob FROM steps s WHERE s.run_id IN (${runs.map(() => '?').join(', ')})
             AND s.tool = ? AND s.id <> ? AND s.result_blob IS NOT NULL
             AND (s.status = 'failed' OR EXISTS (SELECT 1 FROM actions a WHERE a.step_id = s.id AND a.state = 'refused'))`,
        )
        .all([...runs, SEARCH_TOOL, but]);
    });
    for (const row of rows) {
      const { call, result } = await readJson<StoredCall>(this.#blobs(), String(row['result_blob'])).catch(
        () => ({ call: null, result: undefined }),
      );
      const query = (call?.args as JsonObject | undefined)?.['query'];
      if (typeof query !== 'string' || wordsOf(query) !== words) continue;
      if (result?.code === undefined || result.code === 'policy_blocked') return true;
    }
    return false;
  }
}

/** The run, those above it and all that they started. */
const treeOf = (r: Reader, runId: string): string[] =>
  r
    .prepare('SELECT id FROM runs WHERE root_id = (SELECT root_id FROM runs WHERE id = ?)')
    .all([runId])
    .map((x) => String(x['id']));

/** Read from the end back to where the first of these runs began. */
function rowsOf(r: Reader, runs: readonly string[]): JsonObject[] {
  const marks = runs.map(() => '?').join(', ');
  const before = r
    .prepare(
      `SELECT n FROM audit_log WHERE at < (SELECT min(created_at) FROM runs WHERE id IN (${marks}))
       ORDER BY n DESC LIMIT 1`,
    )
    .get([...runs]);
  return r
    .prepare(
      `SELECT body FROM audit_log WHERE n > ? AND kind = 'search'
         AND json_extract(body, '$.runId') IN (${marks}) ORDER BY n`,
    )
    .all([Number(before?.['n'] ?? 0), ...runs])
    .map((x) => JSON.parse(String(x['body'])) as JsonObject);
}
