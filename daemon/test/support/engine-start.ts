import type { TestContext } from 'node:test';
import type { ActionState, Json, JsonObject, TextTarget } from '@xinu/proto';
import { Engine } from '../../src/engine/engine.ts';
import {
  type Action,
  type EffectSpec,
  type NewAction,
  type Run,
  type RunContext,
  type RunOutcome,
  engineModule,
  registerEffect,
} from '../../src/engine/module.ts';
import { epochOf, findRun, readAction, runsWhere } from '../../src/engine/rows.ts';
import type { HostProbe, HostSample } from '../../src/engine/types.ts';
import type { DaemonModule, Host, ModuleEntry, Running } from '../../src/host.ts';
import { hostRule } from '../../src/policy/host-view.ts';
import { noteSigned } from '../../src/policy/signed-items.ts';
import type { OpenedStore, Tx } from '../../src/store/index.ts';
import type { DataDir } from '../../src/store/datadir.ts';
import { Counting } from './counting.ts';
import { DevAuditSink } from './dev-audit.ts';
import type { FakeClock } from './fake-clock.ts';
import { FakeGate, decision } from './fake-gate.ts';
import { type FakeStart, fakeModule, fakeStart } from './fake-start.ts';
import { quiet } from './outside.ts';
import { quickStore } from './quick-store.ts';
import { ScriptedWorker } from './scripted-worker.ts';
import { type Signer, enrol, newSigner, putItem, signItem, signLimit } from './signer.ts';
import { CARD, DEVICE, NO_LABELS, typed } from './temp-store.ts';

export const GB = 1024 ** 3;
const decoder = new TextDecoder();
export const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

/** The effects of the tests: a send by a run, a send from a card, and a write that may cost something. */
export function fixtureEffects(
  service: Pick<Counting, 'effect' | 'look'>,
  now: () => number,
  o: { cost?: () => number; precheck?: (a: Action) => Promise<void>; timeoutMs?: number } = {},
): EffectSpec[] {
  const common = {
    tool: 'fixture',
    timeoutMs: o.timeoutMs ?? 20_000,
    run: (_: Action, key: string, signal: AbortSignal, payload: Uint8Array) =>
      service.effect(key, decoder.decode(payload), now(), signal),
    lookup: (a: Action) => service.look(a.id),
    precheck: (a: Action) => o.precheck?.(a) ?? Promise.resolve(),
  };
  return [
    { ...common, operation: 'send', by: 'run', send: true },
    { ...common, operation: 'card_send', by: 'engine', send: true },
    { ...common, operation: 'write', by: 'run', costMicro: () => o.cost?.() ?? 0 },
  ];
}

export interface EngineTest {
  f: FakeStart;
  dir: DataDir;
  clock: FakeClock;
  gate: FakeGate;
  audit: DevAuditSink;
  worker: ScriptedWorker;
  service: Counting;
  host: HostSample;
  /** Answers what the host has free: `host`, unless the test says otherwise. */
  sample: HostProbe['sample'];
  cost: number;
  precheck: ((a: Action) => Promise<void>) | null;
  /** The account that the sends go through. */
  account: string;
  daemon: Running;
  e: Engine;
  tx<T>(fn: (t: Tx) => T): T;
  thread(): string;
  /** The thread that the run of a helper works in. */
  childThread(tx: Tx, of: string): string;
  readonly store: OpenedStore;
  /** Accepts a message as L02 does; one that stops a run cancels it. */
  say(threadId: string, text: string): string;
  run(id: string): Run;
  action(id: string): Action;
  state(id: string): ActionState;
  /** An action for the run at work in `ctx`, not stored yet. */
  draft(ctx: { run: Run }, o?: Partial<NewAction> & { text?: string; to?: string }): NewAction;
  send(ctx: RunContext, id: string): Promise<Action>;
  approve(id: string, o?: { despite?: string[] }): void;
  cards(kind: string): { state: string; body: JsonObject; actionId: string | null; runId: string | null }[];
  events(type: string): JsonObject[];
  limit(key: string, dollars: number): void;
  /** Stops without a word, as a crash does, and starts a new daemon on the same folder. */
  crash(): Promise<void>;
  start(): Promise<void>;
}

