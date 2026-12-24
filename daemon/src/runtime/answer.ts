import type { ErrorBody, ErrorCode } from '@xinu/proto';
import { defineFaultPoints, fault } from '../engine/fault.ts';
import { type Budget, LeaseLost, type Refusal, type RunContext } from '../engine/types.ts';
import { XinuError, errorFields } from '../errors.ts';
import type { Logger } from '../log.ts';
import type {
  AllowedChain,
  AttemptGate,
  Bill,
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
import type { Contexts, EndReason, StoredStep } from './context.ts';
import { type Entry, bare, callsOf, forModel, labelsOf, part, tokensOf } from './history.ts';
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
 * Connects the requests of one run to its budget (L04 asks for one object for each run). The last refusal is kept, as an
 * error of the client has no room for it.
 */
class BudgetGate implements AttemptGate {
  readonly #budget: Budget;
  readonly #tickets = new Map<string, { ref: ModelRef; requestBytes: number }>();
  /** The step that asks now, and why its last request was refused. */
  step = { runId: '', stepId: '' };
  refusal: Refusal | null = null;

  constructor(budget: Budget) {
    this.#budget = budget;
  }

  ratio(ref: ModelRef): number | null {
    return this.#budget.ratio(ref.provider, ref.model);
  }
  before({ ref, attempt, requestBytes, worstCaseMicro, priceVersion }: Attempt): Promise<string> {
    const r = this.#budget.reserve({
      ...{ ...this.step, ...ref, attempt, amountMicro: worstCaseMicro, priceVersion, requestBytes },
    });
    if (!r.ok) {
      this.refusal = r;
      return Promise.reject(new XinuError('out_of_budget', `the limit "${r.limit}" is reached`));
    }
    this.#tickets.set(r.id, { ref, requestBytes });
    return Promise.resolve(r.id);
  }
  // Async, so that what the budget throws reaches the client as a settlement that failed.
  async after(ticket: string, r: Bill | null): Promise<void> {
    const t = this.#tickets.get(ticket);
    this.#tickets.delete(ticket);
    if (r === null || t === undefined) {
      this.#budget.settle(ticket, null);
      return Promise.resolve();
    }
    const { input, cachedRead, cacheWrite, output, units } = r.usage;
    this.#budget.settle(ticket, {
      ...{ provider: t.ref.provider, model: t.ref.model, requestBytes: t.requestBytes },
      ...{ input, cachedRead, cacheWrite, output, units: { ...units } },
      ...{ costMicro: r.costMicro, estimated: r.estimated },
      ...(r.assumedFreeMicro === undefined ? {} : { assumedFreeMicro: r.assumedFreeMicro }),
    });
    return Promise.resolve();
  }
}
type Attempt = Parameters<AttemptGate['before']>[0];

const gates = new WeakMap<Budget, BudgetGate>();
function gateOf(ctx: RunContext, stepId: string): BudgetGate {
  let gate = gates.get(ctx.budget);
  if (gate === undefined) gates.set(ctx.budget, (gate = new BudgetGate(ctx.budget)));
  gate.step = { runId: ctx.run.id, stepId };
  gate.refusal = null;
  return gate;
}

const REFUSED = 'The model declined to answer this.';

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
        yield e;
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
    // What was said so far counts; a call that was never made does not.
    for (const index of pieces.open()) yield { type: 'text', index, text: '', done: true };
    const output = said(['text']);
    try {
      close('done', { output });
    } catch (e) {
      if (!(e instanceof LeaseLost)) throw e;
    }
    return { kind: 'stopped', output };
  }
  if (end.reason === 'refused') {
    const index = pieces.next();
    pieces.text(index, REFUSED, true);
    yield { type: 'text', index, text: REFUSED, done: true };
  }
  // A call in an answer that reached its limit may be cut short, so none of that answer is made.
  const kinds =
    end.reason === 'refused' || end.reason === 'length'
      ? (['text'] as const)
      : (['text', 'tool_call', 'provider_state'] as const);
  const output = said(kinds);
  FAULT: fault('before_answer_commit');
  close('done', { ref: end.ref, output, reason: end.reason, ...(size === undefined ? {} : { size }) });
  FAULT: fault('after_answer_commit');
  const calls = callsOf(output).length;
  p.log().info('runtime.answer', {
    ...{ run: run.id, step: stepId, provider: end.ref.provider, model: end.ref.model },
    ...{ estimate, reported: size?.reported, calls, reason: end.reason },
  });
  return {
    ...{ kind: 'answer', ref: end.ref, output, reason: end.reason, passed: end.passed },
    ...(size === undefined ? {} : { size }),
  };
}
