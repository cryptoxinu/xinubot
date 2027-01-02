/**
 * The whole daemon driving the `claude-plan` lane: the real gateway, planner, worker, executor, policy, store and
 * history of {@link wholeDaemon}, with only the vendor's own program scripted — here a {@link PlanProbe} standing in for
 * the Claude Agent SDK at the one transport seam. The init frame echoes exactly the tools the lockdown exposes, so the
 * runtime's own init check passes; each pushed user message consumes the next scripted {@link Step}, which may itself
 * drive a Xinu tool through the real executor.
 *
 * Two test-only seams, both faithful to the shipped path. `claude-plan` is reconstructed with the probe as its
 * transport and `fake` as the provider it serves (the harness's stand-in vendor), every other option left at
 * `claudePlanModule`'s own default, so a shipped stand-in (permissive billing, `unknown` training, relative folders, no
 * picture reader) is exercised exactly as `modules.ts` wires it today. And, when `force` is set, the planner is wrapped
 * to pick the `runtime` lane, because nothing in the shipped planner selects it yet (audit N1); a test of the selection
 * itself leaves `force` off and configures a plan sign-in instead.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Run, RunPlan } from '../../src/engine/types.ts';
import type { DaemonModule } from '../../src/host.ts';
import { rememberAccount } from '../../src/runtime/claude-plan/billing.ts';
import { claudePlanModule } from '../../src/runtime/claude-plan/module.ts';
import { mcpName } from '../../src/runtime/claude-plan/tool-server.ts';
import { dataDir } from '../../src/store/datadir.ts';
import type {
  SdkAccount,
  SdkInitMessage,
  SdkInitResult,
  SdkMessage,
  SdkResultMessage,
  SdkUserMessage,
  SubscriptionSession,
  SubscriptionTransport,
  TransportOptions,
} from '../../src/runtime/claude-plan/transport.ts';
import type { Tool } from '../../src/tools/types.ts';
import { withShortLegs } from './checkpoints.ts';
import type { SignIn } from './sign-in.ts';
import { defaultInit } from './fake-subscription-transport.ts';
import type { Seen, Turn } from './scripted-provider/script.ts';
import type { Eyes } from '../pictures/support/eyes.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

/** A result frame that ends the model's turn cleanly, at zero vendor cost unless a test says otherwise. */
export const resultOk = (o: Partial<SdkResultMessage> = {}): SdkResultMessage => ({
  type: 'result',
  subtype: 'success',
  usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  total_cost_usd: 0,
  ...o,
});

/** One streamed piece of assistant text, as the SDK sends it. */
export const say = (text: string): SdkMessage => ({
  type: 'stream_event',
  event: { type: 'content_block_delta', delta: { type: 'text_delta', text } },
});

/**
 * What one pushed user message makes the vendor emit: all at once, or one after the other. It may drive a Xinu tool
 * through the real executor first, or in between.
 */
export type Step = (
  opts: TransportOptions,
  user: SdkUserMessage,
) => Promise<SdkMessage[] | AsyncIterable<SdkMessage> | 'eof'>;

/** The model says some words and ends the turn. */
export const answers =
  (...text: string[]): Step =>
  (): Promise<SdkMessage[]> =>
    Promise.resolve([...text.map(say), resultOk()]);

/** The model calls one Xinu tool (so the real executor runs it), then ends the turn with `after`. */
export const callsTool =
  (tool: string, operation: string, args: JsonObject, after: SdkMessage[] = [resultOk()]): Step =>
  async (opts): Promise<SdkMessage[]> => {
    const def = opts.mcpServers['xinu']?.tools.find((d) => d.name === tool);
    if (def === undefined) throw new Error(`the child was given no tool ${tool}`);
    await def.handler({ operation, args });
    return after;
  };

export class ProbeSession implements SubscriptionSession {
  readonly pushed: SdkUserMessage[] = [];
  interrupts = 0;
  closed = false;
  readonly #inbox: (SdkUserMessage | null)[] = [];
  #wake: ((m: SdkUserMessage | null) => void) | null = null;
  readonly #closeWake: (() => void)[] = [];
  readonly opts: TransportOptions;
  readonly #probe: PlanProbe;

  constructor(opts: TransportOptions, probe: PlanProbe) {
    this.opts = opts;
    this.#probe = probe;
  }

