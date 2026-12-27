import { LeaseLost, LegEnded, type RunContext } from '../engine/types.ts';
import type { Logger } from '../log.ts';
import type { ModelInfo, ModelRef } from '../models/types.ts';
import { automationForbidsTools } from '../policy/settings.ts';
import type { Clock } from '../ports.ts';
import type { Prefix } from '../prompt/types.ts';
import { noteFiles } from '../store/file-records.ts';
import type { BlobStore, Store, Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import type { Executor } from '../tools/executor.ts';
import { NONE } from '../tools/labels.ts';
import type { Tools } from '../tools/registry.ts';
import type { LabelStore } from '../tools/types.ts';
import { type AnswerParts, ask } from './answer.ts';
import { type Whole, fit } from './fit.ts';
import {
  type Entry,
  bare,
  beginsRun,
  callsOf,
  has,
  labelsOf,
  noted,
  plainText,
  resultPart,
  tokensOf,
  userEntry,
  withoutRules,
  withoutState,
} from './history.ts';
import type { ContextLimits } from './limits.ts';
import { type KeptParts, type LogWriter, aside, deadline, logWriter, quietly } from './log-writer.ts';
import { type NoteOf, withoutPictures } from './pictures.ts';
import type { Opening, Session, Sessions } from './session.ts';
import type { WhoAnswered } from './types.ts';

const FLUSH_MS = 60_000;
const FLUSH_REQUESTS = 3;
const FLUSH_OUTPUT = 2_000;

const FLUSH_WORDS = `: this conversation is about to be shortened. Save now what must not be lost, with the tools you have for notes. The owner does not read this turn. When there is nothing to save, answer with one word.`;

/** Where what must stay begins: calls whose results are still to come or have just come, and words nobody has read. */
function mustStay(history: readonly Entry[]): number {
  const last = history.at(-1);
  if (last === undefined) return 0;
  if (last.role === 'assistant') return callsOf(last).length > 0 ? history.length - 1 : history.length;
  return has(last, 'result') ? Math.max(0, history.length - 2) : history.length - 1;
}

/**
 * The index from which the conversation stays as it was: as much of its end as `room` takes, cut where a run begins or
 * else between two steps, and never between a call and its result (rule 30).
 */
export function cutPoint(history: readonly Entry[], room: number): number {
  const must = mustStay(history);
  let step = must;
  let run: number | null = null;
  let size = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const e = history[i];
    if (e === undefined) break;
    size += tokensOf([e]);
    if (i > must) continue;
    if (size > room) break;
    const begins = beginsRun(e);
    if (begins || e.role === 'assistant') step = i;
    if (begins) run = i;
  }
  return run ?? step;
}

/** The conversation without the notes that it begins with. */
export const afterNotes = (history: readonly Entry[]): readonly Entry[] =>
  history[0] !== undefined && has(history[0], 'notes') ? history.slice(1) : history;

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
  history: Entry[];
  /** What the next step will add. It is not stored yet, and stays as it is. */
  next: Entry[];
  /** The input of this run is in `history`; otherwise it is still in `next`. */
  begun: boolean;
  /** Of the model that will go on, in units of the estimate. */
  limits: ContextLimits;
  /** Writes notes and log: the model and what is known of it; null when none may see this context. */
  background: { chain: ModelRef[]; info: ModelInfo } | null;
  /** Is told of each answer in the background. */
  answered: (a: WhoAnswered) => void;
}

/** Shortens a conversation that has grown too long. It never fails: what no model does, code does (rule 31). */
export class Compactor {
  readonly #p: CompactionParts;
  readonly #writer: LogWriter;

  constructor(p: CompactionParts) {
    this.#p = p;
    this.#writer = logWriter(p);
  }

