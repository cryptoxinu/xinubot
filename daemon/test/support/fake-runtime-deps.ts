/**
 * Hermetic fakes for the Claude-plan runtime's dependencies, built against the REAL daemon types (L03/L04/L06), so a
 * test drives `ClaudePlanRuntime` end to end without a store, a network or the SDK. None of these reaches outside.
 *
 *  - `FakeExecutor` is the one tool path (`ToolExecutor`): a test programs each `Called`, and every call is recorded.
 *  - `FakeBudget` is the real `Budget`: it records reservations and settlements and can be told to refuse.
 *  - `FakeStepStore` records each model-step blob the runtime writes, so the persisted step can be asserted.
 *  - `fakeRunContext` is a `RunContext` whose `beginStep`/`commit`/`endStep` run in memory over a fake `Tx`.
 *  - `fakeTurnInput` wraps it as the worker would, recording whether the input was taken.
 *  - `MarkingRedactor` marks what it touched so a test can prove redaction ran at the `provider` boundary.
 */
import type { ErrorCode, Json, Labels } from '@xinu/proto';
import type {
  Budget,
  NewUsage,
  Refusal,
  Reservation,
  Run,
  RunContext,
  Step,
} from '../../src/engine/types.ts';
import type { ModelRef } from '../../src/models/types.ts';
import type { RedactPlace, Redactor } from '../../src/ports.ts';
import type { Prefix } from '../../src/prompt/types.ts';
import type { Tx } from '../../src/store/index.ts';
import type { AdmitDeps, BillingStatus } from '../../src/runtime/claude-plan/admission.ts';
import type { RuntimeDeps, StepStore } from '../../src/runtime/claude-plan/runtime.ts';
import type { StoredStep, Tail } from '../../src/runtime/context.ts';
import type { LabelStore } from '../../src/policy/types.ts';
import { type Entry, type Part, part, userEntry } from '../../src/runtime/history.ts';
import type { SessionSpec, TurnInput } from '../../src/runtime/types.ts';
import type { JsonBlob } from '../../src/tools/stored.ts';
import type { Called, Resumed, ToolCall, ToolExecutor } from '../../src/tools/types.ts';

export const HOME: Labels = { spaces: ['home'], private: false, untrusted: false, privateSources: [] };
export const PRIVATE: Labels = { spaces: ['home'], private: true, untrusted: false, privateSources: [] };

/** A plain, non-private ok result carrying the given text, as the executor returns it. */
export function okCalled(stepId: string, text: string, labels: Labels = HOME): Called {
  return { content: [{ type: 'text', text }], origin: 'owner', labels, stepId };
}

export type CallFn = (c: ToolCall, stepId: string) => Called;

/** The one tool path. A test programs the `Called` for each call; every call is recorded with its stable id. */
export class FakeExecutor implements ToolExecutor {
  readonly calls: ToolCall[] = [];
  #n = 0;
  readonly #onCall: CallFn;
  readonly #onResume: (ending: boolean) => Resumed[];

  constructor(
    onCall: CallFn = (_, stepId) => okCalled(stepId, 'ok'),
    onResume: (ending: boolean) => Resumed[] = () => [],
  ) {
    this.#onCall = onCall;
    this.#onResume = onResume;
  }

