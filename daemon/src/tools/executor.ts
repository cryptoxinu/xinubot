import type { Effect, Json } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { withDeadline } from '../clock.ts';
import { actionsWhere, epochOf, readAction } from '../engine/rows.ts';
import {
  type Action,
  EffectNotApplied,
  LeaseLost,
  type NewAction,
  type RunContext,
} from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock, Redactor } from '../ports.ts';
import type { Decision, ProposedAction, StoredFacts } from '../policy/types.ts';
import type { BlobStore, Store } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { botCards } from './bot-cards.ts';
import { TOOL_CALL } from './call.ts';
import { NONE } from './labels.ts';
import { Lane } from './lane.ts';
import {
  type Outcome,
  called,
  failure,
  fieldsOf,
  outcomeOf,
  refused,
  said,
  stopped,
  targetOf,
  waiting,
} from './outcome.ts';
import type { Judge } from './policy-port.ts';
import { type At, StepRecords } from './record.ts';
import { type Tools, TOOL_MS } from './registry.ts';
import { argsFault, argsText } from './schema.ts';
import { TOOL_SEARCH } from './search.ts';
import { type StoredCall, readBlob, readJson } from './stored.ts';
import type {
  Called,
  LabelStore,
  Operation,
  Resumed,
  Tool,
  ToolCall,
  ToolContext,
  ToolExecutor,
  ToolWait,
} from './types.ts';

const HOUR_MS = 60 * 60_000;
const CREDENTIAL_MS = 5 * 60_000;
const MAX_LINE = 200;
const SAFE_NAME = /^[\w.:-]{1,64}$/;

export interface ExecutorParts {
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  blobs: () => BlobStore;
  redactor: () => Redactor;
  policy: () => Judge;
  tools: Tools;
  labels: LabelStore;
  /** Starts a module, and tells why one is off. */
  need: (module: string) => Promise<'ready' | 'off'>;
  whyOff: (module: string) => string | undefined;
  /** What the run was asked to do. */
  intent: (runId: string) => string;
}
/** How one turn uses the executor. */
export interface ExecutorView {
  progress(line: string): void;
  /** The turn before a compaction: only operations marked `flush`. */
  flush?: true;
}

/** A call that has passed the checks before the policy. */
interface Ready {
  tool: Tool;
  op: Operation;
  effect: Effect;
}

export class Executor implements ToolExecutor {
  readonly #p: ExecutorParts;
  readonly #view: ExecutorView;
  readonly #steps: StepRecords;
  readonly #lanes = new WeakMap<RunContext, Lane>();

  constructor(p: ExecutorParts, view: ExecutorView = { progress: () => undefined }) {
    this.#p = p;
    this.#steps = new StepRecords(p);
    this.#view = view;
  }

