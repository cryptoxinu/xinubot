import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import normalDay from '../../../evals/prices/normal-day.json' with { type: 'json' };
import { epochOf } from '../../src/engine/rows.ts';
import type { DaemonModule, Host, Running } from '../../src/host.ts';
import { idMaker } from '../../src/ids.ts';
import { type ModelsOptions, modelsModule } from '../../src/models/module.ts';
import { PriceBook, type PriceSet, NO_PRICE } from '../../src/models/prices.ts';
import type {
  AttemptGate,
  ConfiguredProvider,
  ContextPolicy,
  ModelEvent,
  ModelRef,
  ModelRequest,
  Wire,
} from '../../src/models/types.ts';
import type { VendorList } from '../../src/models/vendor-list.ts';
import type { AdapterLoader } from '../../src/models/wire.ts';
import { XinuError } from '../../src/errors.ts';
import { type RouteHandler, routes } from '../../src/routes.ts';
import { DevAuditSink } from './dev-audit.ts';
import { ownerOf } from './engine-start.ts';
import type { FakeClock } from './fake-clock.ts';
import { type FakeStart, fakeModule, fakeStart } from './fake-start.ts';
import { openEyes } from './open-eyes.ts';
import { quickStore } from './quick-store.ts';
import { type Script, ScriptedProvider } from './scripted-provider/script.ts';
import { type WireServer, wireServer } from './scripted-provider/wire-server.ts';
import { putItem, signItem } from './signer.ts';
import { fake } from './temp-store.ts';
import { STANDS_FOR_VENDORS } from './stands-for-vendors.ts';

export const WIRES: readonly Wire[] = ['anthropic', 'openai', 'google', 'openai_compatible'];
const NO_VENDORS: VendorList = { vendors: [] };
const PUBLIC: ContextPolicy = { spaces: ['personal'], dataClass: 'personal', private: false, health: false };

