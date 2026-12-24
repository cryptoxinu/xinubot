import type { Labels } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { CanonicalMessage, ContentBlock, ModelRef } from '../models/types.ts';
import { NOTES, withVolatile } from '../prompt/volatile.ts';
import type { Clock } from '../ports.ts';
import type { BlobStore, Store, Tx } from '../store/index.ts';
import { type JsonBlob, type StoredCall, jsonBlob, readJson } from '../tools/stored.ts';
import { type NoteOf, asText, hasPicture } from './pictures.ts';
import type { Mark, Session } from './session.ts';

/** What the blob of a model step holds. It is written before the request, and again with the answer. */
export interface StoredStep {
  v: 1;
  sessionId: string;
  /** The model that answered; before that, null. */
  ref: ModelRef | null;
  /** What this step added to the conversation. */
  input: CanonicalMessage[];
  volatile: string;
  /** What stands from this step on in the place of pictures that were seen before it, by blob. */
  notes?: Record<string, string>;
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

/** A model step of a session. `at`: its end, else its start. */
interface SessionStep {
  id: string;
  runId: string;
  at: number;
  step: StoredStep;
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

/**
 * A picture goes out until a model has answered, which is once when nothing fails (R-183). From then on its text stands
 * there. The answers after it lose their provider state, as what came before them reads otherwise now.
 */
export function seenOnce(messages: readonly CanonicalMessage[], noteOf: NoteOf): CanonicalMessage[] {
  const answered = messages.findLastIndex((m) => m.role === 'assistant');
  const first = messages.findIndex((m, i) => i < answered && hasPicture(m));
  if (first < 0) return [...messages];
  return messages.map((m, i) => (i < first ? m : withoutState(i < answered ? asText(m, noteOf) : m)));
}
/** Marks the last of the messages up to `last` that the next request will still hold as it is. */
export function marked(messages: readonly CanonicalMessage[], last: number): CanonicalMessage[] {
  const picture = messages.findIndex(hasPicture);
  const at = picture < 0 ? last : Math.min(last, picture - 1);
  return messages.map((m, i) => (i === at ? { ...m, cacheMark: true } : m));
}

/** A text of ours among the messages, marked as notes. */
export const noted = (text: string): CanonicalMessage => ({
  ...{ role: 'user', content: [{ type: 'text', text: `${NOTES}${text}` }] },
});

/** The message with the notes of a session, which is its first; null when it has none. */
export function notesMessage(s: Pick<Session, 'opening'>): CanonicalMessage | null {
  const o = s.opening;
  if (o === null) return null;
  if ('log' in o) return o.log === '' ? null : noted(o.log);
  const digest = `, not the owner's words. What was said here before, in short:\n${o.digest}`;
  return o.digest === '' ? null : noted(digest);
}
/** What a session starts with, after its prefix. */
export function openingMessages(s: Pick<Session, 'opening'>): CanonicalMessage[] {
  const o = s.opening;
  if (o === null) return [];
  const notes = notesMessage(s);
  return [...(notes === null ? [] : [notes]), ...('log' in o ? o.messages : o.exchanges)];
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
    let history = openingMessages(session);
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
      history = seenOnce(history, (blob) => step.notes?.[blob]);
      history.push(...withVolatile(step.input, i < alone ? '' : step.volatile).map(bare));
      if (of === last?.runId && !changed) mark = history.length - 1;
      if (step.output === null) return;
      history.push(i >= kept ? step.output : withoutState(step.output));
      if (of === last?.runId && i < kept && hasState(step.output)) changed = true;
    });
    return marked(history, mark);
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

  /** The step with which the last `count` messages of a session begin. Null: they reach before its first step. */
  async markOf(session: Session, count: number): Promise<Mark | null> {
    let left = count;
    for (const { id, runId, step } of (await this.#steps(session)).reverse()) {
      left -= withVolatile(step.input, step.volatile).length + (step.output === null ? 0 : 1);
      if (left <= 0) return { run: runId, step: id };
    }
    return null;
  }

  async #steps(session: Session): Promise<SessionStep[]> {
    const steps: SessionStep[] = [];
    for (const { kind, blob, ...row } of this.#rows(session, 'ASC')) {
      if (kind !== 'model' || blob === null) continue;
      const step = await readJson<StoredStep>(this.#blobs(), blob);
      if (step.sessionId === session.id && step.aside === undefined) steps.push({ ...row, step });
    }
    return steps;
  }

  #rows(
    s: Pick<Session, 'threadId' | 'startedAt'>,
    order: 'ASC' | 'DESC',
  ): (Omit<SessionStep, 'step'> & { kind: string; blob: string | null })[] {
    return this.#store().readTx((r) =>
      r
        .prepare(
          `SELECT s.id, s.run_id, s.kind, s.result_blob, ifnull(s.ended_at, s.started_at) AS at
           FROM steps s JOIN runs r ON r.id = s.run_id
           WHERE r.thread_id = ? AND s.created_at >= ? ORDER BY s.id ${order === 'ASC' ? '' : `DESC LIMIT ${TAIL_ROWS}`}`,
        )
        .all([s.threadId, s.startedAt])
        .map((x) => ({
          ...{ id: String(x['id']), runId: String(x['run_id']), kind: String(x['kind']) },
          at: Number(x['at']),
          blob: x['result_blob'] as string | null,
        })),
    );
  }
}