  call(c: ToolCall): Promise<Called> {
    this.calls.push(c);
    const stepId = `tool-${(this.#n += 1)}`;
    return Promise.resolve(this.#onCall(c, stepId));
  }
  // The runtime asks at a turn's start for calls now resolved, and again with `ending` before it ends, when a call
  // that still waits is returned too; a test programs both through `onResume`.
  resume(_ctx?: RunContext, o?: { ending: true }): Promise<Resumed[]> {
    return Promise.resolve(this.#onResume(o?.ending === true));
  }
  describe(c: Pick<ToolCall, 'name' | 'args'>): string {
    return `running ${c.name}`;
  }
  reads(): boolean {
    return true;
  }
}

/** The real `Budget` recorded. By default it allows; set `refuse` to make every reservation fail. */
export class FakeBudget implements Budget {
  readonly reserved: Reservation[] = [];
  readonly settled: { id: string; usage: NewUsage | null }[] = [];
  refuse: Refusal | null = null;
  #n = 0;

  reserve(r: Reservation): { ok: true; id: string } | Refusal {
    this.reserved.push(r);
    if (this.refuse !== null) return this.refuse;
    return { ok: true, id: `ticket-${(this.#n += 1)}` };
  }
  quiet(): this {
    return this;
  }
  beside(): this {
    return this;
  }
  settle(id: string, usage: NewUsage | null): void {
    this.settled.push({ id, usage });
  }
  ratio(): number | null {
    return null;
  }
  report(): never {
    throw new Error('not used in these tests');
  }
}

/** Records every model-step blob the runtime writes; the newest is the step as it stands now. */
export class FakeStepStore implements StepStore {
  readonly written: { step: StoredStep; labels: Labels; sha256: string }[] = [];
  #n = 0;
  /** What `tail` returns; a resume test sets this run's own last step. Default: a fresh thread, no prior step (EN-18). */
  tailResult: Tail | null = null;

  blob(step: StoredStep, labels: Labels): JsonBlob {
    const sha256 = `blob-${(this.#n += 1)}`;
    this.written.push({ step, labels, sha256 });
    return { sha256, ready: () => Promise.resolve(), put: () => undefined };
  }
  swap(): void {
    // The fake Tx carries nothing; the blob is already recorded by `blob`.
  }
  takeBack(): boolean {
    return false;
  }
  tail(): Promise<Tail | null> {
    return Promise.resolve(this.tailResult);
  }
  /** The last input of a run whose newest step did not end. */
  open(): Promise<number> {
    return Promise.resolve(1);
  }
  /** The newest step written (what the runtime last persisted). */
  last(): StoredStep | null {
    return this.written.at(-1)?.step ?? null;
  }
}

/** A judge that lets every answer stand; what it says otherwise is tried in the whole daemon (`evals/test/told/plan.test.ts`). */
export const LENIENT: RuntimeDeps['judging'] = {
  async *look({ held }) {
    held.keep();
    yield* held.shows;
    return Promise.resolve('stands' as const);
  },
};

/** A `Tx` that answers every statement with empty results; the runtime's step SQL is a no-op against it. */
export function fakeTx(): Tx {
  const stmt = { run: () => ({ changes: 0, lastInsertRowid: 0 }), get: () => undefined, all: () => [] };
  return {
    prepare: () => stmt,
    append: () => undefined,
    // The sign-in card (LN-7) writes through these; a unit test has no card store, so they are no-ops here.
    putCard: () => 'crd_fake',
    updateCard: () => undefined,
  } as unknown as Tx;
}

export interface FakeCtx {
  ctx: RunContext;
  budget: FakeBudget;
  steps: { id: string; status?: 'done' | 'failed' }[];
  /** Fires the run signal, as a cancel/stop does. */
  abort(): void;
}

export function fakeRun(over: Partial<Run> = {}): Run {
  return {
    id: 'run-1',
    rootId: 'run-1',
    threadId: 'th-1',
    bot: 'assistant',
    space: 'home',
    source: 'owner',
    origin: 'owner',
    mode: 'ask',
    attended: true,
    state: 'running',
    model: 'claude-sonnet-5-6',
    lane: 'runtime',
    budgetMicro: 1_000_000,
    spentMicro: 0,
    generation: 1,
    recoveries: 0,
    stepLimit: 50,
    inputSeq: 0,
    createdAt: 0,
    ...over,
  };
}

/** A `RunContext` whose steps and commits run in memory. `budget` defaults to a fresh `FakeBudget`. */
export function fakeRunContext(o: { run?: Run; budget?: FakeBudget } = {}): FakeCtx {
  const run = o.run ?? fakeRun();
  const budget = o.budget ?? new FakeBudget();
  const controller = new AbortController();
  const steps: { id: string; status?: 'done' | 'failed' }[] = [];
  let n = 0;
  const ctx: RunContext = {
    run,
    signal: controller.signal,
    budget,
    lowDisk: false,
    effects: notUsed('effects'),
    states: notUsed('states'),
    takeInputs: () => [],
    leaveInputs: () => undefined,
    onSteer: () => undefined,
    beginStep: (s): Step => {
      const id = `step-${(n += 1)}`;
      steps.push({ id });
      return { id, runId: run.id, n, kind: s.kind, ...(s.tool === undefined ? {} : { tool: s.tool }) };
    },
    endStep: (id, r, also) => {
      also?.(fakeTx());
      const row = steps.find((x) => x.id === id);
      if (row !== undefined) row.status = r.status;
    },
    commit: (fn) => fn(fakeTx()),
    endHandled: (_o, fn) => fn(fakeTx()),
  };
  return { ctx, budget, steps, abort: () => controller.abort() };
}

function notUsed<T>(what: string): T {
  return new Proxy(
    {},
    {
      get() {
        throw new Error(`the Claude-plan runtime should not touch ctx.${what}`);
      },
    },
  ) as T;
}

/** A minimal in-memory `LabelStore`: it keeps one label set per thread and unions what is added. */
export class FakeLabels implements LabelStore {
  readonly #byThread = new Map<string, Labels>();

  add(_t: Tx, threadId: string, l: Labels): void {
    const now = this.#byThread.get(threadId) ?? emptyLabels();
    this.#byThread.set(threadId, union(now, l));
  }
  read(threadId: string): { labels: Labels; sources: { stepId: string; tool: string; label: string }[] } {
    return { labels: this.#byThread.get(threadId) ?? emptyLabels(), sources: [] };
  }
  startSession(_t: Tx, threadId: string, carried: Labels): void {
    this.#byThread.set(threadId, carried);
  }
}

const emptyLabels = (): Labels => ({ spaces: [], private: false, untrusted: false, privateSources: [] });
function union(a: Labels, b: Labels): Labels {
  return {
    spaces: [...new Set([...a.spaces, ...b.spaces])].sort(),
    private: a.private || b.private,
    untrusted: a.untrusted || b.untrusted,
    privateSources: [...new Set([...a.privateSources, ...b.privateSources])],
  };
}

/** Admission deps that admit a plan turn by default; a test overrides the allow filter or the billing status. */
export function fakeAdmit(over: Partial<AdmitDeps> = {}, billing: Partial<BillingStatus> = {}): AdmitDeps {
  return {
    subscriptionProvider: 'anthropic',
    allowed: (chain) => chain,
    billing: () => ({ planOnly: true, overageEnabled: false, ...billing }),
    ...over,
  };
}

/** A redactor that marks text with the place it ran, so a test can assert the provider boundary. */
export class MarkingRedactor implements Redactor {
  readonly places: RedactPlace[] = [];
  redact(text: string, place: RedactPlace): { text: string; hits: []; edits: [] } {
    this.places.push(place);
    return { text: `[${place}]${text}`, hits: [], edits: [] };
  }
  redactJson(v: Json, place: RedactPlace): { value: Json; hits: [] } {
    this.places.push(place);
    return { value: v, hits: [] };
  }
  stopsInside(): boolean {
    return false;
  }
  keep(): () => void {
    return () => undefined;
  }
  isKept(): boolean {
    return false;
  }
  withhold(): () => void {
    return () => undefined;
  }
  withoutWithheld<T>(value: T): T {
    return value;
  }
}

/** A frozen prefix exposing the given Xinu tools; `sha256` is what session identity keys on. */
export function fakePrefix(toolNames: string[], over: Partial<Prefix> = {}): Prefix {
  const block = (text: string): Prefix['system'][number] => ({ text });
  return {
    tools: toolNames.map((name) => ({
      name,
      description: `the ${name} tool`,
      parameters: { type: 'object' },
    })),
    system: [block('You are Xinu.'), block(''), block(''), block('')],
    sha256: 'prefix-sha',
    tokens: {
      owner: 0,
      identity: 0,
      tools: 0,
      spaces: 0,
      harness: 0,
      memory: 0,
      skills: 0,
      connectors: 0,
    },
    ...over,
  };
}

/** A `SessionSpec` as the worker builds one, over the given executor, prefix tools, history and chain. */
export function fakeSpec(o: {
  tools: ToolExecutor;
  toolNames: string[];
  history?: Entry[];
  chain?: ModelRef[];
  prefix?: Prefix;
  over?: Partial<SessionSpec>;
}): SessionSpec {
  return {
    threadId: 'th-1',
    sessionId: 'sess-1',
    bot: 'assistant',
    space: 'home',
    prefix: o.prefix ?? fakePrefix(o.toolNames),
    history: o.history ?? [],
    chain: o.chain ?? [{ provider: 'anthropic', model: 'claude-sonnet-5-6' }],
    tools: o.tools,
    ...o.over,
  };
}

/** A `TurnInput` as the worker passes one; `taken` flips true when the runtime marks the input read. */
export function fakeTurnInput(o: {
  ctx: RunContext;
  input?: Entry[];
  volatile?: readonly Part[];
  attended?: boolean;
}): { input: TurnInput; taken: () => boolean; looked: () => number } {
  let taken = false;
  let looked = 0;
  const input: TurnInput = {
    runId: o.ctx.run.id,
    volatile: o.volatile ?? [],
    input: o.input ?? [userEntry(part('owner', { type: 'text', text: 'hello' }, HOME))],
    attended: o.attended ?? o.ctx.run.attended,
    run: o.ctx,
    look: () => (looked += 1),
    take: () => (taken = true),
  };
  return { input, taken: () => taken, looked: () => looked };
}

/** Collects the events of one `send`, returning them once the turn ends. */
export async function drain(gen: AsyncIterable<unknown>): Promise<unknown[]> {
  const out: unknown[] = [];
  for await (const e of gen) out.push(e);
  return out;
}

export type { ErrorCode };