  /** The same executor for one turn. */
  as(view: ExecutorView): Executor {
    return new Executor(this.#p, view);
  }

  describe({ name, args }: Pick<ToolCall, 'name' | 'args'>): string {
    const target = targetOf(name, args);
    const tool = this.#p.tools.all().find((t) => t.name === target.name);
    if (tool === undefined) return 'Using a tool';
    try {
      const line = tool.summary?.(target.operation, target.args);
      if (line !== undefined && line !== '') return line.slice(0, MAX_LINE);
    } catch {
      // The arguments are not checked yet, so its function may stumble over them.
    }
    return `Using ${tool.name}`;
  }

  async call(c: ToolCall, ctx: RunContext): Promise<Called> {
    let lane = this.#lanes.get(ctx);
    if (lane === undefined) this.#lanes.set(ctx, (lane = new Lane()));
    const next = await lane.enter();
    try {
      const idle = lane.waiting
        ? said('not started: an earlier call waits for the owner')
        : ctx.signal.aborted
          ? stopped()
          : null;
      const at = this.#begin(c, ctx, idle === null);
      if (idle !== null) return this.#steps.close(at, null, idle);
      const ready = await this.#prepare(at, c);
      if (!('tool' in ready)) return this.#steps.close(at, null, ready);
      // What is no read is judged by the labels of everything before it.
      if (ready.effect !== 'read') await lane.quiet();
      const judged = await this.#judge(at, ready);
      if (!('decision' in judged)) return this.#steps.close(at, ready.op, judged);

      if (judged.decision.answer === 'allow' && ready.effect === 'read') {
        await lane.room();
        const reading = lane.read(
          this.#attempt(at, ready).then((out) => this.#steps.close(at, ready.op, out)),
        );
        next();
        return await reading;
      }
      await lane.quiet();
      const out = await this.#act(at, ready, judged);
      if (out.wait === undefined) return this.#steps.close(at, ready.op, out);
      lane.waiting = true;
      return this.#steps.park(at, out, out.wait);
    } finally {
      next();
    }
  }

  // -- A call, step by step

  #begin(c: ToolCall, ctx: RunContext, starts: boolean): At {
    const { name, operation, args } = targetOf(c.name, c.args);
    // A copy, so that what is judged is what runs.
    const kept = structuredClone(args);
    const step = ctx.beginStep({
      kind: 'tool',
      // A model can write anything in place of a name.
      tool: SAFE_NAME.test(name) ? name : 'unknown',
      operation: SAFE_NAME.test(operation) ? operation : 'unknown',
      // The engine counts equal calls in a row by it, and one that never starts is none of them.
      ...(starts ? { argsDigest: sha256Hex(argsText(kept)) } : {}),
    });
    return {
      ...{ ctx, callId: c.id, stepId: step.id, name, operation, args: kept },
      ...{ blob: null, old: false },
    };
  }

