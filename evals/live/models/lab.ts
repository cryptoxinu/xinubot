import type { TestContext } from 'node:test';
import { systemClock } from '../../../daemon/src/clock.ts';
import { XinuError } from '../../../daemon/src/errors.ts';
import type { Host } from '../../../daemon/src/host.ts';
import { idMaker } from '../../../daemon/src/ids.ts';
import { modelsModule } from '../../../daemon/src/models/module.ts';
import { NO_PRICE, PriceBook } from '../../../daemon/src/models/prices.ts';
import { OWN_ADDRESS } from '../../../daemon/src/models/profiles.ts';
import type {
  AttemptGate,
  ConfiguredModel,
  ConfiguredProvider,
  ModelEvent,
  ModelInfo,
  ModelRef,
  ModelRequest,
  Wire,
} from '../../../daemon/src/models/types.ts';
import type { Clock } from '../../../daemon/src/ports.ts';
import { type RouteHandler, type RouteInput, routes } from '../../../daemon/src/routes.ts';
import { openEyes } from '../../../daemon/test/support/open-eyes.ts';
import { signed } from '../../../daemon/test/support/engine-start.ts';
import { fakeModule, fakeStart } from '../../../daemon/test/support/fake-start.ts';
import { NO_LABELS } from '../../../daemon/test/support/temp-store.ts';
import type { Ledger } from './ledger.ts';

export type Role = 'background' | 'main' | 'writing';
export const ROLES: readonly Role[] = ['background', 'main', 'writing'];

/** One provider to try. The key is not in it. */
export interface ProviderSpec {
  slug: string;
  wire: Wire;
  baseUrl?: string;
  auth?: 'api_key' | 'none';
  /** For a server whose catalogue gives no limits. */
  models?: ConfiguredModel[];
  /** Dollars for a million tokens, in and out, where the catalogue has no price. Zero for a server of your own. */
  prices?: Record<string, [input: number, output: number]>;
  /** In place of the models that the suggested provider entry names. */
  roles?: Partial<Record<Role, string>>;
}

/** The highest and the middle ratio of tokens to bytes, and the time to the first text. */
export interface Measured {
  ratios: number[];
  firstTextMs: number[];
  abortMs: number[];
}

export interface LiveLab {
  spec: ProviderSpec & { baseUrl: string };
  key: string | null;
  host: Host;
  ledger: Ledger;
  clock: Clock;
  models: ModelInfo[];
  roles: Partial<Record<Role, ModelInfo>>;
  measured: Measured;
  /** The most tokens for a byte that this model was seen to count; null before its first answer. */
  ratio(model: string): number | null;
  /** Requests that left through the product's client. */
  sent: number;
  /** The profile with the real key. */
  profile: string;
  /** A reference to the same provider with a key that nobody gave out. */
  strange(model: string): ModelRef;
  request(o: Partial<ModelRequest>): ModelRequest;
  stream(o: Partial<ModelRequest>, signal?: AbortSignal): AsyncIterable<ModelEvent>;
  picture(png: Buffer): Promise<string>;
  /** Waits until a provider that asked for a pause is ready again; false when that takes too long. */
  rested(): Promise<boolean>;
}

const LONGEST_REST_MS = 90_000;

/**
 * The product's own store and model layer, with the real clock, in a folder that is gone afterwards. `t` closes it.
 * Tests hand over a clock, because their provider keeps its cache by it.
 */
