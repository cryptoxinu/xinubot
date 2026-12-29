import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import type { TestContext } from 'node:test';
import type { JsonObject, MessageBlock, OwnerBody } from '@xinu/proto';
import type { DaemonModule, Host } from '../../src/host.ts';
import type { RunWorker } from '../../src/engine/types.ts';
import { loadAdapter } from '../../src/models/adapters/index.ts';
import { modelsModule } from '../../src/models/module.ts';
import { NO_PRICE, PriceBook, type PriceSet } from '../../src/models/prices.ts';
import type { ModelRequest, Wire } from '../../src/models/types.ts';
import type { AdapterLoader } from '../../src/models/wire.ts';
import { Contexts, type StoredStep } from '../../src/runtime/context.ts';
import { type Entry, plainText } from '../../src/runtime/history.ts';
import type { Pictures } from '../../src/pictures/types.ts';
import { agentLoopModule } from '../../src/runtime/module.ts';
import { type Session, Sessions } from '../../src/runtime/session.ts';
import { type RouteHandler, routes } from '../../src/routes.ts';
import type { BlobStore } from '../../src/store/index.ts';
import { readJson } from '../../src/tools/stored.ts';
import type { LabelStore, Tool } from '../../src/tools/types.ts';
import { type EngineOptions, type EngineTest, engineStart, queueRun, rest, signed } from './engine-start.ts';
import { FakePolicy } from './fake-policy.ts';
import { fakeModule } from './fake-start.ts';
import { dayPrice } from './model-lab.ts';
import { type WireServer, wireServer } from './scripted-provider/wire-server.ts';
import { DEVICE } from './temp-store.ts';
import { openEyes } from './open-eyes.ts';
import { inProcess } from './scripted-provider/in-process.ts';
import {
  type ScriptEvent,
  type ScriptModel,
  ScriptedProvider,
  type Seen,
  type Turn,
} from './scripted-provider/script.ts';
import { STANDS_FOR_VENDORS } from './stands-for-vendors.ts';

// No test of the loop pulls the plug, and waiting for the disk is three quarters of their time.
fs.fsyncSync = () => undefined;
syncBuiltinESMExports();

/** The provider and the models of nearly every test. */
export const MAIN: ScriptModel = {
  ...{ provider: 'fake', model: 'main', contextTokens: 200_000, maxOutputTokens: 16_000 },
  capabilities: ['cache', 'reasoning', 'images'],
};
export const BACKGROUND: ScriptModel = { ...MAIN, model: 'background' };

export const says = (text: string, more: ScriptEvent[] = []): Turn => ({
  events: [...more, { text }, { stop: 'end' }],
});
export const calls = (...c: { name: string; args: JsonObject }[]): Turn => ({
  events: [...c.map((tool_call) => ({ tool_call })), { stop: 'tool_calls' }],
});

const SETTLE_MS = 60_000;
/** Nothing listens there: it only tells one provider from another. */
const PORT = 1_001;

/** What the daemon asks about an answer is no request of the test. */
export const asksJudge = ({ messages }: ModelRequest): boolean =>
  messages.some((m) => m.content.some((b) => b.type === 'text' && b.text.includes('</answer>')));

/** The id of the n-th sign-in at a provider; the first is the one in use when none is named. */
export const profileOf = (slug: string, n = 0): string =>
  `acc_${`${slug}${'ABC'[n] ?? 'Z'}`.toUpperCase().padStart(26, '0')}`;

type Role = 'primary' | 'background' | 'writing';
export interface LoopTest extends EngineTest {
  policy: FakePolicy;
  script: ScriptedProvider;
  labels: LabelStore;
  h: Host;
  /** The provider of `loopback`. */
  server: WireServer | null;
  /** What went to the model layer, whether or not a provider got it. */
  asked: ModelRequest[];
  deltas: { threadId: string; messageId: string; blockIndex: number; text: string }[];
  /** The messages whose live text was taken back. */
  restarted: string[];
  /** Sets which providers may see a space, and the role of each model. */
  allow(space: string, provider: string, models: Partial<Record<string, Role | null>>, o?: JsonObject): void;
  price(provider: string, model: string, set?: Partial<PriceSet>): void;
  /** Sends a message and waits until its run rests: it ended, or it waits for the owner. */
  ask(threadId: string, text: string): Promise<string>;
  /** Like `ask`, with blocks that were pasted or attached. */
  sendBlocks(threadId: string, blocks: MessageBlock[]): Promise<string>;
  /** A run that nobody watches, with its task; waits until it rests. */
  unattended(threadId: string, task: string): Promise<string>;
  settled(runId: string): Promise<void>;
  /** The model steps of a run, or of all runs of a thread. */
  modelSteps(id: string): Promise<(StoredStep & { id: string; status: string })[]>;
  messages(threadId: string): { id: string; role: string; text: string; runId: string | null }[];
  sessions(threadId: string): Record<string, unknown>[];
  /** The session in force, and the conversation as the next run would load it. */
  context(threadId: string): Promise<{ session: Session; history: Entry[] }>;
  route(
    id: Parameters<typeof routes.get>[0],
    params: Record<string, string>,
    body?: JsonObject,
    more?: { query?: JsonObject; signed?: OwnerBody },
  ): Promise<JsonObject>;
}

