import type { ErrorBody, ErrorCode } from '@xinu/proto';
import { defineFaultPoints, fault } from '../engine/fault.ts';
import { type Budget, LeaseLost, type RunContext } from '../engine/types.ts';
import { errorFields } from '../errors.ts';
import type { Logger } from '../log.ts';
import type {
  AllowedChain,
  ContentBlock,
  ModelClient,
  ModelRef,
  ModelRequest,
  Skipped,
} from '../models/types.ts';
import type { Clock, Redactor } from '../ports.ts';
import { systemTokens, toolTokens } from '../prompt/estimate.ts';
import type { Tx } from '../store/index.ts';
import type { LabelStore } from '../tools/types.ts';
import type { Contexts, DeclinedBy, EndReason, StoredStep, Verdict } from './context.ts';
import { type Entry, bare, callsOf, forModel, labelsOf, part, tokensOf } from './history.ts';
import { BudgetGate } from './budget-gate.ts';
import { mayDecline } from './refusal-signs.ts';
import { checked, contextPolicy } from './provider-check.ts';
import type { RuntimeEvent } from './types.ts';

FAULT: defineFaultPoints(
  'runtime',
  ['ask', 'answer'].flatMap((p) => [`before_${p}_commit`, `after_${p}_commit`]),
);

export interface AnswerParts {
  clock: Clock;
  log: () => Logger;
  redactor: () => Redactor;
  client: () => ModelClient;
  allowed: () => AllowedChain;
  labels: LabelStore;
  contexts: Contexts;
}

export interface Question {
  ctx: RunContext;
  chain: ModelRef[];
  /** What this step has left before, so that no limit is gone around. */
  left?: readonly ModelRef[];
  /**
   * Runs inside the transaction that keeps the step, before anything leaves: what the blob holds, and the whole of what
   * is sent. Entries alone are taken, so nothing goes to a model that does not say which labels it has.
   */
  keep(t: Tx): { step: StoredStep; entries: Entry[] };
  request: Pick<ModelRequest, 'tools' | 'system' | 'maxOutputTokens'>;
  /** How an answer may turn the order down. Then it is held, until the caller has said what it is. */
  holds?: (output: Entry | null, reason: EndReason) => DeclinedBy | null;
  signal: AbortSignal;
}

export type Answer =
  | {
      kind: 'answer';
      ref: ModelRef;
      /** Null when nothing came that a model could be shown again. */
      output: Entry | null;
      reason: EndReason;
      size?: NonNullable<StoredStep['size']>;
      /** The entries before it that did not answer. */
      passed: Skipped[];
      held?: Held;
    }
  | { kind: 'stopped'; output: Entry | null }
  | {
      kind: 'failed';
      error: ErrorBody;
      ref?: ModelRef;
      hadOutput: boolean;
      /** Every entry of the chain was tried or passed over. */
      nobody?: true;
      estimate: number;
    };

/**
 * An answer that may turn the order down. The step reads as unanswered until one of the two is called, so that after a
 * crash between them the step is made again, and nobody reads a refusal that was never judged.
 */
export interface Held {
  by: DeclinedBy;
  stepId: string;
  /** What of it was not shown yet. */
  shows: RuntimeEvent[];
  /** It counts as it is. `also` runs in the same transaction, here and below. */
  keep(also?: (t: Tx) => void): void;
  /** Its words are dropped. */
  drop(verdict: Verdict | null, also: (t: Tx) => void): void;
  /** The same after `keep`, in a transaction of the caller. False: the step is not as it was left. */
  takeBack(t: Tx, verdict: Verdict): boolean;
}

const gates = new WeakMap<Budget, BudgetGate>();
function gateOf(ctx: RunContext, stepId: string): BudgetGate {
  let gate = gates.get(ctx.budget);
  if (gate === undefined) gates.set(ctx.budget, (gate = new BudgetGate(ctx.budget)));
  gate.step = { runId: ctx.run.id, stepId };
  gate.refusal = null;
  return gate;
}

/** What the owner reads in the place of an answer that the provider ended as refused. */
export const REFUSED = 'The model declined to answer this.';

/** Puts an answer together from its pieces, in the order in which its blocks began. */
class Pieces {
  readonly blocks: ContentBlock[] = [];
  readonly #texts = new Map<number, { block: { type: 'text'; text: string }; done: boolean }>();