export async function liveLab(
  t: Pick<TestContext, 'after'>,
  o: { spec: ProviderSpec; key: string | null; ledger: Ledger },
): Promise<LiveLab> {
  const { key, ledger } = o;
  const baseUrl = o.spec.baseUrl ?? OWN_ADDRESS[o.spec.wire];
  if (baseUrl === undefined) throw new XinuError('invalid_argument', `${o.spec.slug} needs a base address`);
  const spec = { ...o.spec, baseUrl };
  const { slug } = spec;
  const clock = systemClock;
  const newId = idMaker(clock);
  const [own, strange] = [newId('acc'), newId('acc')];
  const keys = new Map([
    [`provider.${slug}.${own}`, key ?? ''],
    [`provider.${slug}.${strange}`, `invented-${'0'.repeat(32)}`],
  ]);
  const f = fakeStart(t as TestContext);
  const stand = fakeModule('stand-ins', {
    wire(h) {
      // The picture of the probe is drawn by the probe itself and small enough to go as it is.
      h.provide('pictures', openEyes(h));
      h.provide('secretSource', {
        get: (name) => {
          const value = keys.get(name) ?? '';
          return value === ''
            ? Promise.reject(new XinuError('provider_auth', `there is no key for ${slug}`))
            : Promise.resolve(value);
        },
      });
    },
  });
  const daemon = await f.start([stand, modelsModule()], { clock });
  const { host, store } = f;
  if (host === null || store === null) throw new XinuError('conflict', 'the daemon did not start');
  const provider: ConfiguredProvider = {
    ...{ slug, wire: spec.wire, baseUrl, auth: spec.auth ?? 'api_key', models: spec.models ?? [] },
  };
  const profile = (id: string, paused: 0 | 1): void => {
    store.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
           VALUES (?, 'personal', 'provider', 'A key', 'ok', ?, 1, 1, 1, ?, ?)`,
        )
        .run([id, paused, JSON.stringify({ provider }), clock.now()]),
    );
  };
  profile(own, 0);
  const book = new PriceBook(() => store, clock);
  store.tx((tx) => {
    for (const [model, [input, output]] of Object.entries(spec.prices ?? {})) {
      const micro = { input: Math.round(input * 1_000_000), output: Math.round(output * 1_000_000) };
      const free = input === 0 ? { cached: 0, write: 0 } : {};
      book.put(tx, {
        ...{ ...NO_PRICE, ...micro, ...free, provider: slug, model },
        ...{ source: 'owner', validFrom: clock.now() },
      });
    }
  });
  if ((await daemon.need('models')) !== 'ready')
    throw new XinuError('conflict', 'the model layer did not start');

  // The product's own way to a first entry: it reads the catalogue and names a model for each role (rule 29).
  const route = routes.get('GET /models') as RouteHandler<
    RouteInput<null, { provider: string; spaces: string }>,
    { models: ModelInfo[]; suggested: { entry: { models: { model: string; role?: string }[] } }[] }
  >;
  const q = { params: {}, query: { provider: slug, spaces: 'personal' }, body: null };
  const caller = { deviceId: 'dev_1', kind: 'mac', epoch: 1 } as const;
  const prepared = await route.prepare?.(q, caller);
  const { models, suggested } = store.tx((tx) => route.handle(tx, q, caller, prepared)).response;
  const named = new Map(suggested[0]?.entry.models.map((m) => [m.role, m.model]));
  const wanted: Record<Role, string | undefined> = {
    background: spec.roles?.background ?? named.get('background'),
    main: spec.roles?.main ?? named.get('primary'),
    writing: spec.roles?.writing ?? named.get('writing'),
  };
  const roles: LiveLab['roles'] = {};
  for (const role of ROLES) {
    const found = models.find((m) => m.model === wanted[role]);
    if (found !== undefined) roles[role] = found;
    else if (spec.roles?.[role] !== undefined)
      throw new XinuError('not_found', `${slug} does not list the model ${spec.roles[role]} for ${role}`);
  }
  // An entry allows the models that it names. A probe may ask for any that the provider lists.
  const entry = {
    ...{ slug, kind: 'model', dataClasses: ['public'], trains: 'unknown' },
    models: models.map((m) => ({ model: m.model, role: 'fallback' })),
  };
  store.tx((tx) => {
    signed(tx, { kind: 'provider_entry', key: `personal/${slug}`, value: entry, at: clock.now() });
  });
  profile(strange, 1);

  const under = new Map<string, { bytes: number; model: string }>();
  const highest = new Map<string, number>();
  const measured: Measured = { ratios: [], firstTextMs: [], abortMs: [] };
  const attempts: AttemptGate = {
    // Charge up to one token per UTF-8 byte of the serialized request, including all framing.
    // The price book adds the image allowance and the full reply limit separately.
    frameBytes: 8192,
    ratio: () => 1,
    before(a) {
      const ticket = ledger.reserve(a.worstCaseMicro);
      under.set(ticket, { bytes: a.requestBytes, model: a.ref.model });
      lab.sent += 1;
      return Promise.resolve(ticket);
    },
    after(ticket, r) {
      // It was handed back, so nothing left.
      if (r === null) lab.sent -= 1;
      ledger.settle(ticket, r?.costMicro ?? 0, r?.assumedFreeMicro, r?.estimated);
      const { bytes: size, model } = under.get(ticket) ?? { bytes: 0, model: '' };
      const all = r === null ? 0 : r.usage.input + r.usage.cachedRead + r.usage.cacheWrite;
      if (size > 0 && all > 0) {
        measured.ratios.push(all / size);
        highest.set(model, Math.max(highest.get(model) ?? 0, all / size));
      }
      return Promise.resolve();
    },
  };
  const lab: LiveLab = {
    ...{ spec, key, host, ledger, clock, models, roles, measured, sent: 0, profile: own },
    ratio: (model) => highest.get(model) ?? null,
    strange(model) {
      // Paused until now, so that the first profile stays the good one.
      store.tx((tx) => tx.prepare('UPDATE accounts SET paused = 0 WHERE id = ?').run([strange]));
      return { provider: slug, model, profile: strange };
    },
    request: (r) => ({
      ...{ threadId: 'thr_lab', chain: [], tools: [], system: [], messages: [], attempts },
      policy: { spaces: ['personal'], dataClass: 'public', private: false, health: false },
      ...{ maxOutputTokens: 1_000, cacheTtl: 'short' },
      ...r,
    }),
    stream: (r, signal = new AbortController().signal) =>
      host.port('modelClient').stream(lab.request(r), signal),
    async picture(png) {
      async function* once(): AsyncGenerator<Buffer> {
        yield await Promise.resolve(png);
      }
      const o = { mediaType: 'image/png', origin: 'owner', labels: NO_LABELS, maxBytes: 100_000 } as const;
      return (await host.port('blobs').put(once(), o)).sha256;
    },
    async rested() {
      const state = host
        .port('modelControl')
        .profiles()
        .find((p) => p.profile === own);
      if (state === undefined || state.until === undefined || state.state === 'ok') return true;
      const wait = state.until - clock.now();
      if (wait > LONGEST_REST_MS) return false;
      if (wait > 0) await new Promise<void>((done) => clock.setTimer(wait + 50, done));
      return true;
    },
  };
  return lab;
}
