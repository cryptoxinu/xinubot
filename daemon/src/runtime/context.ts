import type { Labels } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { CanonicalMessage, ContentBlock, ModelRef } from '../models/types.ts';
import { NOTES, withVolatile } from '../prompt/volatile.ts';
import type { Clock } from '../ports.ts';
import type { BlobStore, Store, Tx } from '../store/index.ts';
import { type JsonBlob, type StoredCall, jsonBlob, readJson } from '../tools/stored.ts';
import type { Session } from './session.ts';

/** What the blob of a model step holds. It is written before the request, and again with the answer. */
export interface StoredStep {
  v: 1;
  sessionId: string;
  /** The model that answered; before that, null. */
  ref: ModelRef | null;
  /** What this step added to the conversation. */
  input: CanonicalMessage[];
  volatile: string;
  /** No message before this step had a volatile text any more when it was sent. */
  alone?: true;
  /** Null: no answer came, or none that counts. */
  output: CanonicalMessage | null;
  /** No part of the conversation: a turn that saves notes, or one that writes the log of a compaction. */
  aside?: 'flush' | 'log';
  /** What the estimate said of the whole request, and what the provider did. */
  size?: { estimate: number; reported: number };
}

/** A tool step that followed a model step. `stored` is null for one that ended before it could note anything. */
export interface ToolStep {
  id: string;
  stored: StoredCall | null;
}
/** The newest step of the conversation. */
export interface Tail {
  runId: string;
  step: StoredStep;
  tools: ToolStep[];
}

/**
 * Longer than a provider keeps a cache. After such a pause the whole context is written anew in any case, so the
 * volatile texts of the runs before, which stay in their places until then, are left out from there on.
 */
const COLD_MS = 10 * 60_000;
/** More steps than one run can have. */
const TAIL_ROWS = 100;

type ToolCallBlock = Extract<ContentBlock, { type: 'tool_call' }>;
export const callsOf = (m: CanonicalMessage | null | undefined): ToolCallBlock[] =>
  m?.content.filter((b) => b.type === 'tool_call') ?? [];
/** The same model through the same sign-in: provider state, caches and limits do not cross from one to another. */
export const sameModel = (a: ModelRef | null, b: ModelRef | null): boolean =>
  a !== null && b !== null && a.provider === b.provider && a.model === b.model && a.profile === b.profile;
/** Each entry once, where it stands first. */
export const unique = (chain: readonly ModelRef[]): ModelRef[] =>
  chain.filter((r, i) => chain.findIndex((x) => sameModel(x, r)) === i);
/** A blob that a purge has taken. */
export const isGone = (e: unknown): boolean => e instanceof XinuError && e.code === 'not_found';
/** What stands for a step that a purge has taken: that it was, and nothing of it. */
const PURGED: StoredStep = { v: 1, sessionId: '', ref: null, input: [], volatile: '', output: null };
const hasState = (m: CanonicalMessage): boolean => m.content.some((b) => b.type === 'provider_state');
export const withoutState = (m: CanonicalMessage): CanonicalMessage =>
  hasState(m) ? { ...m, content: m.content.filter((b) => b.type !== 'provider_state') } : m;
const bare = ({ role, content }: CanonicalMessage): CanonicalMessage => ({ role, content });

/** A text of ours among the messages, marked as notes. */
export const noted = (text: string): CanonicalMessage => ({
  ...{ role: 'user', content: [{ type: 'text', text: `${NOTES}${text}` }] },
});

/** What a session starts with, after its prefix. */
export function openingMessages(s: Pick<Session, 'opening'>): CanonicalMessage[] {
  const o = s.opening;
  if (o === null) return [];
  if ('log' in o) return [...(o.log === '' ? [] : [noted(o.log)]), ...o.messages];
  const digest = `, not the owner's words. What was said here before, in short:\n${o.digest}`;
  return [...(o.digest === '' ? [] : [noted(digest)]), ...o.exchanges];
}

/** Reads the conversation of a session back from its steps, in their order. */
export class Contexts {
  readonly #clock: Clock;
  readonly #store: () => Store;
  readonly #blobs: () => BlobStore;

  constructor(clock: Clock, store: () => Store, blobs: () => BlobStore) {
    this.#clock = clock;
    this.#store = store;
    this.#blobs = blobs;
  }