  /** Finds the tool and checks the call, before the policy hears of it (rule 16). */
  async #prepare(at: At, c: ToolCall): Promise<Ready | Outcome> {
    const { name, operation, args } = at;
    if (c.name === TOOL_CALL) {
      const envelope = this.#p.tools.all().find((t) => t.name === TOOL_CALL)?.operations['call'];
      const { op, rest } = fieldsOf(c.args);
      if (envelope === undefined || op !== 'call')
        return refused('invalid_argument', 'the operation is `call`');
      const fault = argsFault(envelope.schema, rest);
      if (fault !== null) return refused('invalid_argument', fault);
      if (name === TOOL_CALL || name === TOOL_SEARCH)
        return refused('invalid_argument', `${name} is called directly`);
    }
    const found = await this.#find(at);
    if (!('tool' in found)) return found;
    const { tool, op } = found;
    if (this.#view.flush === true && op.flush !== true)
      return refused('policy_blocked', 'only notes can be saved now');
    const fault = argsFault(op.schema, args);
    if (fault !== null) return refused('invalid_argument', `${tool.name}.${operation}: ${fault}`);
    return { tool, op, effect: this.#effectOf(at, op) };
  }

  async #find(at: At): Promise<{ tool: Tool; op: Operation } | Outcome> {
    const { tools, need, whyOff, log } = this.#p;
    const unknown = refused('not_found', 'there is no such tool; look for one with tool_search');
    const module = tools.moduleOf(at.name);
    if (module === null) return unknown;
    try {
      if ((await need(module)) === 'off')
        return refused('tool_failed', whyOff(module) ?? `${module} is switched off.`);
      const tool = await tools.find(at.name, this.#context(at));
      if (tool === null) return unknown;
      const op = Object.hasOwn(tool.operations, at.operation) ? tool.operations[at.operation] : undefined;
      if (op === undefined || op.engineOnly === true)
        return refused('invalid_argument', `${tool.name} has no such operation`);
      return { tool, op };
    } catch (e) {
      if (e instanceof LeaseLost) throw e;
      log().error('tools.find', e, { step: at.stepId });
      return failure(e);
    }
  }

  #effectOf(at: At, op: Operation): Effect {
    if (typeof op.effect === 'string') return op.effect;
    try {
      return op.effect(structuredClone(at.args), this.#context(at));
    } catch (e) {
      this.#p.log().error('tools.effect', e, { step: at.stepId });
      return 'external_effect';
    }
  }

  /** The facts and the answer of the policy. Whatever goes wrong on the way is a refusal. */
  async #judge(
    at: At,
    { tool, effect }: Ready,
  ): Promise<{ p: ProposedAction; binding: number; epoch: number; decision: Decision } | Outcome> {
    const { store, labels, policy, log } = this.#p;
    const { run } = at.ctx;
    // As they were before the facts were read, so that a sign-in meanwhile refuses the action (R-128).
    const before = store().readTx((r) => ({
      epoch: epochOf(r),
      bindings: new Map(
        r
          .prepare('SELECT id, binding FROM accounts')
          .all()
          .map((a) => [String(a['id']), Number(a['binding'])]),
      ),
    }));
    let p: ProposedAction;
    try {
      if (tool.facts === undefined && effect === 'external_effect')
        return refused(
          'policy_blocked',
          'this tool cannot say what it would do outside (rule tool.no_facts)',
        );
      const facts = (await tool.facts?.(at.operation, structuredClone(at.args), this.#context(at))) ?? {
        ...{ subject: null, risks: [], target: {}, account: null, machine: 'host' },
        payload: new TextEncoder().encode(argsText(at.args)),
      };
      p = {
        ...facts,
        ...{ runId: run.id, stepId: at.stepId, tool: tool.name, operation: at.operation, effect },
        labels: unionLabels(labels.read(run.threadId).labels, { ...NONE, spaces: [run.space] }),
      };
      const intentId = p.intentId ?? this.#intent(run.id);
      if (intentId !== undefined) p = { ...p, intentId };
    } catch (e) {
      if (e instanceof LeaseLost) throw e;
      log().error('tools.facts', e, { step: at.stepId });
      return failure(e);
    }
    let decision: Decision;
    try {
      decision = await policy().evaluate(p);
      if (decision.answer !== 'allow' && decision.answer !== 'ask') {
        const rule = decision.rules.at(-1)?.ruleId ?? 'unknown';
        return refused(policy().refusalCode(decision), `this is not allowed (rule ${rule})`);
      }
    } catch (e) {
      log().error('tools.policy', e, { step: at.stepId });
      return refused('policy_blocked', 'this could not be judged, so it is not allowed (rule hard.error)');
    }
    const binding = p.account === null ? 0 : (before.bindings.get(p.account) ?? 0);
    return { p, binding, epoch: before.epoch, decision };
  }

  /** A run without a message of the owner or an occurrence has none; the engine refuses a send without one. */
  #intent(runId: string): string | undefined {
    try {
      return this.#p.intent(runId);
    } catch {
      return undefined;
    }
  }

