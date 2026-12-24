import { LeaseLost, type RunContext } from '../engine/types.ts';
import type { Logger } from '../log.ts';
import type { CanonicalMessage, ContentBlock, ModelInfo, ModelRef } from '../models/types.ts';
import type { Clock } from '../ports.ts';
import { messageTokens, textTokens } from '../prompt/estimate.ts';
import type { Prefix } from '../prompt/types.ts';
import { NOTES, hasVolatile } from '../prompt/volatile.ts';
import type { BlobStore, Store, Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import type { Executor } from '../tools/executor.ts';
import type { Tools } from '../tools/registry.ts';
import type { LabelStore } from '../tools/types.ts';
import { type AnswerParts, ask } from './answer.ts';
import { callsOf, notesMessage, openingMessages, withoutState } from './context.ts';
import { type Cuttable, type Whole, fit } from './fit.ts';
import type { ContextLimits } from './limits.ts';
import {
  type KeptParts,
  type LogWriter,
  aside,
  coveredTo,
  deadline,
  logWriter,
  quietly,
} from './log-writer.ts';
import { type NoteOf, withoutPictures } from './pictures.ts';
import type { Mark, Opening, Session, Sessions } from './session.ts';

const FLUSH_MS = 60_000;
const FLUSH_REQUESTS = 3;
const FLUSH_OUTPUT = 2_000;

const FLUSH_WORDS = `${NOTES}: this conversation is about to be shortened. Save now what must not be lost, with the tools you have for notes. The owner does not read this turn. When there is nothing to save, answer with one word.`;

const isResult = (b: ContentBlock): boolean => b.type === 'tool_result';
const onlyNotes = (m: CanonicalMessage): boolean =>
  m.content.every((b) => b.type === 'text' && b.text.startsWith(`${NOTES}: `));
/** A message with which a run began. */
export const beginsRun = (m: CanonicalMessage): boolean =>
  m.role === 'user' && !m.content.some(isResult) && !onlyNotes(m);

/** Where what must stay begins: calls whose results are still to come or have just come, and words nobody has read. */
function mustStay(history: readonly CanonicalMessage[]): number {
  const last = history.at(-1);
  if (last === undefined) return 0;
  if (last.role === 'assistant') return callsOf(last).length > 0 ? history.length - 1 : history.length;
  return last.content.some(isResult) ? Math.max(0, history.length - 2) : history.length - 1;
}

/**
 * The index from which the conversation stays as it was: as much of its end as `room` takes, cut where a run begins or
 * else between two steps, and never between a call and its result (rule 30).
 */
export function cutPoint(history: readonly CanonicalMessage[], room: number): number {
  const must = mustStay(history);
  let step = must;
  let run: number | null = null;
  let size = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (m === undefined) break;
    size += messageTokens([m]);
    if (i > must) continue;
    if (size > room) break;
    const begins = beginsRun(m);
    if (begins || m.role === 'assistant') step = i;
    if (begins) run = i;
  }
  return run ?? step;
}

/** The message with which the active run began, when it lies before the cut (rule 30). */
function inputBefore(history: readonly CanonicalMessage[], cut: number): CanonicalMessage | undefined {
  const first = history.findLastIndex(hasVolatile);
  const at = first >= 0 ? first : history.findLastIndex(beginsRun);
  return at < cut ? history[at] : undefined;
}

/** The conversation without the notes that it begins with. */
export const afterNotes = (s: Session, history: readonly CanonicalMessage[]): readonly CanonicalMessage[] =>
  notesMessage(s) === null ? history : history.slice(1);

export interface CompactionParts extends AnswerParts, KeptParts {
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  blobs: () => BlobStore;
  labels: LabelStore;
  tools: Tools;
  executor: Executor;
  sessions: Sessions;
  noteOf: NoteOf;
}

export interface CompactionOrder {
  ctx: RunContext;
  session: Session;
  prefix: Prefix;
  history: CanonicalMessage[];
  /** What the next step will add. It is not stored yet, and stays as it is. */
  next: CanonicalMessage[];
  /** The input of this run is in `history`; otherwise it is still in `next`. */
  begun: boolean;
  /** Of the model that will go on, in units of the estimate. */
  limits: ContextLimits;
  /** Writes notes and log: the model and what is known of it; null when none may see this context. */
  background: { chain: ModelRef[]; info: ModelInfo } | null;
  /** What of the messages may be cut when they are too large even so. */
  cuttable: Cuttable;
}

/** Shortens a conversation that has grown too long. It never fails: what no model does, code does (rule 31). */
export class Compactor {
  readonly #p: CompactionParts;
  readonly #writer: LogWriter;

  constructor(p: CompactionParts) {
    this.#p = p;
    this.#writer = logWriter(p);
  }