  /** The new session with its conversation. Null when the run was stopped meanwhile; then the old one stays in force. */
  async compact(o: CompactionOrder): Promise<{ session: Session; history: Entry[] } | null> {
    const { ctx, limits } = o;
    const { run } = ctx;
    const { clock, log, sessions } = this.#p;
    const began = clock.now();
    await this.#flush(o);
    if (ctx.signal.aborted) return null;

    const history = afterNotes(o.history).map(withoutState);
    const cut = cutPoint(history, limits.recent);
    const old = history.slice(0, cut);
    // The entry with which the active run began stays, wherever the cut lies (rule 30).
    const input = o.begun ? old.find((e) => e.run === run.id && e.role === 'user') : undefined;
    const kept = [
      ...(input === undefined ? [] : [{ ...input, parts: input.parts.filter((p) => p.kind !== 'result') }]),
      ...history.slice(cut),
    ];
    const written = await this.#writer.write({ ...o, old, stays: input === undefined ? [] : [input] });
    if (ctx.signal.aborted) return null;

    const { prefix, labels: ofPrefix } = await sessions.build(run.bot, run.space, run);
    const fixed = Object.values(prefix.tokens).reduce((n, t) => n + t, 0);
    // The owner's rules for a job that goes on over many legs stand beside the notes, and stay there (R-376).
    const [first] = o.history;
    const rules =
      first !== undefined && has(first, 'notes') ? first.parts.filter((p) => p.kind === 'rules') : [];
    const notes = written.notes === null ? [] : [userEntry(...rules, written.notes)];
    const left = limits.request - fixed - tokensOf(notes) - tokensOf(o.next);
    const { entries, wholes } = fit(kept, Math.max(0, left));
    const opening: Opening = {
      ...{ v: 2, notes: written.lines, words: written.words },
      entries: [...notes, ...entries.map(bare)],
      ...(wholes.length === 0 ? {} : { holds: wholes.map((w) => w.sha256) }),
    };
    let session: Session | null = null;
    ctx.commit((t) => {
      // What the rows to keep bring is in every request from now on.
      const step = t.prepare('SELECT id FROM steps WHERE run_id = ? ORDER BY n DESC LIMIT 1').get([run.id]);
      const brought = unionLabels(labelsOf(opening.entries), ofPrefix);
      this.#p.labels.add(t, run.threadId, brought, String(step?.['id'] ?? ''));
      const { labels } = this.#p.labels.read(run.threadId);
      const { threadId } = run;
      const next = sessions.open(t, { threadId, reason: 'compaction', prefix, labels, opening });
      keepWhole(t, this.#p.blobs(), wholes, { holder: next.id, threadId, labels });
      session = next;
    });
    if (session === null) throw new LeaseLost();
    log().info('runtime.compacted', {
      ...{ run: run.id, byModel: written.byModel, ms: clock.now() - began },
      ...{ dropped: old.length, kept: entries.length },
      ...{ before: tokensOf(o.history), after: tokensOf(opening.entries) },
    });
    return { session, history: opening.entries };
  }

  /** The turn that saves notes first (rule 29). */
  async #flush(o: CompactionOrder): Promise<void> {
    const has = this.#p.tools.all().some((t) => Object.values(t.operations).some((op) => op.flush === true));
    if (has) await flushTurn(this.#p, { ...o, words: FLUSH_WORDS, output: FLUSH_OUTPUT });
  }
}

export type AsideOrder = Pick<
  CompactionOrder,
  'ctx' | 'session' | 'prefix' | 'history' | 'next' | 'background' | 'answered'
> & { words: string; output: number };
/**
 * A turn beside the conversation, over all of it, in which only operations marked `flush` can be called: its last words
 * when it came to an end by itself, else null. It never fails, and a run that was stopped meanwhile has none.
 */
export async function flushTurn(
  p: Pick<CompactionParts, 'clock' | 'executor' | 'store' | keyof AnswerParts>,
  o: AsideOrder,
): Promise<string | null> {
  const { executor, log } = p;
  if (o.background === null || p.store().readTx((r) => automationForbidsTools(r, o.ctx.run))) return null;
  const { chain, info } = o.background;
  const words = userEntry(noted('order', o.words, NONE));
  let entries = [...o.history.map(withoutState).map(withoutRules), ...o.next, words];
  const size =
    tokensOf(withoutPictures(entries)) + Object.values(o.prefix.tokens).reduce((n, t) => n + t, o.output);
  if (size > info.contextTokens) return null;
  const { signal, end } = deadline(p.clock, o.ctx, FLUSH_MS);
  const ctx = { ...o.ctx, signal };
  const only = executor.as({ progress: () => undefined, flush: true });
  try {
    for (let i = 0; i < FLUSH_REQUESTS; i++) {
      // None of these is the request that shows a new picture, also not one that a tool has just brought.
      const sent = withoutPictures(entries);
      const answer = await quietly(
        ask(p, {
          ...{ ctx, chain, signal },
          keep: () => ({ step: aside(o.session.id, 'flush'), entries: sent }),
          request: { ...o.prefix, maxOutputTokens: o.output },
        }),
      );
      if (answer.kind !== 'answer') {
        log().info('runtime.flush', { run: ctx.run.id, ended: answer.kind });
        return null;
      }
      o.answered(answer);
      if (answer.output === null) return null;
      const calls = callsOf(answer.output);
      if (calls.length === 0)
        return answer.reason === 'end' ? plainText(answer.output.parts.map((x) => x.block)) : null;
      const results = await Promise.all(calls.map((c) => only.call(c, ctx)));
      entries = [
        ...entries,
        answer.output,
        userEntry(...results.map((r, n) => resultPart(calls[n]?.id ?? '', r))),
      ];
    }
  } catch (e) {
    if (e instanceof LegEnded) throw e;
    if (!(e instanceof LeaseLost && o.ctx.signal.aborted))
      log().error('runtime.flush', e, { run: ctx.run.id });
  } finally {
    end();
  }
  return null;
}

/**
 * Keeps the whole of each text that was cut, under the name that the cut one gives. What the caller stores says so in
 * `holds`, or nobody ever lets go of it.
 */
export function keepWhole(
  t: Tx,
  blobs: BlobStore,
  wholes: readonly Whole[],
  by: { holder: string; threadId: string; labels: ReturnType<LabelStore['read']>['labels'] },
): void {
  const about = { origin: 'untrusted' as const, labels: by.labels };
  for (const { sha256, bytes } of wholes) {
    blobs.putIn(t, bytes, { mediaType: 'text/plain', ...about });
    blobs.addRef(t, sha256);
  }
  if (wholes.length > 0) noteFiles(t, { ...about, ...by, files: wholes.map((w) => w.sha256) });
}