/** Waits for work that crosses a real socket; the fake clock does not move. */
export async function until(what: string, done: () => boolean, ms = 15_000): Promise<void> {
  const limit = performance.now() + ms;
  while (!done()) {
    if (performance.now() > limit) assert.fail(`waited in vain for ${what}`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}
/** The same for what has to be asked for. It waits for each answer: a question in every turn of the loop floods a daemon. */
export async function untilTold(what: string, isSo: () => Promise<boolean>, ms = 15_000): Promise<void> {
  const limit = performance.now() + ms;
  while (!(await isSo())) {
    if (performance.now() > limit) assert.fail(`waited in vain for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

type Before = Parameters<AttemptGate['before']>[0];
type After = Parameters<AttemptGate['after']>[1];
export class GateLog implements AttemptGate {
  readonly before_: Before[] = [];
  readonly after_: { ticket: string; r: After }[] = [];
  readonly ratios = new Map<string, number>();
  /** Runs inside `before`. */
  onBefore: (a: Before) => void | Promise<void> = () => undefined;
  ratio = (ref: ModelRef): number | null => this.ratios.get(ref.model) ?? null;
  before = async (a: Before): Promise<string> => {
    await this.onBefore(a);
    this.before_.push(a);
    return `ticket ${this.before_.length}`;
  };
  /** Runs inside `after`; what it throws is a settlement that failed. */
  onAfter: (ticket: string, r: After) => void | Promise<void> = () => undefined;
  after = async (ticket: string, r: After): Promise<void> => {
    await this.onAfter(ticket, r);
    this.after_.push({ ticket, r });
  };
  /** Every ticket that was given out was settled once. */
  check(): void {
    const given = this.before_.map((_, i) => `ticket ${i + 1}`);
    assert.deepEqual(this.after_.map((a) => a.ticket).sort(), given.sort());
  }
}

export interface Lab {
  f: FakeStart;
  host: Host;
  daemon: Running;
  clock: FakeClock;
  server: WireServer;
  script: ScriptedProvider;
  audit: DevAuditSink;
  gate: GateLog;
  secrets: Map<string, string>;
  /** Runs before a key is given out. */
  beforeKey: (name: string) => void | Promise<void>;
  /** Adds a sign-in and its key; gives its id. */
  profile(
    slug: string,
    wire: Wire,
    o?: Partial<ConfiguredProvider> & { key?: string; paused?: boolean },
  ): string;
  key(profile: string): string;
  allow(space: string, provider: string, o?: Partial<Entry>): void;
  price(provider: string, model: string, set: Partial<PriceSet>): void;
  /** Begins the module and waits until this many catalogues were read. */
  ready(catalogues?: number): Promise<void>;
  request(o: Partial<ModelRequest>): ModelRequest;
  stream(o: Partial<ModelRequest>, signal?: AbortSignal): AsyncIterable<ModelEvent>;
  ask(o: Partial<ModelRequest>, signal?: AbortSignal): Promise<ModelEvent[]>;
  route(id: Parameters<typeof routes.get>[0], q: JsonObject): Promise<JsonObject>;
}
interface Entry {
  /** Which profiles the space may use. In a space that needs it said, all that were added so far. */
  profiles: Record<string, boolean>;
  dataClasses: string[];
  /** All that the script knows, unless others are named. */
  models: string[];
  trains: string;
  /** The day the owner read the terms. */
  checkedAt?: string;
  /** The socket of a model on this Mac. */
  socket?: string;
  signed: boolean;
  kind: string;
  /** When it was signed. */
  at: number;
}

const micro = (dollars: number): number => Math.round(dollars * 1_000_000);
/** The prices of the three classes in the repository's list. */
export function dayPrice(model: string): Partial<PriceSet> {
  const c = normalDay.classes[model as keyof typeof normalDay.classes];
  return {
    ...{
      input: micro(c.input),
      cached: micro(c.cachedRead),
      write: micro(c.cacheWrite),
      output: micro(c.output),
    },
  };
}
export const user = (text: string): ModelRequest['messages'][number] => ({
  ...{ role: 'user', content: [{ type: 'text', text }] },
});

/** The daemon with its real store and model layer, and a scripted provider on loopback behind it. */
export async function modelLab(
  t: TestContext,
  script: Script,
  o: {
    provider?: Partial<Record<Wire, string>>;
    list?: VendorList;
    wires?: readonly Wire[];
    load?: AdapterLoader;
    withoutAudit?: true;
    /** Undefined: the server is what it is, a port of this Mac. Else it stands for one of a vendor. */
    vendorHere?: ModelsOptions['vendorHere'];
    modules?: DaemonModule[];
  } = {},
): Promise<Lab> {
  const f = fakeStart(t, { open: quickStore });
  const played = new ScriptedProvider(script, f.clock);
  const names = Object.fromEntries(WIRES.map((w) => [w, 'fake'])) as Record<Wire, string>;
  const server = await wireServer(t, {
    script: played,
    clock: f.clock,
    provider: { ...names, ...o.provider },
  });
  const audit = new DevAuditSink();
  const secrets = new Map<string, string>();
  const stand = fakeModule('stand-ins', {
    wire(h) {
      h.provide('secretSource', {
        get: async (name) => {
          await lab.beforeKey(name);
          const key = secrets.get(name);
          return key === undefined
            ? Promise.reject(new XinuError('provider_auth', `there is no key named ${name}`))
            : key;
        },
      });
      if (o.withoutAudit !== true) h.provide('audit', audit);
      h.provide('pictures', openEyes(h));
    },
  });
  const models = modelsModule({
    list: o.list ?? NO_VENDORS,
    ...('vendorHere' in o ? {} : STANDS_FOR_VENDORS),
    ...(o.load === undefined ? {} : { load: o.load }),
    ...(o.wires === undefined ? {} : { wires: o.wires }),
  });
  const daemon = await f.start([stand, models, ...(o.modules ?? [])]);
  const { host, store, clock } = f;
  assert.ok(host !== null && store !== null);
  const newId = idMaker(clock);
  const gate = new GateLog();
  const keyOf = new Map<string, string>();
  const slugOf = new Map<string, string>();
  let seed = 100;
  const lab: Lab = {
    ...{ f, host, daemon, clock, server, script: played, audit, gate, secrets },
    beforeKey: () => undefined,
    key: (profile) => keyOf.get(profile) ?? '',
    profile(slug, wire, { key, paused = false, ...config } = {}) {
      const id = newId('acc');
      const value = key ?? fake('key-', 40, seed++);
      keyOf.set(id, value);
      slugOf.set(id, slug);
      if (config.auth !== 'none') secrets.set(`provider.${slug}.${id}`, value);
      const at = config.socket === undefined ? { baseUrl: server.baseUrl(wire) } : {};
      const provider = { slug, wire, ...at, ...config };
      store.tx((tx) =>
        tx
          .prepare(
            `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
             VALUES (?, 'personal', 'provider', 'A key', 'ok', ?, 1, 1, 1, ?, ?)`,
          )
          .run([id, paused ? 1 : 0, JSON.stringify({ provider }), clock.now()]),
      );
      return id;
    },
    allow(space, slug, e = {}) {
      const {
        signed = true,
        kind = 'model',
        trains = 'no',
        at = clock.now(),
        dataClasses = ['public', 'personal', 'work'],
        models = script.models.map((m) => m.model),
        checkedAt,
        socket,
        profiles = Object.fromEntries([...slugOf].filter(([, s]) => s === slug).map(([id]) => [id, true])),
      } = e;
      store.tx((tx) => {
        const value: JsonObject = {
          ...{ slug, kind, dataClasses, trains, profiles },
          models: models.map((model) => ({ model, role: 'primary' })),
          ...(checkedAt === undefined ? {} : { checkedAt }),
          ...(socket === undefined ? {} : { socket }),
        };
        const item = { kind: 'provider_entry', key: `${space}/${slug}`, value, at };
        const signature = signed ? signItem(ownerOf(tx), { ...item, epoch: epochOf(tx) }) : null;
        putItem(tx, { ...item, signature });
      });
    },
    price(provider, model, set) {
      const book = new PriceBook(() => store, clock);
      store.tx((tx) =>
        book.put(tx, { ...NO_PRICE, ...set, provider, model, source: 'owner', validFrom: clock.now() }),
      );
    },
    async ready(catalogues = keyOf.size) {
      assert.equal(await daemon.need('models'), 'ready');
      await until(
        'the catalogues',
        () => f.lines.filter((l) => l.includes('models.catalogue')).length >= catalogues,
      );
    },
    request: (r) => ({
      ...{ threadId: 'thr_lab', chain: [], policy: PUBLIC, tools: [], system: [], messages: [user('hello')] },
      ...{ maxOutputTokens: 1000, cacheTtl: 'short', attempts: gate },
      ...r,
    }),
    stream: (r, signal = new AbortController().signal) =>
      host.port('modelClient').stream(lab.request(r), signal),
    async ask(r, signal) {
      const events: ModelEvent[] = [];
      for await (const e of lab.stream(r, signal)) events.push(e);
      return events;
    },
    async route(id, given) {
      // Where the gateway puts it.
      const read = id.startsWith('GET ');
      const q = { params: {}, query: read ? given : {}, body: read ? null : given };
      const h = routes.get(id) as RouteHandler<unknown, JsonObject> | undefined;
      assert.ok(h !== undefined, id);
      const c = { deviceId: 'dev_1', kind: 'mac', epoch: 1 } as const;
      const prepared = await h.prepare?.(q, c);
      return store.tx((tx) => h.handle(tx, q, c, prepared)).response;
    },
  };
  return lab;
}

/** The text of an answer, put together. */
export const textOf = (events: ModelEvent[]): string =>
  events.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
export const errorOf = (events: ModelEvent[]): Extract<ModelEvent, { type: 'error' }> | undefined =>
  events.find((e) => e.type === 'error');
export const refOf = (events: ModelEvent[]): ModelRef | undefined =>
  events.find((e) => e.type === 'stop')?.ref;