  blob(step: StoredStep, labels: Labels): JsonBlob {
    return jsonBlob(this.#blobs(), step, { origin: 'agent', labels });
  }
  /** Puts another blob in the place of the one that a step holds. */
  swap(t: Tx, stepId: string, from: string | null, to: JsonBlob): void {
    if (from === to.sha256) return;
    to.put(t);
    if (from !== null) this.#blobs().dropRef(t, from);
    t.prepare('UPDATE steps SET result_blob = ? WHERE id = ?').run([to.sha256, stepId]);
  }

  /**
   * The messages of the session. Provider state stays only in the answers of this run since its last change of model
   * (rule 5). The last message that the newest request held, and that is still as it was, carries a mark: up to there
   * the provider has it.
   */
  async load(session: Session, runId: string): Promise<CanonicalMessage[]> {
    const history = openingMessages(session);
    const steps = await this.#steps(session);
    const last = steps.at(-1);
    let kept = steps.length;
    while (kept > 0) {
      const { runId: of, step } = steps[kept - 1] ?? { runId: '', step: null };
      if (
        step === null ||
        of !== runId ||
        (step.ref !== null && !sameModel(step.ref, last?.step.ref ?? null))
      )
        break;
      kept -= 1;
    }
    const begun = last?.runId === runId;
    const cold = last !== undefined && !begun && this.#clock.now() - last.at > COLD_MS;
    const alone = cold ? steps.length : steps.findLastIndex(({ step }) => step.alone === true);
    let mark = -1;
    let changed = false;
    steps.forEach(({ runId: of, step }, i) => {
      history.push(...withVolatile(step.input, i < alone ? '' : step.volatile).map(bare));
      if (of === last?.runId && !changed) mark = history.length - 1;
      if (step.output === null) return;
      history.push(i >= kept ? step.output : withoutState(step.output));
      if (of === last?.runId && i < kept && hasState(step.output)) changed = true;
    });
    return history.map((m, i) => (i === mark ? { ...m, cacheMark: true } : m));
  }

  /** The texts of every answer of a run that is a part of the conversation, oldest first. */
  async said(runId: string): Promise<string[][]> {
    const rows = this.#store().readTx((r) =>
      r
        .prepare(
          `SELECT result_blob FROM steps WHERE run_id = ? AND kind = 'model' AND result_blob IS NOT NULL ORDER BY n`,
        )
        .all([runId]),
    );
    const all: string[][] = [];
    for (const row of rows) {
      const step = await this.#read<StoredStep>(String(row['result_blob']));
      if (step === null || step === 'gone') continue;
      const { aside, output } = step;
      const texts = output?.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])) ?? [];
      if (aside === undefined && texts.some((x) => x.trim() !== '')) all.push(texts);
    }
    return all;
  }

  /** The newest step of the conversation, with the tool steps after it. A compaction may have ended its session since. */
  async tail(threadId: string): Promise<Tail | null> {
    const rows = this.#rows({ threadId, startedAt: 0 }, 'DESC');
    let tools: ToolStep[] = [];
    for (const row of rows) {
      if (row.kind === 'tool') {
        const stored = await this.#read<StoredCall>(row.blob);
        tools.unshift({ id: row.id, stored: stored === 'gone' ? null : stored });
        continue;
      }
      const step = await this.#read<StoredStep>(row.blob);
      if (step === 'gone') return { runId: row.runId, step: PURGED, tools };
      if (step !== null && step.aside === undefined) return { runId: row.runId, step, tools };
      // Those of a turn aside belong to it alone.
      if (step?.aside !== undefined) tools = [];
    }
    return null;
  }

  /** Null: the step has not come so far as to keep anything. */
  async #read<T>(blob: string | null): Promise<T | 'gone' | null> {
    if (blob === null) return null;
    try {
      return await readJson<T>(this.#blobs(), blob);
    } catch (e) {
      if (isGone(e)) return 'gone';
      throw e;
    }
  }

  async #steps(session: Session): Promise<{ runId: string; at: number; step: StoredStep }[]> {
    const steps: { runId: string; at: number; step: StoredStep }[] = [];
    for (const { kind, runId, at, blob } of this.#rows(session, 'ASC')) {
      if (kind !== 'model' || blob === null) continue;
      const step = await readJson<StoredStep>(this.#blobs(), blob);
      if (step.sessionId === session.id && step.aside === undefined) steps.push({ runId, at, step });
    }
    return steps;
  }

  #rows(
    s: Pick<Session, 'threadId' | 'startedAt'>,
    order: 'ASC' | 'DESC',
  ): { id: string; runId: string; kind: string; at: number; blob: string | null }[] {
    return this.#store().readTx((r) =>
      r
        .prepare(
          `SELECT s.id, s.run_id, s.kind, s.result_blob, ifnull(s.ended_at, s.started_at) AS at FROM steps s JOIN runs r ON r.id = s.run_id
           WHERE r.thread_id = ? AND s.created_at >= ? ORDER BY s.id ${order === 'ASC' ? '' : `DESC LIMIT ${TAIL_ROWS}`}`,
        )
        .all([s.threadId, s.startedAt])
        .map((x) => ({
          ...{ id: String(x['id']), runId: String(x['run_id']), kind: String(x['kind']) },
          ...{ at: Number(x['at']), blob: x['result_blob'] as string | null },
        })),
    );
  }
}