/** Real time, only for what hangs. */
const SOON_MS = 60_000;

/** Waits, without a timer, until something is so. */
export async function until(what: string, fn: () => boolean, most = 10_000): Promise<void> {
  const began = performance.now();
  while (!fn()) {
    if (performance.now() - began > most) throw new Error(`it never happened: ${what}`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}
/**
 * Lets time go on in small steps until something is so. The steps are not counted: how many it takes depends on what works
 * outside the thread meanwhile.
 */
export async function soon(
  x: Pick<EngineTest, 'f' | 'clock'>,
  what: string,
  fn: () => boolean,
  step = 100,
): Promise<void> {
  const began = performance.now();
  while (!fn()) {
    if (performance.now() - began > SOON_MS)
      throw new Error(`it never happened: ${what} ${x.f.lines.slice(-6).join('')}`);
    await x.clock.advance(step);
  }
}

/** Lets everything end that needs no timer, the reading of files too: however long a slow disk takes for one. */
export const rest = (turns = 12): Promise<void> => quiet(turns, true);

/** Lets `fn` call the step `reconcile` of the next start. */
export function aroundReconcile(x: EngineTest, fn: (reconcile: () => void) => void): void {
  const proto = Object.getPrototypeOf(x.e) as { reconcile: (this: unknown) => void };
  const { reconcile } = proto;
  proto.reconcile = function (this: unknown) {
    proto.reconcile = reconcile;
    fn(() => reconcile.call(this));
  };
}

export interface EngineOptions {
  /** Registered in `wire` beside the fixtures. */
  wire?: (h: Host) => void;
  more?: (DaemonModule | ModuleEntry)[];
  /** The real policy engine, with its gate and its audit log, in place of the fakes. */
  policy?: (dir: DataDir) => DaemonModule;
  /** Before the first start, on the empty database of a start without the engine. */
  prepare?: (t: Tx) => void;
}

/** A daemon with the real store and engine, and with fakes for the policy, the agent loop and the outside. */
export async function engineStart(t: TestContext, o: EngineOptions = {}): Promise<EngineTest> {
  const f = fakeStart(t, { open: quickStore });
  const x = {
    ...{ f, dir: f.dir, clock: f.clock, audit: new DevAuditSink(), worker: new ScriptedWorker() },
    ...{
      service: new Counting(),
      host: { loadPerCore: 0, freeDiskBytes: 100 * GB },
      sample: () => Promise.resolve({ ...x.host }),
      cost: 0,
      precheck: null,
    },
    ...{ account: 'acc_0000000000000000000000TEST' },
  } as unknown as EngineTest;
  Object.defineProperty(x, 'store', { get: () => store() });
  const store = (): NonNullable<FakeStart['store']> => {
    if (f.store === null) throw new Error('not started');
    return f.store;
  };
  x.gate = new FakeGate(store);
  let processes = 0;
  const fakes = fakeModule('fakes', {
    core: true,
    wire(h) {
      const mine = ++processes;
      // What a process that is gone still asks for reaches nobody.
      if (o.policy === undefined) {
        h.provide('gate', {
          verifyAndConsume: (t, id) => x.gate.verifyAndConsume(t, id),
          requestApproval: (p) =>
            mine === processes
              ? x.gate.requestApproval(p)
              : Promise.reject(new Error('this process is gone')),
        });
        h.provide('audit', x.audit);
      }
      h.provide('worker', x.worker);
      h.provide('hostProbe', { sample: () => x.sample() });
      const o2 = { cost: () => x.cost, precheck: (a: Action) => x.precheck?.(a) ?? Promise.resolve() };
      for (const spec of fixtureEffects(x.service, () => f.clock.now(), o2)) registerEffect(spec);
      o.wire?.(h);
    },
  });
  const engine = engineModule({ folder: f.dir.root });
  const catching: DaemonModule = {
    ...engine,
    wire(h) {
      engine.wire(
        hostWith(h, (k, v) => {
          if (k === 'engine') x.e = v as unknown as Engine;
          h.provide(k, v);
        }),
      );
    },
  };
  const list = (): (DaemonModule | ModuleEntry)[] => [
    fakes,
    ...(o.policy === undefined ? [] : [{ module: o.policy(f.dir), whenPaused: true as const }]),
    { module: catching, whenPaused: true },
    ...(o.more ?? []),
  ];

  x.start = async () => {
    x.daemon = await f.start(list());
    await rest();
  };
  x.crash = async () => {
    // The old process is gone: nothing of it may write or call any more.
    x.e.stopping = true;
    x.e.queue.close();
    x.e.wakes.close();
    f.abandon();
    processes += 1;
    await rest();
    await x.start();
  };
  x.tx = (fn) => store().tx(fn);
  const newThread = (tx: Tx, privateTo: string | null): string => {
    const id = x.e.newId('thr');
    tx.prepare(
      `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, private_to, created_at)
       VALUES (?, 'primary', 'work', 'A thread', 1, ?, '[]', ?, ?)`,
    ).run([id, JSON.stringify(NO_LABELS), privateTo, f.clock.now()]);
    return id;
  };
  x.thread = () => x.tx((tx) => newThread(tx, null));
  x.childThread = (tx, of) => newThread(tx, of);
  let n = 0;
  x.say = (threadId, text) => {
    const blocks = typed(text);
    const stops = x.e.stopsRun(threadId, blocks);
    const { runId } = x.tx((tx) =>
      tx.acceptOwnerMessage({
        ...{ deviceId: DEVICE, clientOpId: `op${++n}-${f.clock.now()}`, threadId, blocks },
        ...(stops === null ? {} : { stops }),
      }),
    );
    if (stops === null) x.e.notify(threadId);
    else x.e.cancel(stops, 'stop_word');
    return runId;
  };
  x.run = (id) => {
    const run = store().readTx((r) => findRun(r, id));
    if (run === null) throw new Error('no such run');
    return run;
  };
  x.action = (id) => store().readTx((r) => readAction(r, id));
  x.state = (id) => x.action(id).state;
  x.draft = (ctx, { text = 'See you at noon', to = 'chat-1', ...more } = {}) => {
    const target: TextTarget = {
      ...{ channel: 'text', account: x.account, chat: to, participants: ['sam'] },
      ...{ membersDigest: 'm', attachments: [] },
    };
    const isWrite = more.operation === 'write';
    return {
      ...{ runId: ctx.run.id, stepId: 'stp_none', tool: 'fixture', operation: 'send', machine: 'host' },
      ...{ target: isWrite ? { path: to } : (target as unknown as JsonObject), payload: bytes(text) },
      ...{ facts: { subject: null, risks: [] }, labels: NO_LABELS, decision: decision('allow') },
      ...{ expiresAt: f.clock.now() + 60 * 60_000, binding: isWrite ? 0 : 1, epoch: store().head().epoch },
      ...(isWrite ? {} : { intentId: `msg:${ctx.run.id}` }),
      ...more,
    };
  };
  x.send = (ctx, id) =>
    ctx.effects.dispatch(id, (key, _, __, payload) =>
      x.service.effect(key, decoder.decode(payload), f.clock.now()),
    );
  x.approve = (id, { despite } = {}) => {
    const approval = x.e.newId('apr');
    if (despite !== undefined) x.gate.despite.set(id, despite);
    x.tx((tx) => {
      tx.prepare(
        `INSERT INTO approvals (id, action_id, decision, device_id, body, key_id, signature, expires_at, created_at)
         VALUES (?, ?, 'once', '${DEVICE}', '{}', 'k', 's', ?, ?)`,
      ).run([approval, id, f.clock.now() + 60 * 60_000, f.clock.now()]);
      x.e.states.approve(tx, id, `approval:${approval}`, null);
    });
    x.e.signals.decided(id);
  };
  x.cards = (kind) =>
    store().readTx((r) =>
      r
        .prepare('SELECT state, body, action_id, run_id FROM cards WHERE kind = ? ORDER BY id')
        .all([kind])
        .map((c) => ({
          ...{ state: String(c['state']), body: JSON.parse(String(c['body'])) as JsonObject },
          ...{ actionId: c['action_id'] as string | null, runId: c['run_id'] as string | null },
        })),
    );
  x.events = (type) =>
    store()
      .readEvents({ after: 0, limit: 100_000 })
      .filter((e) => e.type === type)
      .map((e) => e.payload as JsonObject);
  x.limit = (key, dollars) => {
    x.tx((tx) => {
      const value = { ceilingMicro: Math.round(dollars * 1_000_000) };
      const [at, epoch] = [f.clock.now(), epochOf(tx)];
      putItem(tx, {
        kind: 'limit',
        key,
        value,
        at,
        signature: signLimit(ownerOf(tx), { key, ...value, epoch, at }),
      });
    });
    x.e.signals.limitChanged();
  };

  await x.start();
  x.tx((tx) => {
    tx.prepare(
      `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
       VALUES (?, 'work', 'apple_messages', 'Messages', 'ok', 0, 1, 1, 1, '{}', ?)`,
    ).run([x.account, f.clock.now()]);
    o.prepare?.(tx);
  });
  return x;
}

/** The host, with another `provide`. */
function hostWith(h: Host, provide: Host['provide']): Host {
  return {
    ...{ clock: h.clock, log: h.log },
    get store() {
      return h.store;
    },
    provide,
    port: (k) => h.port(k),
    optional: (k) => h.optional(k),
    extend: (k, fn) => h.extend(k, fn),
    settled: (m) => h.settled(m),
    need: (m) => h.need(m),
    ready: (m) => h.ready(m),
    health: () => h.health(),
    without: () => h.without(),
    moduleOf: (w, k) => h.moduleOf(w, k),
  };
}

export const allRuns = (x: EngineTest): Run[] => x.f.store?.readTx((r) => runsWhere(r, '1')) ?? [];

/** A run whose worker has read its inputs and does what the test does, until `end`. */
export interface AtWork {
  ctx: RunContext;
  run: Run;
  /** Ends the worker and waits for what the engine makes of it. */
  end(o?: RunOutcome): Promise<Run>;
}

export async function atWork(
  x: EngineTest,
  start: () => unknown = () => x.say(x.thread(), 'Tell Sam that I am late'),
): Promise<AtWork> {
  const outcome = Promise.withResolvers<RunOutcome>();
  let ctx: RunContext | null = null;
  x.worker.next.push((c) => {
    ctx = c;
    c.commit((t) => void c.takeInputs(t));
    return outcome.promise;
  });
  start();
  await until('a run is at work', () => ctx !== null);
  const given = ctx as unknown as RunContext;
  return {
    ctx: given,
    run: given.run,
    async end(o = { state: 'succeeded' }) {
      outcome.resolve(o);
      await rest();
      return x.run(given.run.id);
    },
  };
}

/** An action of that run that may go out: allowed by the policy, or signed by the owner. */
export async function allowed(
  x: EngineTest,
  w: { ctx: RunContext },
  o: Parameters<EngineTest['draft']>[1] & { by?: 'policy' | 'owner' } = {},
): Promise<Action> {
  const { by = 'policy', ...draft } = o;
  const ask = by === 'owner' ? { decision: decision('ask') } : {};
  const a = await w.ctx.effects.propose(x.draft(w.ctx, { ...ask, ...draft }));
  if (by === 'owner') x.approve(a.id);
  else x.tx((t) => x.e.states.approve(t, a.id, 'policy', { run: w.ctx.run.generation }));
  return x.action(a.id);
}

/** A draft of that run on a card, and the send that its card proposes; the owner has not answered. */
export async function draftSend(
  x: EngineTest,
  ctx: { run: Run },
  o: Parameters<EngineTest['draft']>[1] = {},
): Promise<{ action: Action; draftId: string }> {
  const action = await x.e.effects.propose(
    x.draft(ctx, { operation: 'card_send', decision: decision('ask'), ...o }),
  );
  const draftId = x.e.newId('drf');
  x.tx((t) =>
    t
      .prepare(
        `INSERT INTO drafts (id, card_id, thread_id, run_id, intent_id, bot, space, channel, account_id, target, text_blob,
           with_signature, language, claims, voice, voice_version, voice_reason, exemplar_ids, model, model_revision,
           lint_version, lint, state, action_id, edited_at, rev, created_at)
         VALUES (?, '${CARD}', ?, ?, ?, 'primary', 'work', 'text', ?, '{}', 'b', 0, 'en', '[]', 'v', 1, 'r', '[]', 'm', '1', 1,
           '[]', 'open', ?, 0, 1, 0)`,
      )
      .run([draftId, ctx.run.threadId, ctx.run.id, action.intentId ?? '', x.account, action.id]),
  );
  return { action, draftId };
}

export function setPolicy(x: EngineTest, key: string, value: unknown): void {
  x.tx((t) => signed(t, { kind: 'thing_setting', key, value: value as Json, at: 0 }));
}
/** A policy item in force as the owner confirmed it: their signature on exactly this. A limit is signed by itself. */
/** `version`: of a thing that was signed before, more than that one had; else it is not the newer one. */
export function signed(
  t: Tx,
  item: { kind: string; key: string; value: Json; at: number; version?: number },
  by: Signer = ownerOf(t),
): void {
  const { kind, key, value, at } = item;
  const epoch = epochOf(t);
  const signature =
    kind === 'limit'
      ? signLimit(by, { key, ...(value as { ceilingMicro: number }), epoch, at })
      : // One that takes the place of another is newer than it, as when the owner signs again.
        signItem(by, { ...item, epoch, version: hostRule(t, kind, key)?.revision ?? 0 });
  putItem(t, { ...item, signature });
  noteSigned(t, item, JSON.parse(signature) as { body: string });
}

/** The device that signs what the owner sets, and that the database has enrolled. */
export const owner = newSigner('dev_00000000000000000000000000');
export function ownerOf(t: Tx): Signer {
  const there = t.prepare('SELECT 1 AS n FROM approval_keys WHERE key_id = ?').get([owner.keyId]);
  if (there === undefined) enrol(t, owner, { at: 0 });
  return owner;
}

/** The owner's phone, whose time zone days and months follow. The device that signed the limits stays. */
export function phone(x: { tx(work: (t: Tx) => void): void }, zone: string): void {
  x.tx((t) => {
    t.prepare("DELETE FROM devices WHERE kind = 'phone'").run();
    t.prepare(
      `INSERT INTO devices (id, name, kind, host_installed, state, sign_pub, sign_key_id, namespaces, capabilities,
         last_seen_at, time_zone, created_at) VALUES ('dev_00000000000000000000000001', 'p', 'phone', 0, 'enrolled', 'p', 'k',
         '[]', '[]', 1, ?, 1)`,
    ).run([zone]);
  });
}

interface NewRun {
  thread: string;
  parent?: string;
  automation?: string;
  attended?: boolean;
  source?: string;
  /** Of the thread; `work` if it is not said. */
  space?: string;
}
/** A run that no message of the owner made. */
export function queueRun(x: Pick<EngineTest, 'e' | 'tx' | 'clock'>, o: NewRun): string {
  const id = x.e.newId('run');
  x.tx((t) => {
    t.prepare(
      `INSERT INTO runs (id, root_id, parent_id, thread_id, bot, space, source, automation, occurrence_id, mode, attended,
         state, model, lane, budget_micro, spent_micro, generation, created_at)
       VALUES (?, ?, ?, ?, 'primary', ?, ?, ?, ?, 'ask', ?, 'queued', '', 'native', 0, 0, 0, ?)`,
    ).run([
      ...[
        id,
        o.parent ?? id,
        o.parent ?? null,
        o.thread,
        o.space ?? 'work',
        o.source ?? 'automation',
        o.automation ?? null,
      ],
      ...[o.automation === undefined ? null : `occ-${id}`, o.attended === true ? 1 : 0, x.clock.now()],
    ]);
    t.append({ type: 'run.state', threadId: o.thread, payload: { runId: id, state: 'queued' } });
  });
  return id;
}