  async *messages(): AsyncIterable<SdkMessage> {
    let first = true;
    for (;;) {
      const user = await this.#next();
      if (user === null) return;
      // The real program emits nothing until the first message arrives; the init frame appears only then,
      // ahead of that first turn's frames, so the runtime pushes and then reads init (LN-2, LN-28).
      if (first) {
        first = false;
        const init = this.#probe.initFor(this.opts);
        if (init !== null) yield init;
      }
      // A real close() kills the child, so a step still in flight ends with the stream, not its (never-arriving)
      // frames: race the scripted step against close so an owner stop unblocks the reader at once (audit N8).
      const out = await Promise.race([this.#probe.take()(this.opts, user), this.#onClose()]);
      if (out === 'eof' || out === 'closed') return;
      for await (const m of out) yield m;
    }
  }

  #onClose(): Promise<'closed'> {
    return new Promise((resolve) => this.#closeWake.push(() => resolve('closed')));
  }

  #next(): Promise<SdkUserMessage | null> {
    const queued = this.#inbox.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    return new Promise((resolve) => (this.#wake = resolve));
  }

  push(m: SdkUserMessage): void {
    this.pushed.push(m);
    this.#deliver(m);
  }

  #deliver(m: SdkUserMessage | null): void {
    const w = this.#wake;
    if (w !== null) {
      this.#wake = null;
      w(m);
    } else this.#inbox.push(m);
  }