  /** The new session and its messages. Null when the run was stopped meanwhile; then the old one stays in force. */
  async compact(o: CompactionOrder): Promise<{ session: Session; history: CanonicalMessage[] } | null> {
    const { ctx, limits } = o;
    const { run } = ctx;
    const { clock, log, store, sessions, contexts } = this.#p;
    const began = clock.now();
    await this.#flush(o);
    if (ctx.signal.aborted) return null;

    const history = afterNotes(o.session, o.history).map(withoutState);
    const cut = cutPoint(history, limits.recent);
    const old = history.slice(0, cut);
    const input = o.begun ? inputBefore(history, cut) : undefined;
    const kept = [
      ...(input === undefined ? [] : [{ ...input, content: input.content.filter((b) => !isResult(b)) }]),
      ...history.slice(cut),
    ].map(({ role, content }): CanonicalMessage => ({ role, content }));
    const stays = history.length - cut;
    const until: Mark =
      stays === 0
        ? { run: run.id, step: newestStep(store(), run.id) }
        : ((await contexts.markOf(o.session, stays)) ?? coveredTo(o.session));

    const written = await this.#writer.write({ ...o, old, kept: [...kept, ...o.next], until });
    if (ctx.signal.aborted) return null;

    const prefix = await sessions.build(run.bot, run.space);
    const fixed = Object.values(prefix.tokens).reduce((n, t) => n + t, 0);
    const left = limits.request - fixed - textTokens(written.text) - messageTokens(o.next);
    const { messages, wholes } = fit(kept, Math.max(0, left), o.cuttable);
    const throughStepId = newestStep(store(), run.id);
    const opening: Opening = {
      ...{ v: 1, notes: written.notes, until },
      ...{ log: written.text, throughStepId, messages },
    };
    let session: Session | null = null;
    ctx.commit((t) => {
      // What the rows to keep bring is in every request from now on.
      this.#p.labels.add(t, run.threadId, written.labels, throughStepId);
      const labels = unionLabels(this.#p.labels.read(run.threadId).labels, written.labels);
      keepWhole(t, this.#p.blobs(), wholes, labels);
      session = sessions.open(t, {
        ...{ threadId: run.threadId, reason: 'compaction', prefix, labels, opening },
      });
    });
    if (session === null) throw new LeaseLost();
    const made = openingMessages({ opening });
    log().info('runtime.compacted', {
      ...{
        run: run.id,
        byModel: written.byModel,
        ms: clock.now() - began,
        dropped: old.length,
        kept: messages.length,
      },
      ...{ before: messageTokens(o.history), after: messageTokens(made) },
    });
    return { session, history: made };
  }

  /** The turn that saves notes first (rule 29). */
  async #flush(o: CompactionOrder): Promise<void> {
    const { tools, executor, log } = this.#p;
    const has = tools.all().some((t) => Object.values(t.operations).some((op) => op.flush === true));
    if (!has || o.background === null) return;
    const { chain, info } = o.background;
    const words: CanonicalMessage = { role: 'user', content: [{ type: 'text', text: FLUSH_WORDS }] };
    // It is not the request that shows a new picture.
    let messages = withoutPictures([...o.history.map(withoutState), ...o.next, words]);
    const size =
      messageTokens(messages) + Object.values(o.prefix.tokens).reduce((n, t) => n + t, FLUSH_OUTPUT);
    if (size > info.contextTokens) return;
    const { signal, end } = deadline(this.#p.clock, o.ctx, FLUSH_MS);
    const ctx = { ...o.ctx, signal };
    const only = executor.as({ progress: () => undefined, flush: true });
    try {
      for (let i = 0; i < FLUSH_REQUESTS; i++) {
        const sent = messages;
        const answer = await quietly(
          ask(this.#p, {
            ...{ ctx, chain, signal },
            keep: () => ({ step: aside(o.session.id, 'flush'), messages: sent }),
            request: { ...o.prefix, maxOutputTokens: FLUSH_OUTPUT },
          }),
        );
        if (answer.kind !== 'answer') {
          log().info('runtime.flush', { run: ctx.run.id, ended: answer.kind });
          return;
        }
        const calls = callsOf(answer.output);
        if (answer.output === null || calls.length === 0) return;
        const results = await Promise.all(calls.map((c) => only.call(c, ctx)));
        messages = [
          ...messages,
          answer.output,
          {
            role: 'user',
            content: results.map(({ content, isError = false }, n) => ({
              ...{ type: 'tool_result', callId: calls[n]?.id ?? '', content, isError },
            })),
          },
        ];
      }
    } catch (e) {
      if (e instanceof LeaseLost && o.ctx.signal.aborted) return;
      log().error('runtime.flush', e, { run: ctx.run.id });
    } finally {
      end();
    }
  }
}

/** Keeps the whole of each text that was cut, under the name that the cut one gives. */
export function keepWhole(
  t: Tx,
  blobs: BlobStore,
  wholes: readonly Whole[],
  labels: ReturnType<LabelStore['read']>['labels'],
): void {
  for (const { sha256, bytes } of wholes) {
    blobs.putIn(t, bytes, { mediaType: 'text/plain', origin: 'untrusted', labels });
    blobs.addRef(t, sha256);
  }
}

const newestStep = (store: Store, runId: string): string =>
  String(
    store.readTx((r) =>
      r.prepare('SELECT id FROM steps WHERE run_id = ? ORDER BY n DESC LIMIT 1').get([runId]),
    )?.['id'] ?? '',
  );