  text(index: number, text: string, done: boolean): void {
    let there = this.#texts.get(index);
    if (there === undefined) {
      there = { block: { type: 'text', text: '' }, done: false };
      this.#texts.set(index, there);
      this.blocks.push(there.block);
    }
    there.block.text += text;
    there.done ||= done;
  }
  /** An index that no text has. */
  next(): number {
    return Math.max(-1, ...this.#texts.keys()) + 1;
  }
  /** The texts that nobody closed, by index. */
  open(): number[] {
    return [...this.#texts].flatMap(([i, t]) => (t.done ? [] : [i]));
  }
  content(kinds: readonly ContentBlock['type'][]): ContentBlock[] | null {
    const content = this.blocks.filter(
      (b) => kinds.includes(b.type) && !(b.type === 'text' && b.text === ''),
    );
    const says = content.some((b) => b.type === 'tool_call' || (b.type === 'text' && b.text.trim() !== ''));
    return says ? content : null;
  }
}

type Told = Extract<RuntimeEvent, { type: 'text' }>;
/** More than this is seldom a refusal, and an answer that is long has to be read while it comes. */
const BRIEF = 600;
/**
 * What the owner sees of an answer that may still turn out as a refusal. Pieces pass at once, but for as long as the
 * answer is short and its words may be one; and no block is told of as finished before the whole of it counts.
 */
class Curtain {
  readonly #texts = new Map<number, string>();
  #held: Told[] = [];

  pass(e: Told): Told[] {
    this.#texts.set(e.index, (this.#texts.get(e.index) ?? '') + e.text);
    this.#held.push(e.done ? { ...e, held: true } : e);
    return this.isDown() ? [] : this.lift();
  }
  isDown(): boolean {
    const text = [...this.#texts.values()].join('\n');
    return text.length <= BRIEF && mayDecline(text);
  }
  /** What it kept back. */
  lift(): Told[] {
    return this.#held.splice(0);
  }
}

const body = (code: ErrorCode, message: string, retryable = false, limit?: string): ErrorBody => ({
  ...{ code, message, retryable },
  ...(limit === undefined ? {} : { details: { limit } }),
});

/**
 * One model step: it is kept, checked against the policy, asked, and kept again with its answer. No request leaves
 * before the step with its whole input is stored, and nobody gets an answer that is not.
 */
export async function* ask(p: AnswerParts, q: Question): AsyncGenerator<RuntimeEvent, Answer> {
  const { ctx, signal } = q;
  const { run } = ctx;
  const { id: stepId } = ctx.beginStep({ kind: 'model' });
  let kept: { step: StoredStep; entries: Entry[] } | null = null;
  let blob = '';
  FAULT: fault('before_ask_commit');
  ctx.commit((t) => {
    const { step, entries } = q.keep(t);
    // Whatever goes out has marked the thread and this step before it goes, and what the model says can come from all.
    p.labels.add(t, run.threadId, labelsOf(entries), stepId);
    const { labels } = p.labels.read(run.threadId);
    kept = { step: { ...step, input: step.input.map(bare) }, entries };
    const first = p.contexts.blob(kept.step, labels);
    p.contexts.swap(t, stepId, null, first);
    t.prepare('UPDATE steps SET labels = ?, session_id = ? WHERE id = ?').run([
      ...[JSON.stringify(labels), step.aside === undefined ? step.sessionId : null, stepId],
    ]);
    blob = first.sha256;
  });
  if (kept === null) throw new LeaseLost();
  FAULT: fault('after_ask_commit');
  const { step, entries } = kept as { step: StoredStep; entries: Entry[] };
  const estimate = toolTokens(q.request.tools) + systemTokens(q.request.system) + tokensOf(entries);

  const close = (status: 'done' | 'failed', more: Partial<StoredStep> = {}): void => {
    const next = p.contexts.blob({ ...step, ...more }, p.labels.read(run.threadId).labels);
    const before = blob;
    ctx.endStep(stepId, { status, resultBlob: before }, (t) => p.contexts.swap(t, stepId, before, next));
    blob = next.sha256;
  };
  const failed = (
    error: ErrorBody,
    o: { ref?: ModelRef; hadOutput?: boolean; nobody?: true } = {},
  ): Answer => {
    close('failed');
    return {
      ...{ kind: 'failed', error, hadOutput: o.hadOutput === true, estimate },
      ...(o.ref === undefined ? {} : { ref: o.ref }),
      ...(o.nobody === undefined ? {} : { nobody: o.nobody }),
    };
  };

  // Read after the commit, so that it covers what the input and the volatile text have just brought (rule 7).
  const policy = contextPolicy(p.labels.read(run.threadId).labels, run.space);
  const { chain, refusal } = checked(p.allowed(), q.chain, policy);
  if (refusal !== null) return failed(body('provider_not_allowed', refusal));

  const gate = gateOf(ctx, stepId);
  const pieces = new Pieces();
  const curtain = q.holds === undefined ? null : new Curtain();
  let size: StoredStep['size'];
  let end: Pick<Extract<Answer, { kind: 'answer' }>, 'ref' | 'reason' | 'passed'> | null = null;
  try {
    const messages = forModel(entries);
    const left = q.left ?? [];
    const request = {
      ...q.request,
      chain,
      left,
      policy,
      messages,
      cacheTtl: 'short',
      attempts: gate,
    } as const;
    for await (const e of p.client().stream(request, signal)) {
      if (e.type === 'text') {
        pieces.text(e.index, e.text, e.done);
        if (curtain === null) yield e;
        else yield* curtain.pass(e);
      } else if (e.type === 'tool_call') pieces.blocks.push(e);
      else if (e.type === 'opaque') pieces.blocks.push(e.block);
      else if (e.type === 'usage') {
        const { ref, usage, costMicro } = e;
        const reported = usage.input + usage.cachedRead + usage.cacheWrite;
        size = reported > 0 ? { estimate, reported } : undefined;
        yield { type: 'usage', ref, usage, costMicro };
      } else if (e.type === 'stop') end = { ref: e.ref, reason: e.reason, passed: e.skipped ?? [] };
      else {
        const { code, detail, retryable, hadOutput, ref, skipped } = e;
        const limit = code === 'out_of_budget' ? gate.refusal?.limit : undefined;
        const nobody = skipped === undefined ? {} : { nobody: true as const };
        const o = { hadOutput, ...(ref === undefined ? {} : { ref }), ...nobody };
        return failed(body(code, detail, retryable, limit), o);
      }
    }
  } catch (e) {
    if (!signal.aborted) {
      p.log().error('runtime.stream', e, { step: stepId });
      return failed(body('provider_error', `the request failed: ${errorFields(e).error}`), {
        hadOutput: pieces.blocks.length > 0,
      });
    }
  }
  /** An answer with a secret in it is kept without the secret, and then no state that came with it is sent again. */
  const said = (kinds: readonly ContentBlock['type'][]): Entry | null => {
    const content = pieces.content(kinds);
    if (content === null) return null;
    const { value, hits } = p.redactor().redactJson(content, 'store');
    const clean =
      hits.length === 0
        ? content
        : (value as unknown as ContentBlock[]).filter((b) => b.type !== 'provider_state');
    const { labels } = p.labels.read(run.threadId);
    const parts = clean.map((b) => part('bot', b, labels));
    return { role: 'assistant', parts, at: p.clock.now(), run: run.id };
  };
  if (end === null) {
    if (!signal.aborted) return failed(body('provider_error', 'the answer had no end'), { hadOutput: true });
    // What was said so far counts, but not the beginning of a refusal; and a call that was never made does not.
    const isRefusal = curtain?.isDown() === true;
    if (isRefusal) yield { type: 'restart' };
    else {
      if (curtain !== null) yield* curtain.lift();
      for (const index of pieces.open()) yield { type: 'text', index, text: '', done: true };
    }
    const output = isRefusal ? null : said(['text']);
    try {
      close('done', { output });
    } catch (e) {
      if (!(e instanceof LeaseLost)) throw e;
    }
    return { kind: 'stopped', output };
  }
  if (end.reason === 'refused') {
    const [index, told] = [pieces.next(), { type: 'text', text: REFUSED, done: true } as const];
    pieces.text(index, REFUSED, true);
    if (curtain === null) yield { ...told, index };
    else yield* curtain.pass({ ...told, index });
  }
  // A call in an answer that reached its limit may be cut short, so none of that answer is made.
  const kinds =
    end.reason === 'refused' || end.reason === 'length'
      ? (['text'] as const)
      : (['text', 'tool_call', 'provider_state'] as const);
  const output = said(kinds);
  FAULT: fault('before_answer_commit');
  const whole = { ref: end.ref, output, reason: end.reason, ...(size === undefined ? {} : { size }) };
  const by = q.holds?.(output, end.reason) ?? null;
  const shows = curtain?.lift() ?? [];
  if (by === null) yield* shows;
  close('done', by === null ? whole : {});
  FAULT: fault('after_answer_commit');
  const calls = callsOf(output).length;
  p.log().info('runtime.answer', {
    ...{ run: run.id, step: stepId, provider: end.ref.provider, model: end.ref.model },
    ...{ estimate, reported: size?.reported, calls, reason: end.reason },
  });
  /** Puts the step in its new form, wherever the transaction comes from. */
  const swap = (more: Partial<StoredStep>, within: (fn: (t: Tx) => void) => void): void => {
    const next = p.contexts.blob({ ...step, ...more }, p.labels.read(run.threadId).labels);
    within((t) => p.contexts.swap(t, stepId, blob, next));
    blob = next.sha256;
  };
  const committed =
    (also?: (t: Tx) => void) =>
    (fn: (t: Tx) => void): void =>
      ctx.commit((t) => {
        fn(t);
        also?.(t);
      });
  const dropped = (kind: DeclinedBy, verdict: Verdict | null) => ({ declined: { by: kind, verdict } });
  const held = (kind: DeclinedBy): Held => ({
    ...{ by: kind, stepId, shows },
    keep: (also) => swap(whole, committed(also)),
    drop: (verdict, also) => swap(dropped(kind, verdict), committed(also)),
    takeBack(t, verdict) {
      // A purge can have been there meanwhile.
      const now = t.prepare('SELECT result_blob FROM steps WHERE id = ?').get([stepId])?.['result_blob'];
      if (now !== blob) return false;
      swap(dropped(kind, verdict), (fn) => fn(t));
      return true;
    },
  });
  return {
    ...{ kind: 'answer', ref: end.ref, output, reason: end.reason, passed: end.passed },
    ...(size === undefined ? {} : { size }),
    ...(by === null ? {} : { held: held(by) }),
  };
}
