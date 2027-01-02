import type { Effect } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { refusedTo } from '../bots/delegation/rights.ts';
import { LONGEST_MS } from '../engine/freeze.ts';
import { byOwner, goesByItself } from '../engine/registry.ts';
import { CARDS_OF, actionsWhere, epochOf, readAction } from '../engine/rows.ts';
import {
  type Action,
  EffectNotApplied,
  LeaseLost,
  type NewAction,
  type RunContext,
} from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import { isOn, offText } from '../features/switches.ts';
import type { IdPrefix } from '../ids.ts';
import type { Logger } from '../log.ts';
import type { ComputerHolds } from '../computers/index.ts';
import type { Clock, Redactor } from '../ports.ts';
import { requiresProof } from '../policy/closed-app.ts';
import { speaksOfItself } from '../policy/own-voice.ts';
import { nameOfOwner } from '../policy/registries.ts';
import { type Decision, type Policy, type ProposedAction, storedFacts } from '../policy/types.ts';
import type { BlobStore, Store, Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { botCards } from './bot-cards.ts';
import { TOOL_CALL } from './call.ts';
import { NONE } from './labels.ts';
import { LATE_MS, askedOnceMore, changedSince } from './late-yes.ts';
import { Lane } from './lane.ts';
import { CallLimits, NeverBegun, Stopped } from './limits.ts';
import { canBuild, kindOf, wordsFor } from './not-yet.ts';
import {
  type Outcome,
  brokenOff,
  CannotDo,
  called,
  cannot,
  cardOf,
  failure,
  fieldsOf,
  neverRan,
  refOf,
  refused,
  said,
  givenBack,
  sendsItself,
  standing,
  standsStill,
  stopped,
  targetOf,
  told,
  waiting,
  Unfitting,
  wayless,
  withoutWait,
} from './outcome.ts';
import { type At, StepRecords } from './record.ts';
import { type Tools, TOOL_MS } from './registry.ts';
import { argsFault, argsText } from './schema.ts';
import { TOOL_SEARCH } from './search.ts';
import { type StoredCall, heldBy, readBlob, readJson } from './stored.ts';
import type {
  ActionFacts,
  BotCards,
  Called,
  LabelStore,
  Operation,
  Resumed,
  Tool,
  ToolCall,
  ToolContext,
  ToolExecutor,
  ToolWait,
  WaitEnd,
} from './types.ts';
import { askedOf, isAskedAgain } from './wish/rows.ts';
import type { VaultUsePort } from '../vault/use/port.ts';

const HOUR_MS = 60 * 60_000;
const CREDENTIAL_MS = 5 * 60_000;
const MAX_LINE = 200;
/** Long enough for `mcp:<server>:<tool>`. */
const SAFE_NAME = /^[\w.:-]{1,200}$/;

/** What the executor needs of the policy engine. */
export type Judge = Pick<Policy, 'evaluate' | 'refusalCode' | 'refusalText' | 'requestApproval'>;

export interface ExecutorParts {
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  blobs: () => BlobStore;
  redactor: () => Redactor;
  policy: () => Judge;
  tools: Tools;
  labels: LabelStore;
  newId: (p: IdPrefix) => string;
  /** Starts a module, and tells why one is off. */
  need: (module: string) => Promise<'ready' | 'off'>;
  whyOff: (module: string) => string | undefined;
  /** What the run was asked to do. */
  intent: (runId: string) => string;
  /** Which runs stand still because the owner has their computer (L54). */
  holds?: () => ComputerHolds | null;
  /** Puts links in the place of the marks of sources that this run found. */
  cite?: (runId: string, text: string) => string;
  /** Takes what a run was given out of the vault out of all that it reads (R-319). */
  vaultUse?: () => Pick<VaultUsePort, 'holds' | 'scrub'> | null;
}
/** How one turn uses the executor. */
export interface ExecutorView {
  progress(line: string): void;
  /** The turn before a compaction: only operations marked `flush`. */
  flush?: true;
}

/** The calls of a run whose text came back to its model. Lost with the process: then one comes back once more. */
const returnedOnce = new Set<string>();
const MOST_RETURNED = 1_000;

/** A call that has passed the checks before the policy. */
interface Ready {
  tool: Tool;
  op: Operation;
  effect: Effect;
}
/** What is judged. `unfit`: why it cannot be done as it was called, which only whoever may do it is told. */
interface Stated {
  p: ProposedAction;
  binding: number;
  epoch: number;
  unfit?: XinuError;
}

/**
 * The one rule of a call: what a tool brings goes through one gate before anything can follow from it. `#attempt` alone
 * calls a tool, inside the one time of the call, and lets a wait pass only where the call runs alone and somebody can
 * answer. `#settle` alone lets go of what came: cleaned, labelled and in its step. Of an effect a wait is there before
 * the receipt. Only then does the next call begin, the run wait or the model read.
 */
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

  /** In the transaction in which a run ends: its calls that waited keep nothing that their tools forget. */
  endOf(t: Tx, runId: string): void {
    this.#steps.endOf(t, runId);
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
  reads({ name, args }: Pick<ToolCall, 'name' | 'args'>): boolean {
    const target = targetOf(name, args);
    const tool = this.#p.tools.all().find((t) => t.name === target.name);
    return tool?.operations[target.operation]?.effect === 'read';
  }

  async call(c: ToolCall, ctx: RunContext): Promise<Called> {
    const lane = this.#lane(ctx);
    const next = await lane.enter();
    try {
      const halted = (): Outcome | null =>
        lane.waiting
          ? said('not started: an earlier call still waits')
          : ctx.signal.aborted
            ? stopped()
            : null;
      const idle = halted();
      const at = this.#begin(c, ctx, idle === null);
      if (idle !== null) return this.#settle(at, null, idle);
      const ready = await this.#prepare(at, c);
      if (!('tool' in ready)) return this.#settle(at, null, ready);
      // What is no read is judged by the labels of everything before it, and a read before it may have begun to wait.
      if (ready.effect !== 'read') await at.limits.outside(() => lane.quiet());
      const before = halted();
      if (before !== null) return this.#settle(at, null, before);
      // The call before this one may have put a part of it into the vault.
      const given = at.args;
      at.args = this.#p
        .redactor()
        .withoutWithheld(given, { thread: ctx.run.threadId, inMemory: true }, 'args');
      // Where the tool takes a number there is a word now, with which it cannot work.
      const fault = at.args === given ? null : argsFault(ready.op.schema, at.args);
      if (fault !== null)
        return this.#settle(
          at,
          ready.op,
          refused('invalid_argument', `a part of it is in the vault: ${fault}`),
        );
      const judged = await this.#judge(at, ready);
      if (!('decision' in judged)) return this.#settle(at, ready.op, judged);

      const reads = judged.decision.answer === 'allow' && ready.effect === 'read' && ready.op.waits !== true;
      await at.limits.outside(() => (reads ? lane.room() : lane.quiet()));
      if (this.#stands(ctx)) await at.limits.outside(() => lane.quiet());
      const now = halted();
      if (now !== null) return this.#settle(at, null, now);
      if (this.#stands(ctx)) return this.#settle(at, ready.op, standsStill());
      if (!reads) return this.#settle(at, ready.op, await this.#act(at, ready, judged));
      const reading = lane.read(this.#attempt(at, ready).then((out) => this.#settle(at, ready.op, out)));
      next();
      return await reading;
    } finally {
      next();
    }
  }

  #lane(ctx: RunContext): Lane {
    const there = this.#lanes.get(ctx);
    if (there !== undefined) return there;
    const lane = new Lane();
    this.#lanes.set(ctx, lane);
    return lane;
  }

  /** Nothing that is only noted for later, before a compaction, touches a computer. */
  #stands(ctx: RunContext): boolean {
    return this.#view.flush !== true && this.#p.holds?.()?.stands(ctx.run.id) === true;
  }

  /** The end of every call, new or resumed: what waits is parked and holds back the ones after it, the rest is closed. */
  #settle(at: At, op: Operation | null, given: Outcome): Called {
    const out = this.#withKind(at, given);
    if (out.wait === undefined) return this.#steps.close(at, op, out);
    // The model has gone on without a late one already.
    if (at.late === undefined) this.#lane(at.ctx).waiting = true;
    return this.#steps.park(at, op, out, out.wait);
  }

  /**
   * Whatever cannot be done leaves here with a kind that code has set and with the words of a table (L87, rules 11 and
   * 12): also what a part below a tool has thrown, and what was refused before the tool was called.
   */
  #withKind(at: At, out: Outcome): Outcome {
    if (out.code !== 'unsupported' && out.unsupported === undefined) return out;
    const all = this.#p.tools.all();
    const tool = all.find((t) => t.name === at.name);
    const why = out.unsupported ?? kindOf(tool, out.thrown?.row);
    const asked = askedOf(all, at.name, at.operation);
    const offers =
      why.build !== undefined &&
      canBuild(why.build) &&
      !this.#p.store().readTx((r) => isAskedAgain(r, at.ctx.run.threadId, asked));
    const text = wordsFor(why, { offers, ...(out.thrown === undefined ? {} : { said: out.thrown.message }) });
    const content: Outcome['content'] = [
      ...(why.kind === 'no_route' && out.code === undefined ? out.content : []),
      { type: 'text', text },
    ];
    return { ...out, content, unsupported: why };
  }

  // -- A call, step by step

  #begin(c: ToolCall, ctx: RunContext, starts: boolean): At {
    const { name, operation, args } = targetOf(c.name, c.args);
    // A copy, so that what is judged is what runs.
    const kept = structuredClone(args);
    // A short value could be found from the digest.
    const holdsValue = this.#p.tools.all().find((t) => t.name === name)?.operations[operation]?.holdsValue;
    const step = ctx.beginStep({
      kind: 'tool',
      // A model can write anything in place of a name.
      tool: SAFE_NAME.test(name) ? name : 'unknown',
      operation: SAFE_NAME.test(operation) ? operation : 'unknown',
      // The engine counts equal calls in a row by it, and one that never starts is none of them.
      ...(starts && !holdsValue ? { argsDigest: sha256Hex(argsText(kept)) } : {}),
    });
    return {
      ...{ ctx, callId: c.id, stepId: step.id, name, operation, args: kept },
      ...{ old: false, limits: new CallLimits(this.#p.clock, ctx.signal, TOOL_MS) },
    };
  }

  /** Finds the tool and checks the call, before the policy hears of it (rule 16). */
  async #prepare(at: At, c?: ToolCall): Promise<Ready | Outcome> {
    const { name, operation, args } = at;
    if (c?.name === TOOL_CALL) {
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
    const effect = this.#effectOf(at, op);
    const beyond = refusedTo(at.ctx.run, { tool: tool.name, operation, effect });
    return beyond === null ? { tool, op, effect } : refused('policy_blocked', beyond.text);
  }

  async #find(at: At): Promise<{ tool: Tool; op: Operation } | Outcome> {
    const { tools, need, whyOff } = this.#p;
    const unknown = refused('not_found', 'there is no such tool; look for one with tool_search');
    const module = tools.moduleOf(at.name);
    if (module === null) return unknown;
    try {
      if ((await at.limits.run(() => need(module))) === 'off')
        return refused('tool_failed', whyOff(module) ?? `${module} is switched off.`);
      const tool = await at.limits.run((signal) => tools.find(at.name, this.#context(at, signal)));
      if (tool === null) return unknown;
      const { feature } = tool;
      if (feature !== undefined && !this.#p.store().readTx((r) => isOn(r, feature, at.ctx.run.bot)))
        return refused('policy_blocked', offText(feature));
      const op = Object.hasOwn(tool.operations, at.operation) ? tool.operations[at.operation] : undefined;
      if (op === undefined || op.engineOnly === true)
        return refused('invalid_argument', `${tool.name} has no such operation`);
      if (op.notYet !== undefined) return cannot(tool, op.notYet);
      at.limits.allow(op.timeoutMs ?? TOOL_MS);
      return { tool, op };
    } catch (e) {
      return this.#unprepared(at, e, 'tools.find');
    }
  }

  /** Nothing was done for a call that broke off before the tool was called. */
  #unprepared(at: At, e: unknown, what: string): Outcome {
    if (e instanceof LeaseLost) throw e;
    const over = e instanceof NeverBegun || e instanceof Stopped;
    if (!over) this.#p.log().error(what, e, { step: at.stepId });
    return neverRan(e);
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

  async #factsOf(
    at: At,
    tool: Tool,
    signal: AbortSignal,
  ): Promise<{ stated: ActionFacts | undefined; unfit?: XinuError }> {
    try {
      return {
        stated: await tool.facts?.(at.operation, structuredClone(at.args), this.#context(at, signal)),
      };
    } catch (e) {
      if (e instanceof Unfitting) return { stated: e.facts, unfit: e.why };
      throw e;
    }
  }

  /** The facts, as they are now. Whatever goes wrong on the way is a refusal. */
  async #state(at: At, ready: Ready): Promise<Stated | Outcome> {
    const { tool } = ready;
    let { effect } = ready;
    const { store, labels } = this.#p;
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
    let unfit: XinuError | undefined;
    try {
      if (tool.facts === undefined && effect === 'external_effect')
        return refused(
          'policy_blocked',
          'this tool cannot say what it would do outside (rule tool.no_facts)',
        );
      const beforeFacts = tool.beforeFacts?.bind(tool);
      if (beforeFacts !== undefined) {
        if (ready.op.recordInput) {
          const wait = await this.#room(at, ready);
          if (wait !== null) return wait;
        }
        const fresh = await at.limits.run((signal) =>
          beforeFacts(at.operation, at.args, this.#context(at, signal)),
        );
        if (fresh !== null) return fresh;
      }
      const found = await at.limits.run((signal) => this.#factsOf(at, tool, signal));
      const { stated } = found;
      unfit = found.unfit;
      const facts = stated ?? {
        ...{ subject: null, risks: [], target: {}, account: null, machine: 'host' },
        payload: new TextEncoder().encode(argsText(at.args)),
      };
      if (stated?.risks.includes('desktop_commit') === true && effect === 'internal_write') {
        effect = 'external_effect';
        ready.effect = effect;
        const beyond = refusedTo(at.ctx.run, { tool: tool.name, operation: at.operation, effect });
        if (beyond !== null) return refused('policy_blocked', beyond.text);
      }
      const { deletes } = tool.operations[at.operation] ?? {};
      p = {
        ...facts,
        ...(typeof deletes === 'boolean' ? { deletes } : {}),
        ...{ runId: run.id, stepId: at.stepId, tool: tool.name, operation: at.operation, effect },
        labels: unionLabels(labels.read(run.threadId).labels, { ...NONE, spaces: [run.space] }),
      };
      const intentId = p.intentId ?? this.#intent(run.id);
      if (intentId !== undefined) p = { ...p, intentId };
      at.judged = p;
      const again = effect === 'external_effect' ? this.#rewritten(at, p) : null;
      if (again !== null) return again;
    } catch (e) {
      if (e instanceof CannotDo) return cannot(tool, e.row);
      return this.#metOwner(at, e, false) ?? this.#unprepared(at, e, 'tools.facts');
    }
    const binding = p.account === null ? 0 : (before.bindings.get(p.account) ?? 0);
    return { p, binding, epoch: before.epoch, ...(unfit === undefined ? {} : { unfit }) };
  }
  /** The facts and the answer of the policy. */
  async #judge(at: At, ready: Ready): Promise<(Stated & { decision: Decision }) | Outcome> {
    const { policy, log } = this.#p;
    const stated = await this.#state(at, ready);
    if (!('p' in stated)) return stated;
    const { p } = stated;
    let decision: Decision;
    try {
      decision = await at.limits.run(() => policy().evaluate(p));
      if (decision.answer !== 'allow' && decision.answer !== 'ask') {
        const rule = decision.rules.at(-1)?.ruleId ?? 'unknown';
        const why =
          policy().refusalText(decision, p.tool) ??
          `a rule stops this, so say in one sentence what is left out (${rule})`;
        return refused(policy().refusalCode(decision), why);
      }
    } catch (e) {
      if (e instanceof Stopped || e instanceof NeverBegun) return this.#unprepared(at, e, 'tools.policy');
      log().error('tools.policy', e, { step: at.stepId });
      return refused(
        'policy_blocked',
        'this could not be judged just now, so it was not done. Try it once more later (hard.error)',
      );
    }
    // Nobody is asked about what cannot be done, once they have ordered it. Before that the bot hears of it what it hears of
    // any other such call, and the tool says what is wrong when they have signed.
    if (stated.unfit !== undefined && (decision.answer === 'allow' || decision.hasOrder === true))
      return this.#unprepared(at, stated.unfit, 'tools.facts');
    return { ...stated, decision };
  }

  /** A text in the owner's name that calls its writer a bot is given back once. After that the policy asks the owner. */
  #rewritten(at: At, p: ProposedAction): Outcome | null {
    // With the lock on the policy reads their order before deciding whether these words need a card.
    const found = this.#p
      .store()
      .readTx((r) => (requiresProof(r) ? null : speaksOfItself(p, nameOfOwner(r))));
    const key = `${at.ctx.run.id} ${p.tool}.${p.operation}`;
    if (found === null || returnedOnce.has(key)) return null;
    if (returnedOnce.size >= MOST_RETURNED) returnedOnce.clear();
    returnedOnce.add(key);
    return refused(
      'invalid_argument',
      `nothing was done. This goes out in the owner's name, and "${found.slice(0, 200)}" speaks of a bot or an assistant. Write it again as the owner in the first person, without that, and call again. If somebody asked who is writing, do not answer that: tell the owner`,
    );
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
    let { decision, p } = j;
    // What another bot is told by the owner's order has a row like what they allow on a card: the tool looks at it when it
    // tells, and "Undo" finds it.
    // Record the site a run may open, or the particular login it may end.
    const changesLogin = p.tool === 'sign_in' && (p.target['isNew'] === true || p.target['ends'] === true);
    const isPlain = ready.effect !== 'external_effect' && p.tells === undefined && !changesLogin;
    if (decision.answer === 'allow' && isPlain) {
      if (ready.tool.ready !== undefined) {
        const wait = await this.#room(at, ready);
        if (wait !== null) return wait;
      }
      if (ready.op.recordInput) this.#steps.pend(at, true);
      return this.#attempt(at, ready);
    }
    if (decision.answer === 'ask' && this.#view.flush === true)
      return refused('policy_blocked', 'nothing can be asked now');
    // What came of a read says its result; an effect has a row that does.
    if (ready.effect !== 'read') delete at.judged;
    this.#steps.pend(at);
    if (decision.answer === 'ask') {
      const changed = await this.#changedFor(at, ready.tool, p);
      if (changed.length > 0) {
        p = { ...p, changed };
        decision = askedOnceMore(decision);
      }
    }
    let action: Action;
    try {
      action = await this.#propose(at, this.#newAction({ ...j, p, decision }));
    } catch (e) {
      if (e instanceof Stopped || e instanceof NeverBegun) return this.#unprepared(at, e, 'tools.propose');
      if (e instanceof LeaseLost) throw e;
      return neverRan(e);
    }
    if (decision.answer === 'ask') return this.#ask(at, { ...p, actionId: action.id }, action);
    const by = decision.grantId === undefined ? 'policy' : (`grant:${decision.grantId}` as const);
    ctx.commit((t) => ctx.states.approve(t, action.id, by, { run: ctx.run.generation }));
    return this.#dispatch(at, ready, action.id);
  }

  /**
   * What is different when the owner is asked again for the same thing: they said yes to it in this run, and it was refused
   * because the thing had changed meanwhile. So the new card says why it is there. Empty: this is no such question.
   */
  async #changedFor(at: At, { knownBy, varies = [] }: Tool, p: ProposedAction): Promise<string[]> {
    const thing = knownBy === undefined ? null : (p.target[knownBy] ?? null);
    if (knownBy === undefined || thing === null) return [];
    const { store, blobs, clock, log } = this.#p;
    const before = store()
      .readTx((r) =>
        actionsWhere(r, 'run_id = ? AND tool = ? AND operation = ?', [p.runId, p.tool, p.operation]),
      )
      .findLast((a) => a.target[knownBy] === thing && a.account === (p.account ?? undefined));
    if (before === undefined || !byOwner(before)) return [];
    if (before.state !== 'failed' && before.state !== 'superseded') return [];
    try {
      const payload = await readBlob(blobs(), before.payloadBlob);
      return changedSince(before, payload, p, { now: clock.now(), varies });
    } catch (e) {
      // The owner is asked all the same, only without the sentence.
      log().error('tools.changed', e, { step: at.stepId });
      return [];
    }
  }

  /** One that is written down after the call is over is taken back, as nobody will ever ask for it. */
  async #propose(at: At, a: NewAction): Promise<Action> {
    let made: Promise<Action> | null = null;
    try {
      return await at.limits.run(() => (made = at.ctx.effects.propose(a)));
    } catch (e) {
      (made as Promise<Action> | null)
        ?.then((late) => this.#withdraw(at, late.id, 'timeout'))
        .catch((error: unknown) => {
          if (error !== e && !(error instanceof LeaseLost)) this.#p.log().error('tools.propose', error);
        });
      throw e;
    }
  }

  #withdraw(at: At, actionId: string, reason: string): void {
    at.ctx.commit((t) => {
      if (readAction(t, actionId).state === 'proposed') at.ctx.states.supersede(t, actionId, reason);
    });
  }

  #newAction(j: { p: ProposedAction; binding: number; epoch: number; decision: Decision }): NewAction {
    const { runId, stepId, tool, operation, target, machine, payload, labels, intentId } = j.p;
    const short = j.p.risks.includes('credential_release');
    // What the policy allows goes at once. What the owner is asked for they may allow as long as it is worth doing.
    const time = short ? CREDENTIAL_MS : j.decision.answer === 'ask' ? LONGEST_MS : HOUR_MS;
    return {
      ...{ runId, stepId, tool, operation, target, machine, payload, facts: storedFacts(j.p) },
      ...{ labels: labels ?? NONE, decision: j.decision, binding: j.binding, epoch: j.epoch },
      expiresAt: this.#p.clock.now() + time,
      ...(intentId === undefined ? {} : { intentId }),
    };
  }

  async #ask(at: At, p: ProposedAction, action: Action): Promise<Outcome> {
    try {
      await at.limits.run(() => this.#p.policy().requestApproval(p));
    } catch (e) {
      this.#p.log().error('tools.ask', e, { action: action.id });
      // Nobody can answer what is not shown.
      this.#withdraw(at, action.id, 'ask_failed');
      return neverRan(e);
    }
    return waiting(action.expiresAt);
  }

  /** A resource shortage before dispatch can wait without an uncertain outcome. */
  async #room(at: At, { tool }: Ready): Promise<Outcome | null> {
    const prepare = tool.ready?.bind(tool);
    if (prepare === undefined) return null;
    try {
      await at.limits.run((signal) => prepare(at.operation, this.#context(at, signal)));
      return null;
    } catch (e) {
      if (e instanceof LeaseLost) throw e;
      if (
        this.#view.flush !== true &&
        e instanceof XinuError &&
        (e.code === 'host_busy' || e.code === 'disk_low')
      )
        return {
          content: [],
          origin: 'system',
          labels: NONE,
          wait: { needs: 'limit', shown: 'mac_room', expiresAt: this.#p.clock.now() + 60_000 },
        };
      const held = this.#metOwner(at, e, false);
      // Only a shell call parked here, before dispatch, can start unchanged after hand-back.
      if (at.name === 'own_mac' && held?.wait?.needs === 'owner_takeover')
        return { ...held, wait: { ...held.wait, retry: 'mac_work' } };
      return held ?? neverRan(e);
    }
  }

  async #dispatch(at: At, ready: Ready, actionId: string): Promise<Outcome> {
    if (ready.tool.ready !== undefined) {
      const parked = await this.#room(at, ready);
      if (parked !== null) return parked;
    }
    const { clock, store } = this.#p;
    const row = (id: string): Action => store().readTx((r) => readAction(r, id));
    const outside = ready.effect === 'external_effect';
    let ran: Outcome | null = null;
    try {
      const a = await at.ctx.effects.dispatch(actionId, async (key, given, { target, facts }, payload) => {
        const effect = {
          ...{ approved: { target, payload }, ...(outside ? { key } : {}) },
          ...(facts.deletes === true ? { judgedDeletion: true as const } : {}),
        };
        // The signal of the engine leaves what goes outside the time to end. The rest hears of a stop at once.
        const signal = outside ? given : AbortSignal.any([given, at.ctx.signal]);
        const isSignedAsNot = facts.asCalled !== undefined && target['cannot'] === true;
        ran = isSignedAsNot
          ? await this.#asSigned(at, ready.tool, payload)
          : await this.#attempt(at, ready, { signal, effect });
        this.#parkEarly(at, ready.op, ran);
        if (ran.receipt !== undefined) return ran.receipt;
        if (ran.isError !== true)
          return {
            level: outside ? ('submitted' as const) : ('read_back' as const),
            ...{ ref: { stepId: at.stepId }, at: clock.now() },
          };
        // A read that fails has changed nothing, unless what it carries may have arrived. Of anything else only a proof
        // says that.
        if (ready.effect === 'read' && ran.unclear !== true) ran = { ...ran, applied: false };
        if (ran.applied === false) throw new EffectNotApplied();
        const { because } = ran;
        const details = because === undefined ? undefined : { because };
        throw new XinuError(ran.code ?? 'tool_failed', 'it ended in an error', details);
      });
      return told(a, ran, this.#standing(a));
    } catch (e) {
      if (e instanceof LeaseLost) throw e;
      const next = e instanceof XinuError ? e.details?.['actionId'] : undefined;
      // The same content was asked for again, so the call waits for that action (rule 17).
      if (typeof next === 'string') return waiting(row(next).expiresAt);
      const a = row(actionId);
      if (SENT.has(a.state)) return told(a, ran, this.#standing(a));
      if (!(e instanceof XinuError) || e.code !== 'conflict') return neverRan(e);
      // Somebody else has the action: the engine, or whoever was first. Its row says how it stands.
      if (a.state === 'approved' && goesByItself(a)) return sendsItself();
      return told(a, ran, this.#standing(a));
    }
  }

  /**
   * The owner has signed a sheet which says that this cannot be done. So it is not done, also where something has come there
   * since: that takes a sheet which shows it. The bot hears why as they have read it. Any other reason tells of what has
   * come since, which nobody has signed for.
   */
  async #asSigned(at: At, tool: Tool, sheet: Uint8Array): Promise<Outcome> {
    try {
      const { stated, unfit } = await at.limits.run((signal) => this.#factsOf(at, tool, signal));
      const isAsRead = stated !== undefined && Buffer.from(sheet).equals(stated.payload);
      if (unfit !== undefined && isAsRead) return { ...failure(unfit), applied: false };
    } catch (e) {
      if (e instanceof LeaseLost) throw e;
      if (!(e instanceof XinuError) || e.code === 'timeout') return neverRan(e);
    }
    const why =
      'what stands there has changed since the owner was asked, and their sheet said that this cannot be done. Nothing was done; call again, and they are asked about it as it is now';
    return { ...refused('conflict', why), applied: false };
  }

  /**
   * A receipt says that it was done and not that it goes on, so the wait must be there first: a crash between the two
   * would end it. It counts only together with the receipt (`#ended`).
   */
  #parkEarly(at: At, op: Operation, ran: Outcome): void {
    if (ran.wait === undefined || ran.isError === true) return;
    try {
      this.#steps.park(at, op, ran, ran.wait);
    } catch (e) {
      // What was done keeps its receipt. `#settle` parks it again, and there it throws.
      if (!(e instanceof LeaseLost)) this.#p.log().error('tools.park', e, { step: at.stepId });
    }
  }

  /** The one place that calls a tool. How it ended is a result, whatever it was. */
  async #attempt(
    at: At,
    ready: Ready,
    o: { signal?: AbortSignal; effect?: Pick<ToolContext, 'key' | 'approved' | 'judgedDeletion'> } = {},
  ): Promise<Outcome> {
    const out = await this.#tried(at, ready, o);
    const vault = this.#p.vaultUse?.() ?? null;
    return vault === null || !vault.holds(at.ctx.run)
      ? out
      : { ...out, content: await vault.scrub(at.ctx.run, out.content) };
  }
  async #tried(
    at: At,
    { tool, op, effect }: Ready,
    o: { signal?: AbortSignal; effect?: Pick<ToolContext, 'key' | 'approved' | 'judgedDeletion'> },
  ): Promise<Outcome> {
    try {
      const out: Outcome = await at.limits.run(
        async (signal) =>
          await tool.run(at.operation, structuredClone(at.args), {
            ...this.#context(at, signal, op),
            ...(at.judged?.deletes === true ? { judgedDeletion: true } : {}),
            ...o.effect,
          }),
        o.signal,
      );
      if (out.notYet !== undefined) return cannot(tool, out.notYet);
      if (out.noRoute !== undefined) return wayless(tool, out, out.noRoute);
      const alone = effect !== 'read' || op.waits === true;
      if (out.wait === undefined || (alone && this.#view.flush !== true)) return out;
      this.#p.log().info('tools.wait', { step: at.stepId, tool: tool.name, operation: at.operation });
      return withoutWait(out);
    } catch (e) {
      if (e instanceof LeaseLost) throw e;
      const met = this.#metOwner(at, e, o.effect !== undefined);
      if (met !== null) return met;
      const quiet = e instanceof EffectNotApplied || e instanceof Stopped;
      if (!quiet) this.#p.log().error('tools.run', this.#sayable(at, e), { step: at.stepId });
      return brokenOff(e, effect === 'read');
    }
  }

  /** For the log: the words of an error can hold what a page showed, and so a login that was used in this work. */
  #sayable(at: At, e: unknown): unknown {
    if (this.#p.vaultUse?.()?.holds(at.ctx.run) !== true) return e;
    return new Error(e instanceof XinuError ? e.code : 'it failed after a login of the vault was used');
  }

  /**
   * A computer refuses before anything is done (`agentAct`), so nothing has to be looked up. The call waits there until the
   * owner has given it back. Inside a dispatch its action has an end first, and the next call waits.
   */
  #metOwner(at: At, e: unknown, isDispatched: boolean): Outcome | null {
    if (!(e instanceof XinuError) || (e.code !== 'owner_in_control' && e.code !== 'stale_control'))
      return null;
    const { computer } = e.details ?? {};
    const stands =
      e.code === 'owner_in_control' &&
      typeof computer === 'string' &&
      this.#p.holds?.()?.join(at.ctx.run.id, computer) === true;
    if (stands && !isDispatched && this.#view.flush !== true) return standsStill();
    return { ...refused(e.code, `${e.message}; nothing was done`), applied: false };
  }

  /** `op`: for the call itself. Whatever only looks at a call writes nothing. */
  #context(at: At, signal: AbortSignal = at.ctx.signal, op?: Operation): ToolContext {
    const { clock, blobs, labels } = this.#p;
    const { run } = at.ctx;
    // A call that nobody waits for any more has its result already, and writes nothing beside it.
    const requireTime = (): void => {
      if (!signal.aborted) return;
      if (at.ctx.signal.aborted) throw new LeaseLost();
      throw new XinuError('timeout', 'this call is over, so it writes nothing more');
    };
    const inTime =
      <T>(fn: (t: Tx) => T) =>
      (t: Tx): T => {
        requireTime();
        return fn(t);
      };
    const cards = botCards({
      ...{ runId: run.id, threadId: run.threadId },
      commit(fn) {
        requireTime();
        at.ctx.commit(inTime(fn));
      },
      labels: () => labels.read(run.threadId).labels,
      cite: (text) => this.#p.cite?.(run.id, text) ?? text,
      ...(op === undefined ? {} : { ofCall: this.#steps.cardsOf(at) }),
    });
    return {
      ...{ runId: run.id, stepId: at.stepId, threadId: run.threadId, bot: run.bot, space: run.space },
      ...{ attended: run.attended, signal, stopping: at.ctx.signal, clock, blobs: blobs() },
      cards: this.#view.flush === true ? withoutQuestions(cards) : cards,
      progress: (line) => this.#view.progress(line.slice(0, MAX_LINE)),
      commit: (fn) => {
        if (op === undefined) throw new XinuError('conflict', 'only a call writes');
        requireTime();
        return this.#steps.together(at, op, inTime(fn));
      },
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
        ...{ old: true, limits: new CallLimits(this.#p.clock, ctx.signal, TOOL_MS) },
        ...(stored.asked === undefined ? {} : { asked: stored.asked }),
        ...(stored.made === undefined ? {} : { left: stored.made }),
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
        const holds = at.holds ?? (stored.result === undefined ? [] : heldBy(stored));
        const kept = {
          ...{ content, isError, origin, labels },
          ...(code === undefined ? {} : { code }),
          ...(holds.length === 0 ? {} : { holds }),
        };
        this.#steps.replace(t, at, { ...this.#steps.over(at), result: kept }, labels);
      },
    };
  }

  /** How a call that waited stands now. Null: it still waits, and nobody has to know yet. */
  async #ended(at: At, stored: StoredCall, ending: boolean): Promise<Called | null> {
    const late = stored.late !== undefined;
    let action = this.#p
      .store()
      .readTx((r) => actionsWhere(r, 'step_id = ?', [at.stepId]))
      .at(-1);
    // A crash cut it off. The first look mostly finds out, so the model need not be told that it is not known yet.
    if (action?.state === 'unconfirmed' && stored.late !== 'over') {
      await this.#lookedUp(at, action.id);
      // It may have ended in the very moment in which this stopped waiting for it.
      const { id } = action;
      action = this.#p.store().readTx((r) => readAction(r, id));
    }
    if (
      action === undefined &&
      !ending &&
      !late &&
      !stored.inputStarted &&
      at.name === 'own_mac' &&
      stored.wait?.needs === 'owner_takeover' &&
      stored.wait.retry === 'mac_work'
    ) {
      if (this.#stands(at.ctx)) return this.#settle(at, null, { ...standsStill(), wait: stored.wait });
      const ready = await this.#prepare(at);
      if (!('tool' in ready)) return this.#settle(at, null, ready);
      const judged = await this.#judge(at, ready);
      if (!('decision' in judged)) return this.#settle(at, ready.op, judged);
      // Consume the retry before the first side effect. A crash must never send a job twice.
      this.#steps.pend(at);
      return this.#settle(at, ready.op, await this.#act(at, ready, judged));
    }
    // The wait of an effect is noted before its receipt. Without one the row says what became of it.
    if (stored.wait !== undefined && (action === undefined || action.state === 'confirmed')) {
      if (late) at.late = 'over';
      return this.#waited(at, stored.wait);
    }
    const by = late ? undefined : at.ctx.resumed?.by;
    // Cut off between a card and the wait for it. It is not done again, so nobody hears what is said on that card.
    const { left = [] } = at;
    if (left.length > 0)
      at.ctx.commit((t) => {
        this.#steps.withdraw(t, left);
      });
    if (action === undefined && stored.inputStarted)
      return this.#settle(
        at,
        null,
        refused('outcome_unknown', 'Input may have gone through. Look again before another step.'),
      );
    if (action === undefined)
      return this.#settle(
        at,
        null,
        said(left.length > 0 ? 'interrupted, result unknown' : 'interrupted before anything was done'),
      );
    if (action.state === 'proposed') {
      if (late && !ending) return null;
      if (by === 'owner_message') return this.#stillWaiting(at);
      return this.#waitOn(at, action);
    }
    if (stored.late === 'over' && stored.result !== undefined) return called(at.stepId, stored.result);
    if (late) at.late = 'over';
    if (action.state !== 'approved') return this.#settle(at, null, this.#standing(action, stored.wait));

    const found = await this.#find(at);
    if (!('tool' in found)) {
      at.ctx.commit((t) => at.ctx.states.supersede(t, action.id, 'tool_gone'));
      return this.#settle(at, null, found);
    }
    // What was allowed before the owner took the computer goes out after it was given back, and is judged again then.
    if (this.#stands(at.ctx)) return this.#settle(at, null, standsStill());
    const ready = { ...found, effect: this.#effectOf(at, found.op) };
    if (action.facts.risks.includes('desktop_commit')) ready.effect = 'external_effect';
    if (ready.effect === 'read') {
      const { runId, stepId, tool, operation, target, machine, account = null } = action;
      const given = { runId, stepId, tool, operation, target, machine, account };
      at.judged = { ...action.facts, ...given, effect: 'read', payload: new Uint8Array() };
    }
    const again = await this.#askedAnew(at, ready, action);
    return this.#settle(at, ready.op, again ?? (await this.#dispatch(at, ready, action.id)));
  }

  /**
   * The yes of the owner came late, and what they said it to is not so any more: a card says what is different and asks once
   * more. Null: it still stands, or nobody can say, and then the tool itself looks before it does anything (`precheck`).
   */
  async #askedAnew(at: At, ready: Ready, action: Action): Promise<Outcome | null> {
    const { clock, blobs, policy, log } = this.#p;
    if (ready.effect === 'read' || !byOwner(action) || clock.now() - action.createdAt < LATE_MS) return null;
    const stated = await this.#state(at, ready);
    delete at.judged;
    if (!('p' in stated) || stated.unfit !== undefined) return null;
    const payload = await readBlob(blobs(), action.payloadBlob);
    const changed = changedSince(action, payload, stated.p, {
      ...{ now: clock.now(), varies: ready.tool.varies ?? [] },
    });
    if (changed.length === 0) return null;
    const p = { ...stated.p, changed };
    const takeBack = (): void => at.ctx.commit((t) => at.ctx.states.supersede(t, action.id, 'changed_since'));
    let judged: Decision;
    try {
      judged = await at.limits.run(() => policy().evaluate(p));
    } catch (e) {
      if (e instanceof Stopped || e instanceof NeverBegun) return this.#unprepared(at, e, 'tools.policy');
      log().error('tools.policy', e, { step: at.stepId });
      takeBack();
      return refused('policy_blocked', 'this could not be judged, so it is not allowed (rule hard.error)');
    }
    takeBack();
    if (judged.answer === 'block')
      return refused(
        policy().refusalCode(judged),
        policy().refusalText(judged) ?? 'this is not allowed any more',
      );
    const decision = askedOnceMore(judged);
    let next: Action;
    try {
      next = await this.#propose(at, this.#newAction({ ...stated, p, decision }));
    } catch (e) {
      return this.#unprepared(at, e, 'tools.propose');
    }
    return this.#ask(at, { ...p, actionId: next.id }, next);
  }

  async #lookedUp(at: At, id: string): Promise<void> {
    try {
      await at.limits.run(() => at.ctx.effects.reconcile(id));
    } catch (e) {
      if (e instanceof LeaseLost) throw e;
      // Its row says that it is looked up. The engine goes on with that by itself and tells the run how it ended.
    }
  }

  #standing(a: Action, wait?: ToolWait): Outcome {
    return this.#p.store().readTx((r) => standing(r, a, wait));
  }

  /** The model goes on with the owner's message; the action stays open. */
  #stillWaiting(at: At): Called {
    at.late = 'waiting';
    const out = said('still waiting for the answer of the owner, who has written a message meanwhile');
    return this.#settle(at, null, { ...out, isError: false });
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
      // The effect that was judged is kept among the facts.
      const facts = { ...action.facts, target, machine, labels, account, payload };
      const given = { ...facts, runId, stepId, actionId: id, tool, operation };
      return this.#settle(at, null, await this.#ask(at, { effect: 'external_effect', ...given }, action));
    }
    return this.#settle(at, null, waiting(action.expiresAt));
  }

  /** The end of a wait that the tool itself asked for. */
  async #waited(at: At, noted: ToolWait): Promise<Called> {
    const wait = this.#named(at, noted);
    // Not how the wait ended counts here, but how it stands: two calls may have met the owner at once.
    if (wait.needs === 'owner_takeover')
      return this.#settle(at, null, this.#stands(at.ctx) ? standsStill() : givenBack());
    const { ref, by } = at.ctx.resumed ?? {};
    const mine = ref === refOf(at.stepId, wait) || ref === refOf(at.stepId, noted) || by === 'owner_message';
    if (!mine || by === undefined || by === 'crash')
      // The engine ends the wait at once when it is over. Nothing is written, so what a crash has left stays in the step.
      return this.#settle(at, null, { ...said(''), wait });
    const found = await this.#find(at);
    if (!('tool' in found)) return this.#settle(at, null, found);
    if (wait.needs === 'limit' && wait.shown === 'mac_room' && by === 'limit') {
      const ready = { ...found, effect: this.#effectOf(at, found.op) };
      const judged = await this.#judge(at, ready);
      return this.#settle(at, ready.op, 'decision' in judged ? await this.#act(at, ready, judged) : judged);
    }
    const waiter = found.tool;
    if (waiter.resume === undefined) return this.#settle(at, null, this.#howItEnded(wait, by));
    const end = { stepId: at.stepId, by, wait, asked: at.asked ?? [] };
    const goOn: Tool['run'] = (op, args, ctx) =>
      waiter.resume?.(op, args, ctx, end) ?? Promise.reject(new XinuError('unsupported', 'it cannot go on'));
    const ready = { ...found, tool: { ...waiter, run: goOn }, effect: this.#effectOf(at, found.op) };
    return this.#settle(at, ready.op, await this.#attempt(at, ready));
  }

  /** A wait from before they named their cards. A run asked one question at a time then, so it was the last one. */
  #named(at: At, wait: ToolWait): ToolWait {
    const { needs } = wait;
    if (
      !(needs in CARDS_OF) ||
      'cards' in wait ||
      cardOf(wait) !== undefined ||
      (needs === 'sign_in' && 'accountId' in wait)
    )
      return wait;
    const row = this.#p.store().readTx((r) =>
      r
        .prepare(
          `SELECT id FROM cards WHERE run_id = ? AND kind IN (SELECT value FROM json_each(?))
           ORDER BY rowid DESC LIMIT 1`,
        )
        .get([at.ctx.run.id, JSON.stringify(CARDS_OF[needs as keyof typeof CARDS_OF])]),
    );
    if (row === undefined) return wait;
    const card = String(row['id']);
    at.asked = [card];
    return { ...wait, card } as ToolWait;
  }

  #howItEnded(wait: ToolWait, by: WaitEnd['by']): Outcome {
    const plain = (text: string): Outcome => ({ ...said(text), isError: false });
    if (by === 'owner_message')
      return plain('there was no answer: the owner did something else, which follows');
    if (by === 'expired') return plain('the time for an answer has passed');
    if (wait.needs === 'question' && by === 'answer') {
      const card = this.#p
        .store()
        .readTx((r) =>
          r
            .prepare(
              "SELECT state, json_extract(body, '$.answer') AS answer FROM cards WHERE id = ? AND kind = 'question'",
            )
            .get([cardOf(wait) ?? '']),
        );
      return plain(JSON.stringify({ status: card?.['state'] ?? 'lost', answer: card?.['answer'] ?? null }));
    }
    return plain(`the wait has ended: ${by}`);
  }
}

/** Before a compaction nobody waits for an answer, so nothing is asked. */
const withoutQuestions = (cards: BotCards): BotCards => ({
  ...cards,
  create(kind, body, also) {
    if (kind === 'question' || kind === 'secret_form')
      throw new XinuError('policy_blocked', 'nothing can be asked now');
    return cards.create(kind, body, also);
  },
});

/** Once an action has left, its row alone says what became of it. */
const SENT: ReadonlySet<Action['state']> = new Set(['dispatched', 'unconfirmed', 'confirmed', 'failed']);