  /** Whatever is no allowed read. */
  async #act(
    at: At,
    ready: Ready,
    j: { p: ProposedAction; binding: number; epoch: number; decision: Decision },
  ): Promise<Outcome> {
    const { ctx } = at;
    const { decision, p } = j;
    if (decision.answer === 'allow' && ready.effect !== 'external_effect') return this.#attempt(at, ready);
    if (decision.answer === 'ask' && this.#view.flush === true)
      return refused('policy_blocked', 'nothing can be asked now');
    this.#steps.pend(at);
    let action: Action;
    try {
      action = await ctx.effects.propose(this.#newAction(j));
    } catch (e) {
      if (e instanceof LeaseLost) throw e;
      return failure(e);
    }
    if (decision.answer === 'ask') return this.#ask(at, { ...p, actionId: action.id }, action);
    const by = decision.grantId === undefined ? 'policy' : (`grant:${decision.grantId}` as const);
    ctx.commit((t) => ctx.states.approve(t, action.id, by, { run: ctx.run.generation }));
    return this.#dispatch(at, ready, action.id);
  }

  #newAction(j: { p: ProposedAction; binding: number; epoch: number; decision: Decision }): NewAction {
    const { runId, stepId, tool, operation, target, machine, payload, labels, intentId } = j.p;
    const short = j.p.risks.includes('credential_tier1');
    return {
      ...{ runId, stepId, tool, operation, target, machine, payload, facts: storedFacts(j.p) },
      ...{ labels: labels ?? NONE, decision: j.decision, binding: j.binding, epoch: j.epoch },
      expiresAt: this.#p.clock.now() + (short ? CREDENTIAL_MS : HOUR_MS),
      ...(intentId === undefined ? {} : { intentId }),
    };
  }

  async #ask(at: At, p: ProposedAction, action: Action): Promise<Outcome> {
    try {
      await this.#p.policy().requestApproval(p);
    } catch (e) {
      this.#p.log().error('tools.ask', e, { action: action.id });
      // Nobody can answer what is not shown.
      at.ctx.commit((t) => {
        if (readAction(t, action.id).state === 'proposed')
          at.ctx.states.supersede(t, action.id, 'ask_failed');
      });
      return failure(e);
    }
    return waiting(action.expiresAt);
  }

  /** An approved action. The tool runs inside the dispatch and never beside it. */
  async #dispatch(at: At, ready: Ready, actionId: string): Promise<Outcome> {
    const { clock, store } = this.#p;
    let out: Outcome | null = null;
    try {
      const a = await at.ctx.effects.dispatch(actionId, async (key, signal, { target }, payload) => {
        const outside = ready.effect === 'external_effect';
        out = outside
          ? await this.#invoke(at, ready, signal, { key, approved: { target, payload } })
          : await this.#attempt(at, ready, signal);
        if (out.receipt !== undefined) return out.receipt;
        if (outside && out.isError === true) throw new XinuError('tool_failed', 'it ended in an error');
        return {
          level: outside ? ('submitted' as const) : ('read_back' as const),
          ref: { stepId: at.stepId },
          at: clock.now(),
        };
      });
      return a.state === 'confirmed' && out !== null ? out : outcomeOf(a);
    } catch (e) {
      if (e instanceof LeaseLost) throw e;
      const next = e instanceof XinuError ? e.details?.['actionId'] : undefined;
      if (typeof next !== 'string') return failure(e);
      // The same content was asked for again, so the call waits for that action (rule 17).
      return waiting(store().readTx((r) => readAction(r, next)).expiresAt);
    }
  }

  /** The one place that calls a tool. */
  async #invoke(
    at: At,
    { tool }: Ready,
    signal: AbortSignal,
    effect: Pick<ToolContext, 'key' | 'approved'> = {},
  ): Promise<Outcome> {
    const context = { ...this.#context(at, signal), ...effect };
    return tool.run(at.operation, structuredClone(at.args), context);
  }

  /** Something without an effect outside: its failure is a result like any other. */
  async #attempt(at: At, ready: Ready, given: AbortSignal = at.ctx.signal): Promise<Outcome> {
    const { clock, log } = this.#p;
    const over = new AbortController();
    const signal = AbortSignal.any([given, over.signal]);
    const ms = ready.op.timeoutMs ?? TOOL_MS;
    const cut = new Promise<never>((_, reject) => {
      const stop = (): void => reject(new Stopped());
      if (given.aborted) stop();
      else given.addEventListener('abort', stop, { once: true, signal: over.signal });
    });
    try {
      const late = (): Error => new XinuError('timeout', `it took longer than ${ms / 1000} seconds`);
      return await withDeadline(clock, ms, Promise.race([this.#invoke(at, ready, signal), cut]), late);
    } catch (e) {
      if (e instanceof LeaseLost) throw e;
      if (e instanceof Stopped || at.ctx.signal.aborted) return stopped();
      if (e instanceof EffectNotApplied) return refused('tool_failed', 'nothing was done');
      log().error('tools.run', e, { step: at.stepId });
      return failure(e);
    } finally {
      over.abort();
    }
  }

  #context(at: At, signal: AbortSignal = at.ctx.signal): ToolContext {
    const { clock, blobs, labels } = this.#p;
    const { run } = at.ctx;
    return {
      ...{ runId: run.id, stepId: at.stepId, threadId: run.threadId, bot: run.bot, space: run.space },
      ...{ attended: run.attended, signal, clock, blobs: blobs() },
      cards: botCards({
        ...{ runId: run.id, threadId: run.threadId, commit: (fn) => at.ctx.commit(fn) },
        labels: () => labels.read(run.threadId).labels,
      }),
      progress: (line) => this.#view.progress(line.slice(0, MAX_LINE)),
    };
  }

  // -- Calls that waited

  async resume(ctx: RunContext, o: { ending?: true } = {}): Promise<Resumed[]> {
    const { store, blobs } = this.#p;
    const rows = store().readTx((r) =>
      r
        .prepare(
          `SELECT id, result_blob FROM steps s WHERE run_id = ? AND kind = 'tool' AND result_blob IS NOT NULL
             AND (status IN ('started', 'interrupted') OR EXISTS (SELECT 1 FROM actions a WHERE a.step_id = s.id))
           ORDER BY n`,
        )
        .all([ctx.run.id]),
    );
    const all: Resumed[] = [];
    for (const row of rows) {
      const blob = String(row['result_blob']);
      const stored = await readJson<StoredCall>(blobs(), blob);
      if (stored.result !== undefined && stored.late === undefined) continue;
      const { name, operation, args } = stored.call;
      const at: At = {
        ...{ ctx, callId: stored.callId, stepId: String(row['id']), name, operation, args },
        ...{ blob, old: true },
      };
      const result = await this.#ended(at, stored, o.ending === true);
      if (result !== null) all.push(this.#resumed(at, stored, result));
    }
    return all;
  }

  #resumed(at: At, stored: StoredCall, result: Called): Resumed {
    const late = stored.late !== undefined;
    return {
      ...{ callId: at.callId, result, late },
      told: (t) => {
        if (!late || result.wait !== undefined) return;
        const { code, isError = false, content, origin, labels = NONE } = result;
        const kept = { content, isError, origin, labels, ...(code === undefined ? {} : { code }) };
        this.#steps.replace(t, at, { ...this.#steps.of(at), result: kept }, labels);
      },
    };
  }

  /** How a call that waited stands now. Null: it still waits, and nobody has to know yet. */
  async #ended(at: At, stored: StoredCall, ending: boolean): Promise<Called | null> {
    const late = stored.late !== undefined;
    const by = late ? undefined : at.ctx.resumed?.by;
    if (stored.wait !== undefined) return this.#waited(at, stored.wait, by);
    const action = this.#p
      .store()
      .readTx((r) => actionsWhere(r, 'step_id = ?', [at.stepId]))
      .at(-1);
    if (action === undefined)
      return this.#steps.close(at, null, said('interrupted before anything was done'));
    if (action.state === 'proposed') {
      if (late && !ending) return null;
      if (by === 'owner_message') return this.#stillWaiting(at);
      return this.#waitOn(at, action);
    }
    if (stored.late === 'over' && stored.result !== undefined) return called(at.stepId, stored.result);
    if (late) at.late = 'over';
    if (action.state !== 'approved') return this.#steps.close(at, null, outcomeOf(action));

    const found = await this.#find(at);
    if (!('tool' in found)) {
      at.ctx.commit((t) => at.ctx.states.supersede(t, action.id, 'tool_gone'));
      return this.#steps.close(at, null, found);
    }
    const ready = { ...found, effect: this.#effectOf(at, found.op) };
    const out = await this.#dispatch(at, ready, action.id);
    return out.wait === undefined ? this.#steps.close(at, ready.op, out) : { ...out, stepId: at.stepId };
  }

  /** The model goes on with the owner's message; the action stays open. */
  #stillWaiting(at: At): Called {
    at.late = 'waiting';
    const out = said('still waiting for the answer of the owner, who has written a message meanwhile');
    return this.#steps.close(at, null, { ...out, isError: false });
  }

  /** An action that nobody has answered yet; one whose card was held back is asked for again. */
  async #waitOn(at: At, action: Action): Promise<Called> {
    const shown = this.#p
      .store()
      .readTx(
        (r) =>
          r.prepare("SELECT 1 AS n FROM cards WHERE action_id = ? AND state = 'open'").get([action.id]) !==
          undefined,
      );
    if (!shown) {
      const payload = await readBlob(this.#p.blobs(), action.payloadBlob);
      const { id, runId, stepId, tool, operation, target, machine, labels, account = null } = action;
      const facts = { ...action.facts, target, machine, labels, account, payload };
      const given = { ...facts, runId, stepId, actionId: id, tool, operation };
      const out = await this.#ask(at, { ...given, effect: 'external_effect' }, action);
      if (out.wait === undefined) return this.#steps.close(at, null, out);
    }
    return { ...waiting(action.expiresAt), stepId: at.stepId };
  }

  /** The end of a wait that the tool itself asked for. */
  async #waited(
    at: At,
    wait: ToolWait,
    by: NonNullable<RunContext['resumed']>['by'] | undefined,
  ): Promise<Called> {
    if (by === undefined || by === 'crash' || by === 'limit' || by === 'decision')
      // The engine ends the wait at once when it is over.
      return { ...said(''), wait, stepId: at.stepId };
    const found = await this.#find(at);
    if (!('tool' in found)) return this.#steps.close(at, null, found);
    const ready = { ...found, effect: this.#effectOf(at, found.op) };
    const waiter = found.tool;
    if (waiter.resume === undefined) return this.#steps.close(at, null, this.#howItEnded(at, wait, by));
    const end = { stepId: at.stepId, by };
    const goOn: Tool['run'] = (op, args, ctx) =>
      waiter.resume?.(op, args, ctx, end) ?? Promise.reject(new XinuError('unsupported', 'it cannot go on'));
    const tool: Tool = { ...waiter, run: goOn };
    const out = await this.#attempt(at, { ...ready, tool });
    return out.wait === undefined
      ? this.#steps.close(at, ready.op, out)
      : this.#steps.park(at, out, out.wait);
  }

  #howItEnded(
    at: At,
    wait: ToolWait,
    by: 'answer' | 'child' | 'draft' | 'expired' | 'owner_message',
  ): Outcome {
    const plain = (text: string): Outcome => ({ ...said(text), isError: false });
    if (by === 'owner_message') return plain('the owner has written a message in place of an answer');
    if (by === 'expired') return plain('the time for an answer has passed');
    if (wait.needs === 'question' && by === 'answer') {
      const card = this.#p.store().readTx((r) =>
        r
          .prepare(
            `SELECT state, json_extract(body, '$.answer') AS answer FROM cards
             WHERE run_id = ? AND kind = 'question' ORDER BY id DESC LIMIT 1`,
          )
          .get([at.ctx.run.id]),
      );
      const answer = typeof card?.['answer'] === 'string' ? (JSON.parse(card['answer']) as Json) : null;
      return plain(JSON.stringify({ status: card?.['state'] ?? 'lost', answer }));
    }
    return plain(`the wait has ended: ${by}`);
  }
}

class Stopped extends Error {}

/** What `actions.facts` keeps. The effect is among it, because the second judgement at dispatch asks for it (L06). */
function storedFacts(p: ProposedAction): StoredFacts {
  const facts: Record<string, unknown> = { ...p };
  for (const k of NOT_FACTS) delete facts[k];
  return facts as unknown as StoredFacts;
}
const NOT_FACTS = [
  ...['runId', 'stepId', 'actionId', 'intentId', 'tool', 'operation', 'target', 'account', 'machine'],
  ...['payload', 'labels', 'run'],
];