export interface LoopOptions extends EngineOptions {
  /** Answers by what is asked, before the list of turns does. */
  answer?: (seen: Seen) => Turn | undefined;
  models?: ScriptModel[];
  tools?: Tool[];
  /** The first provider is a server on loopback, reached with the adapter that ships. */
  loopback?: true;
  wire_?: Wire;
  modules?: DaemonModule[];
  extend?: (h: Host) => void;
  /** What is other than eyes that see everything. `null`: a module of the test reads pictures, or none does. */
  pictures?: Partial<Pictures> | null;
  /** How many sign-ins a provider has, when it is not one. */
  signIns?: Record<string, number>;
  /** The names of the limits that the sign-ins of every provider draw on, one for each. */
  allowances?: string[];
}

/** The real store, engine, model layer and agent loop, with a scripted provider and, unless given, a policy that asks. */
export async function loopLab(t: TestContext, turns: Turn[], o: LoopOptions = {}): Promise<LoopTest> {
  const models = o.models ?? [MAIN, BACKGROUND];
  let x: EngineTest | null = null;
  const test = (): LoopTest => {
    if (x === null) throw new Error('not started yet');
    return x as LoopTest;
  };
  const policy = new FakePolicy(() => test().gate);
  const clock = {
    now: () => test().clock.now(),
    elapsed: () => test().clock.elapsed(),
    setTimer: (ms: number, fn: () => void) => test().clock.setTimer(ms, fn),
  };
  const script = new ScriptedProvider(
    { models, turns, ...(o.answer === undefined ? {} : { answer: o.answer }) },
    clock,
  );
  const providers = [...new Set(models.map((m) => m.provider))];
  const wire = o.wire_ ?? 'openai_compatible';
  const server =
    o.loopback === true
      ? await wireServer(t, { script, clock, provider: { [wire]: providers[0] ?? '' } })
      : null;
  const deltas: LoopTest['deltas'] = [];
  const restarted: string[] = [];
  const asked: ModelRequest[] = [];
  let worker: RunWorker | null = null;
  const stand = fakeModule('stand-ins-of-the-loop', {
    core: true,
    wire(h) {
      if (o.policy === undefined) h.provide('policy', policy);
      h.provide('secretSource', { get: (name) => Promise.resolve(`key of ${name}`) });
      h.provide('deltas', {
        push: (d) => void deltas.push(d),
        restart: (d) => void restarted.push(d.messageId),
        house: () => undefined,
        call: () => undefined,
        lookScreen: () => undefined,
      });
      if (o.pictures !== null) h.provide('pictures', openEyes(h, o.pictures));
      o.extend?.(h);
    },
  });
  const loop = agentLoopModule();
  const caught: DaemonModule = {
    ...loop,
    wire(h) {
      // The engine of these tests asks one worker, which passes a run on to this one.
      loop.wire(
        new Proxy(h, {
          get(target, k) {
            if (k === 'provide')
              return (port: never, v: never) => {
                if (port === 'worker') worker = v;
                else target.provide(port, v);
              };
            const v = Reflect.get(target, k, target) as unknown;
            return typeof v === 'function' ? (v.bind(target) as unknown) : v;
          },
        }),
      );
      h.extend('modelClient', (c) => {
        const stream = c.stream.bind(c);
        c.stream = (req, signal) => {
          if (!asksJudge(req)) asked.push(req);
          return stream(req, signal);
        };
      });
      h.extend('toolRegistry', (r) => {
        for (const tool of o.tools ?? []) r.register(tool);
      });
    },
  };
  // One loader for each provider: the port says which one is meant.
  const loaders = new Map(
    providers.map((p, i) => [String(PORT + i), inProcess({ script, clock, provider: p })] as const),
  );
  const load: AdapterLoader = async (wire) => {
    const adapters = new Map(
      await Promise.all([...loaders].map(async ([p, l]) => [p, await l(wire)] as const)),
    );
    return {
      stream: (call) => {
        const adapter = adapters.get(new URL(call.baseUrl).port);
        if (adapter === undefined) throw new Error(`no provider at ${call.baseUrl}`);
        return adapter.stream(call);
      },
      models: () => Promise.reject(new Error('there is no catalogue here')),
    };
  };
  const vendors = modelsModule({
    ...STANDS_FOR_VENDORS,
    list: { vendors: [] },
    load: server === null ? load : loadAdapter,
  });
  x = await engineStart(t, {
    ...o,
    more: [stand, vendors, caught, ...(o.modules ?? []), ...(o.more ?? [])],
    prepare: (tx) => {
      for (const [i, slug] of providers.entries()) {
        const own = models.filter((m) => m.provider === slug);
        const provider = {
          ...{
            slug,
            wire,
            baseUrl: server?.baseUrl(wire) ?? `http://127.0.0.1:${PORT + i}/v1`,
          },
          models: own.map((m) => ({
            ...{ id: m.model, contextTokens: m.contextTokens, maxOutputTokens: m.maxOutputTokens ?? 16_000 },
            ...{ capabilities: m.capabilities, efforts: [] },
          })),
        };
        for (let n = 0; n < (o.signIns?.[slug] ?? 1); n++)
          tx.prepare(
            `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
             VALUES (?, 'personal', 'provider', 'A key', 'ok', 0, 1, 1, 1, ?, 0)`,
          ).run([
            profileOf(slug, n),
            JSON.stringify({ provider: { ...provider, allowance: o.allowances?.[n] } }),
          ]);
      }
      o.prepare?.(tx);
    },
  });
  const y = x as LoopTest;
  Object.assign(y, { policy, script, asked, deltas, restarted, server });
  Object.defineProperty(y, 'h', { get: () => y.f.host });
  Object.defineProperty(y, 'labels', { get: () => y.h.port('labels') });
  const abandon = y.f.abandon.bind(y.f);
  y.f.abandon = () => {
    abandon();
    y.clock.forget();
  };
  // Also what the old process set while it went down.
  const again = y.start.bind(y);
  y.start = () => {
    y.clock.forget();
    return again();
  };
  y.worker.usual = (ctx) => {
    if (worker === null) throw new Error('no worker');
    return worker.execute(ctx);
  };
  y.allow = (space, slug, roles, more = {}) =>
    y.tx((tx) => {
      const key = `${space}/${slug}`;
      const entries = Object.entries(roles).map(([model, role]) => ({
        model,
        ...(role == null ? {} : { role }),
      }));
      const value = {
        ...{
          slug,
          kind: 'model',
          dataClasses: ['public', 'personal', 'work'],
          trains: 'no',
          models: entries,
          profiles: Object.fromEntries(
            Array.from({ length: o.signIns?.[slug] ?? 1 }, (_, i) => [profileOf(slug, i), true]),
          ),
        },
        ...more,
      };
      signed(tx, { kind: 'provider_entry', key, value, at: y.clock.now() });
    });
  y.price = (provider, model, set = dayPrice(model)) => {
    const book = new PriceBook(() => y.store, y.clock);
    y.tx((tx) =>
      book.put(tx, { ...NO_PRICE, ...set, provider, model, source: 'owner', validFrom: y.clock.now() }),
    );
  };
  for (const slug of providers) {
    const own = models.filter((m) => m.provider === slug);
    const roles: Partial<Record<string, Role | null>> = {};
    for (const m of own)
      roles[m.model] =
        m.model === 'main'
          ? 'primary'
          : m.model === 'background'
            ? 'background'
            : m.model === 'strong'
              ? 'writing'
              : null;
    y.allow('work', slug, roles);
    for (const m of own) y.price(slug, m.model, dayPrice(m.model));
  }
  for (const limit of ['run', 'day', 'month', 'unattended_day', 'unattended_month']) y.limit(limit, 100);
  y.settled = async (runId) => {
    // Longer than `until` waits: on a busy Mac a run of ten steps took more than its ten seconds.
    const began = performance.now();
    while (['queued', 'running'].includes(y.run(runId).state)) {
      if (performance.now() - began > SETTLE_MS) throw new Error(`the run ${runId} does not come to rest`);
      await new Promise((resolve) => setImmediate(resolve));
    }
    await rest(3);
  };
  y.ask = async (threadId, text) => {
    const id = y.say(threadId, text);
    await y.settled(id);
    return id;
  };
  let sent = 0;
  y.sendBlocks = async (threadId, blocks) => {
    const clientOpId = `sent-${++sent}`;
    const { runId } = y.tx((tx) => tx.acceptOwnerMessage({ deviceId: DEVICE, clientOpId, threadId, blocks }));
    y.e.notify(threadId);
    await y.settled(runId);
    return runId;
  };
  y.unattended = async (thread, task) => {
    const id = queueRun(y, { thread });
    const blocks = [{ type: 'text' as const, text: task }];
    const about = { role: 'system', source: 'automation', origin: 'system' } as const;
    y.tx((tx) => tx.putMessage({ ...about, threadId: thread, runId: id, blocks }));
    y.e.notify(thread);
    await y.settled(id);
    return id;
  };
  y.modelSteps = async (id) => {
    const rows = y.store.readTx((r) =>
      r
        .prepare(
          `SELECT s.id, s.status, s.result_blob FROM steps s JOIN runs r ON r.id = s.run_id
           WHERE (s.run_id = ?1 OR r.thread_id = ?1) AND s.kind = 'model' AND s.result_blob IS NOT NULL ORDER BY s.id`,
        )
        .all([id]),
    );
    return Promise.all(
      rows.map(async (s) => ({
        ...(await readJson<StoredStep>(y.h.port('blobs'), String(s['result_blob']))),
        ...{ id: String(s['id']), status: String(s['status']) },
      })),
    );
  };
  y.messages = (threadId) =>
    y.store.readTx((r) =>
      r
        .prepare('SELECT id, role, blocks, run_id FROM messages WHERE thread_id = ? ORDER BY n')
        .all([threadId])
        .map((m) => ({
          ...{ id: String(m['id']), role: String(m['role']), runId: m['run_id'] as string | null },
          text: (JSON.parse(String(m['blocks'])) as { text?: string }[]).map((b) => b.text ?? '').join('|'),
        })),
    );
  y.sessions = (threadId) =>
    y.store.readTx((r) =>
      r.prepare('SELECT * FROM sessions WHERE thread_id = ? ORDER BY session_no').all([threadId]),
    );
  y.context = async (threadId) => {
    const store = (): typeof y.store => y.store;
    const blobs = (): BlobStore => y.h.port('blobs');
    const nobody = (): never => {
      throw new Error('this one only reads');
    };
    const parts = { clock: y.clock, log: () => y.f.log, store, blobs, sources: nobody, harness: '' };
    const session = await new Sessions(parts).current(threadId);
    if (session === null) throw new Error('no session yet');
    return { session, history: await new Contexts(y.clock, store, blobs).load(session, '') };
  };
  y.route = async (id, params, body = {}, { query = {}, signed } = {}) => {
    const handler = routes.get(id) as RouteHandler<unknown, JsonObject> | undefined;
    if (handler === undefined) throw new Error(`nobody mounted ${id}`);
    const by = { deviceId: DEVICE, kind: 'mac', epoch: 1 } as const;
    const c = signed === undefined ? by : { ...by, signed };
    const q = { params, body, query };
    const prepared = await handler.prepare?.(q, c);
    const { response } = y.tx((tx) => handler.handle(tx, q, c, prepared));
    await handler.after?.(response, c);
    return response;
  };
  return y;
}

/** The words of an entry, whatever stands between them. */
export const wordsOf = (e: Entry | null): string => plainText(e?.parts.map((p) => p.block) ?? []);

/** The size of a request as the estimate counts it. */
export const requestTokens = (s: Seen | undefined): number =>
  [...(s?.head ?? []), ...(s?.blocks ?? [])].reduce((n, b) => n + Buffer.byteLength(b.body), 0) / 3.5;
/** Everything among the messages of a request, as one text. */
export const textOf = (s: Seen | undefined): string =>
  s?.blocks.map((b) => b.text ?? b.body).join('\n') ?? '';

/** A text of exactly so many tokens of the estimate, made of short lines that say where they stand. */
export function filler(tokens: number, mark = 'line'): string {
  const bytes = Math.floor(tokens * 3.5);
  let text = '';
  for (let i = 0; text.length < bytes; i++) text += `${mark} ${i} of a long text.\n`;
  return text.slice(0, bytes);
}