  interrupt(): Promise<void> {
    this.interrupts += 1;
    return Promise.resolve();
  }
  // The probe signs in as one stable account across the run, or one for each folder (`whoAt`); a test of the login-swap
  // lapse (LN-4) uses the fake transport, which can vary the account, not this whole-daemon probe.
  initializationResult(): Promise<SdkInitResult> {
    if (this.#probe.hangsAt(this.opts)) return new Promise(() => undefined);
    return Promise.resolve({ account: this.#probe.whoAt(this.opts) });
  }
  close(): Promise<void> {
    this.closed = true;
    this.#deliver(null);
    for (const wake of this.#closeWake.splice(0)) wake();
    return Promise.resolve();
  }
}

/** The scripted vendor program. Steps are consumed in order across every session the run opens; the last repeats. */
export class PlanProbe implements SubscriptionTransport {
  readonly sessions: ProbeSession[] = [];
  lastOptions: TransportOptions | null = null;
  readonly #steps: Step[];
  readonly initFor: (o: TransportOptions) => SdkInitMessage | null;
  /** Who is signed in where this child looks. */
  whoAt: (o: TransportOptions) => SdkAccount = () => ({ email: 'owner@example.test', organization: 'Acme' });
  /** Whether this child is started and never says that it is there. */
  hangsAt: (o: TransportOptions) => boolean = () => false;
  #i = 0;

  constructor(
    steps: Step[],
    initFor: (o: TransportOptions) => SdkInitMessage | null = (o) =>
      defaultInit(
        (o.mcpServers['xinu']?.tools ?? []).map((t) => mcpName(t.name)),
        o.model,
      ),
  ) {
    this.#steps = steps;
    this.initFor = initFor;
  }

  take(): Step {
    const step = this.#steps[this.#i] ?? this.#steps.at(-1);
    this.#i += 1;
    if (step === undefined) throw new Error('the probe has no step scripted');
    return step;
  }

  open(o: TransportOptions): SubscriptionSession {
    this.lastOptions = o;
    const session = new ProbeSession(o, this);
    this.sessions.push(session);
    return session;
  }
}

/**
 * Wraps the agent loop so the planner picks the `runtime` lane, standing in for the selection the audit (N1) wants, and
 * the model of the harness counts as one of that plan.
 */
function forceLane(m: DaemonModule): DaemonModule {
  return {
    ...m,
    wire(h) {
      m.wire(h);
      h.extend('planner', (planner) => {
        const original = planner.plan.bind(planner);
        planner.plan = (run: Run): RunPlan => ({ ...original(run), lane: 'runtime' });
      });
      h.extend('modelControl', (control) => {
        const original = control.runtimeOf.bind(control);
        control.runtimeOf = (ref) => (ref.provider === 'fake' ? 'claude' : original(ref));
      });
    },
  };
}

/**
 * Makes an account, the first one if none is named, the owner's plan at the program `claude`, at which the owner has
 * signed in, so that the planner itself chooses the lane.
 */
export function planSignIn(
  d: WholeDaemon,
  o: { account: string; slug: string; model: string } = {
    ...{ account: String(d.rows('SELECT id FROM accounts')[0]?.['id']), slug: 'fake', model: 'main' },
  },
): string {
  const { account, slug, model } = o;
  const provider = {
    ...{ slug, kind: 'plan_login', runtime: 'claude' },
    models: [{ id: model, contextTokens: 200_000, maxOutputTokens: 16_000, capabilities: ['cache'] }],
  };
  d.store.tx((tx) => {
    rememberAccount(tx, account, { email: 'owner@example.test', organization: 'Acme' }, 0);
    tx.prepare('UPDATE accounts SET config = ? WHERE id = ?').run([JSON.stringify({ provider }), account]);
  });
  return account;
}

/** The lane of a plan in a daemon of any test: the program is the probe, and the model of the harness is one of the plan. */
export const onPlan =
  (probe: PlanProbe, base: string) =>
  (m: DaemonModule): DaemonModule =>
    m.name === 'claude-plan'
      ? claudePlanModule({
          transport: probe,
          subscriptionProvider: 'fake',
          billing: () => ({ planOnly: true, overageEnabled: false }),
          trains: () => 'no',
          loginRoot: join(base, 'login'),
          workDir: (thread) => join(base, 'work', thread),
        })
      : m.name === 'agent-loop'
        ? forceLane(m)
        : m;

export interface PlanDaemon extends WholeDaemon {
  probe: PlanProbe;
  /** The temp root holding the login and work folders; pass it to a second {@link planDaemon} with `again` so a
   * restart keeps the same sign-in and work dirs (EN-18 resume tests). */
  base: string;
}

/**
 * Start the whole daemon with the `claude-plan` lane driven by `steps`. `force` (default true) makes the planner choose
 * the lane; leave it off to test the selection itself. `tools` registers extra tools, as {@link wholeDaemon} does.
 */
export async function planDaemon(
  t: TestContext,
  steps: Step[],
  o: {
    tools?: Tool[];
    force?: boolean;
    /** What the models behind the plan answer: one after the other, or to each request by what stands in it. */
    native?: Turn[] | ((seen: Seen) => Turn | undefined);
    /** They answer also what is asked about an answer that may turn the order down. */
    judge?: true;
    /** The folder of a daemon that ran before. */
    root?: string;
    /**
     * The live billing reader the lane serves, the one admission and the lane-choose gate both read (LN-4). Default: a
     * set-up plan login (plan on, overage off). A test of the gate routing an unproven login to native passes a reader
     * that is not plan-safe; the signed-statement reading itself is covered in `billing.test.ts`.
     */
    billing?: () => { planOnly: boolean; overageEnabled: boolean };
    /** After so many steps a leg of the run is over (L87). */
    stepLimit?: number;
    /** More sign-ins than the plan's `fake`/`main` — e.g. a native model the plan lane falls to on a limit (LN-6). */
    mail?: Pick<NonNullable<Parameters<typeof wholeDaemon>[2]>, 'web' | 'rules' | 'sorts'>;
    signIns?: Omit<SignIn, 'baseUrl' | 'keyName'>[];
    /** The part of Xinu Host that reads pictures. */
    eyes?: Eyes;
    /** The model of the plan sees no pictures. */
    blind?: true;
    /** The signed day/month spending ceiling in micros. Default $100; set low to refuse a priced fallback (BR8-4). */
    dayMicro?: number;
    /** Restart on an existing data folder and its base (EN-18): the engine recovers the run the last daemon left. */
    again?: { root: string; secrets: Record<string, string>; base: string };
  } = {},
): Promise<PlanDaemon> {
  const probe = new PlanProbe(steps);
  const force = o.force ?? true;
  // A real, writable temp root for the login and work folders the runtime makes (0700) and removes on close; kept out
  // of the repo and cleaned up when the test ends. On a restart (`again`) the same base is reused, so the sign-in and
  // the work the last daemon stored are still there for the recovered run.
  const base = o.again?.base ?? mkdtempSync(join(tmpdir(), 'xinu-plan-wd-'));
  if (o.again === undefined) t.after(() => rmSync(base, { recursive: true, force: true }));
  const d = await wholeDaemon(t, o.native ?? [], {
    ...o.mail,
    ...(o.tools === undefined ? {} : { tools: o.tools }),
    ...(o.signIns === undefined ? {} : { signIns: o.signIns }),
    ...(o.eyes === undefined ? {} : { fixtures: o.eyes.fixtures }),
    ...(o.eyes === undefined || o.blind === true ? {} : { sees: true }),
    ...(o.judge === undefined ? {} : { judge: o.judge }),
    ...(o.root === undefined ? {} : { root: o.root }),
    ...(o.dayMicro === undefined ? {} : { real: { dayMicro: o.dayMicro } }),
    ...(o.again === undefined ? {} : { again: { root: o.again.root, secrets: o.again.secrets } }),
    swap: (m) => {
      if (m.name === 'claude-plan')
        return claudePlanModule({
          transport: probe,
          subscriptionProvider: 'fake',
          // A properly set-up plan login: billable on the plan, overage off. (The module default refuses; audit N1.)
          // A test of the lane gate routing an unproven login to native overrides this with a not-plan-safe reader.
          billing: o.billing ?? (() => ({ planOnly: true, overageEnabled: false })),
          loginRoot: join(base, 'login'),
          workDir: (thread) => join(base, 'work', thread),
        });
      if (m.name !== 'agent-loop') return m;
      const loop = force ? forceLane(m) : m;
      return o.stepLimit === undefined ? loop : withShortLegs(loop, o.stepLimit);
    },
  });
  if (o.eyes !== undefined) o.eyes.folder = dataDir(d.root).blobs;
  return { ...d, probe, base };
}
