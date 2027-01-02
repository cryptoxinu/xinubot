import { withDeadline } from '../clock.ts';
import { XinuError } from '../errors.ts';
import { sentence } from '../host.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import { type Breakers, profileKey } from './breakers.ts';
import { familyOf } from './families.ts';
import type { Health } from './health.ts';
import { type FoundModel, type StatedPrice, fetchCatalogue } from './listing.ts';
import { NO_PRICE, OLD_MS, type PriceBook, type PriceSet } from './prices.ts';
import { planDoors } from './plan-door.ts';
import { isRefusedInPlan } from './plan-refusals.ts';
import type { PolicyFilter } from './policy-filter.ts';
import type { EndpointProfile, Profile, Profiles } from './profiles.ts';
import type { ConfiguredModel, ModelEntry, ModelInfo } from './types.ts';
import {
  type Strength,
  type VendorList,
  ageOfLimits,
  knownModels,
  makersAt,
  publishedPrices,
  vendorAt,
} from './vendor-list.ts';

const FETCH_MS = 10_000;
/** After a failure; the last wait repeats. */
const RETRY_MS = [1, 5, 30].map((m) => m * 60_000);
/** A good list is read again so that a retired model is noticed without a restart. */
const AGAIN_MS = 24 * 60 * 60_000;
const NOT_SOONER_MS = 60_000;
/** A model that the provider denied is asked for again after this when its catalogue cannot be read either. */
const DENIED_MS = 15 * 60_000;

export type Lookup =
  { state: 'ok'; entry: ModelEntry } | { state: 'retired'; detail: string } | { state: 'unknown' };

/** The provider said that it has no such model. One object for each time it did. */
export interface Denial {
  at: number;
}

/** A cautious limit when a plan or proxy lists the model without its limits. Its entry says so. */
const ASSUMED_CONTEXT = 128_000;
/** The same for the longest answer, by the class of the model: low, as an answer that is cut costs more than a short one. */
const ASSUMED_OUTPUT: Readonly<Record<Strength, number>> = {
  ...{ small: 8_000, middle: 16_000, strong: 16_000, top: 16_000 },
};
type Offered = ConfiguredModel & Pick<ModelInfo, 'assumed' | 'notInPlan'>;
/** What the owner's settings name; for a plan what its program says, once it has said something. */
function configured(p: Profile, list: VendorList): Offered[] {
  const said = p.kind === 'plan_login' ? (planDoors.get(p.runtime)?.models(p.profile) ?? []) : [];
  // Google must name its models. ChatGPT can start with the built-in list while the first refresh is pending.
  if (said.length === 0) return p.kind === 'plan_login' && p.runtime === 'antigravity' ? [] : p.models;
  return said.map(({ id, efforts, takesImages, contextTokens, maxOutputTokens, notInPlan }) => {
    const known = p.models.find((m) => m.id === id);
    const [context, output] = [
      contextTokens ?? known?.contextTokens,
      maxOutputTokens ?? known?.maxOutputTokens,
    ];
    const assumed = [
      ...(context === undefined ? (['contextTokens'] as const) : []),
      ...(output === undefined ? (['maxOutputTokens'] as const) : []),
    ];
    return {
      ...{ id, efforts },
      contextTokens: context ?? ASSUMED_CONTEXT,
      maxOutputTokens: output ?? ASSUMED_OUTPUT[familyOf(vendorAt(list, p), id)?.strength ?? 'middle'],
      ...(assumed.length === 0 ? {} : { assumed }),
      ...(notInPlan === undefined ? {} : { notInPlan }),
      capabilities: [
        ...(takesImages ? (['images'] as const) : []),
        ...(efforts.length > 0 ? (['reasoning'] as const) : []),
        ...(known?.capabilities ?? []).filter((c) => c !== 'images' && c !== 'reasoning'),
      ],
    };
  });
}

/**
 * What a request for one picture is held to: some words and one picture go in, and what is held for the answer is more
 * than a picture of the size takes that is asked for here.
 */
const MAKER: Pick<ModelEntry, 'contextTokens' | 'maxOutputTokens' | 'capabilities'> = {
  ...{ contextTokens: 32_000, maxOutputTokens: 2_500, capabilities: ['images'] },
};

interface Listed {
  models: Map<string, FoundModel>;
  at: number;
}

/** The list of a profile is told apart from the profile: an answer proves nothing about it. */
const listOf = (p: Profile): string => `${profileKey(p)}#catalogue`;
const unlisted = (p: Profile, id: string): string =>
  `${p.provider} no longer lists ${id}. Nothing was put in its place.`;
const toSet = (p: StatedPrice): PriceSet => {
  const micro = (d: number | null): number | null => (d === null ? null : Math.round(d * 1_000_000));
  return {
    ...NO_PRICE,
    ...{
      input: micro(p.input),
      cached: micro(p.cachedRead),
      write: micro(p.cacheWrite),
      output: micro(p.output),
    },
  };
};

interface CatalogueOptions {
  clock: Clock;
  store: () => Store;
  log: () => Logger;
  profiles: Profiles;
  breakers: Breakers;
  prices: PriceBook;
  health: Health;
  list: VendorList;
  filter: Pick<PolicyFilter, 'outdated'>;
  key: (p: EndpointProfile) => Promise<string | null>;
  /** Its list was read with the key that it has now. */
  onRead?: (p: EndpointProfile) => void;
}

export class Catalogue {
  readonly #o: CatalogueOptions;
  readonly #listed = new Map<string, Listed>();
  readonly #running = new Map<string, Promise<void>>();
  readonly #timers = new Map<string, { cancel(): void }>();
  readonly #failures = new Map<string, number>();
  /** The key, by its number, with which each was last asked for its list. */
  readonly #asked = new Map<string, number>();
  /** Models that a provider said it does not have, by profile. */
  readonly #denied = new Map<string, Map<string, Denial>>();
  #signal: AbortSignal = AbortSignal.abort();

  constructor(o: CatalogueOptions) {
    this.#o = o;
  }

  /** Begins to fetch all catalogues, side by side, and returns at once. */
  begin(signal: AbortSignal): void {
    this.#signal = signal;
    signal.addEventListener('abort', () => this.#timers.forEach((t) => t.cancel()), { once: true });
    const { profiles, faults } = this.#o.profiles.read();
    for (const f of faults) this.#o.health.set(f.profile, 'misconfigured', f.why);
    for (const p of profiles) if (!p.paused) this.soon(p);
  }

  /** The provider says it has no such model. It is passed over until a list read after this has it. */
  deny(p: Profile, model: string): void {
    const key = profileKey(p);
    const { clock, health } = this.#o;
    const denied = this.#denied.get(key) ?? new Map<string, Denial>();
    this.#denied.set(key, denied.set(model, { at: clock.now() }));
    health.set(`${key}/${model}`, 'retired', `${p.provider} says it has no model ${model}.`);
    const age = clock.now() - (this.#listed.get(key)?.at ?? 0);
    if (age >= NOT_SOONER_MS) this.soon(p);
    else this.#later(p, NOT_SOONER_MS - age);
  }

  denial(p: Profile, model: string): Denial | null {
    return this.#denied.get(profileKey(p))?.get(model) ?? null;
  }

  /** The model answered, so what was said against it before that request began does not hold. */
  confirm(p: Profile, model: string, before: Denial | null): void {
    if (before === null || this.denial(p, model) !== before) return;
    this.#denied.get(profileKey(p))?.delete(model);
    this.#o.health.set(`${profileKey(p)}/${model}`, 'ok', '');
  }

  #later(p: Profile, ms: number): void {
    const key = profileKey(p);
    this.#timers.get(key)?.cancel();
    if (!this.#signal.aborted)
      this.#timers.set(
        key,
        this.#o.clock.setTimer(ms, () => this.#again(p)),
      );
  }

  /** Whether nobody has asked for its list yet with the key that it has now. */
  isNew(p: Profile): boolean {
    const key = profileKey(p);
    return p.kind === 'endpoint' && !this.#listed.has(key) && this.#asked.get(key) !== p.binding;
  }

  /** Fetches when no list was read yet. */
  want(p: Profile): void {
    if (!this.#listed.has(profileKey(p))) this.soon(p);
  }

  /** Fetches in the background; a list that is a minute old is new enough. */
  soon(p: Profile): void {
    const at = this.#listed.get(profileKey(p))?.at;
    if (this.#signal.aborted || (at !== undefined && this.#o.clock.now() - at < NOT_SOONER_MS)) return;
    this.refresh(p).catch(() => undefined); // it has told the health list
  }

  refresh(p: Profile): Promise<void> {
    // The models of a plan stand in the owner's settings. There is no address to ask.
    if (p.kind === 'plan_login') return Promise.resolve();
    const key = profileKey(p);
    let run = this.#running.get(key);
    if (run === undefined) {
      run = this.#fetch(p).finally(() => this.#running.delete(key));
      this.#running.set(key, run);
    }
    return run;
  }

  /** A sign-in has a new key. `found`: the list that it opened just now; without it the list is read again. */
  renewed(profile: string, found: FoundModel[] | null): void {
    const p = this.#o.profiles.read().profiles.find((x) => x.profile === profile);
    if (p === undefined || p.kind === 'plan_login') return;
    if (found === null) {
      if (!p.paused) this.refresh(p).catch(() => undefined); // it has told the health list
      return;
    }
    this.#timers.get(profileKey(p))?.cancel();
    this.#asked.set(profileKey(p), p.binding);
    this.#took(p, found, this.#o.clock.now());
  }

  /** What this key opens. Nothing of it is kept, and the health list is not told. */
  async look(p: EndpointProfile, key: string): Promise<FoundModel[]> {
    const abort = new AbortController();
    try {
      return await this.#read(p, Promise.resolve(key), AbortSignal.any([abort.signal, this.#signal]));
    } finally {
      abort.abort();
    }
  }

  #read(p: EndpointProfile, key: Promise<string | null>, signal: AbortSignal): Promise<FoundModel[]> {
    const { clock } = this.#o;
    const work = (async () => fetchCatalogue(p, await key, signal, clock.now()))();
    const late = (): XinuError => new XinuError('timeout', 'its catalogue took longer than 10 seconds');
    return withDeadline(clock, FETCH_MS, work, late);
  }

  async #fetch(p: EndpointProfile): Promise<void> {
    const key = profileKey(p);
    const { clock, health } = this.#o;
    const began = clock.now();
    this.#timers.get(key)?.cancel();
    this.#asked.set(key, p.binding);
    this.#publish(p);
    const abort = new AbortController();
    const stop = (): void => abort.abort();
    this.#signal.addEventListener('abort', stop, { once: true });
    try {
      const found = await this.#read(p, this.#o.key(p), abort.signal);
      // Meanwhile another key was handed over, which opened a list of its own.
      if (this.#asked.get(key) === p.binding) this.#took(p, found, began);
    } catch (e) {
      const n = this.#failures.get(key) ?? 0;
      this.#failures.set(key, n + 1);
      if (!this.#signal.aborted) this.#review(p);
      if (!this.#signal.aborted) {
        const lost = e instanceof XinuError && e.code === 'provider_auth';
        const [component, state] = lost
          ? ([key, 'sign_in_lost'] as const)
          : ([listOf(p), 'unverified'] as const);
        health.set(component, state, `The catalogue was not read: ${sentence(e)}.`);
      }
      this.#later(p, RETRY_MS[Math.min(n, RETRY_MS.length - 1)] ?? AGAIN_MS);
      throw e;
    } finally {
      stop();
      this.#signal.removeEventListener('abort', stop);
    }
  }

  /** `began`: when it was asked for. */
  #took(p: EndpointProfile, found: FoundModel[], began: number): void {
    const key = profileKey(p);
    const { clock, health, breakers } = this.#o;
    this.#listed.set(key, { models: new Map(found.map((m) => [m.id, m])), at: clock.now() });
    this.#failures.delete(key);
    this.#o.onRead?.(p);
    this.#o
      .log()
      .info('models.catalogue', { provider: p.provider, profile: p.profile, models: found.length });
    const denied = this.#denied.get(key) ?? new Map<string, Denial>();
    for (const [model, { at }] of denied) {
      if (at >= began) continue;
      denied.delete(model);
      if (this.#lists(p, model) === true) health.set(`${key}/${model}`, 'ok', '');
    }
    this.#state(p, found);
    this.#review(p);
    // A list that can be read ends no limit and no refused sign-in of the requests.
    if (breakers.clean(p)) health.set(key, 'ok', '');
    health.set(listOf(p), 'ok', '');
    this.#later(p, denied.size > 0 ? NOT_SOONER_MS : AGAIN_MS);
  }

  #again(before: Profile): void {
    const { profiles } = this.#o.profiles.read();
    const p = profiles.find((x) => x.profile === before.profile);
    if (p !== undefined && !p.paused) this.refresh(p).catch(() => undefined);
  }

  /** Tells the owner what has not been looked at for long. It runs with each fetch, so once a day at least. */
  #review(p: EndpointProfile): void {
    const { clock, health, list, filter } = this.#o;
    const tell = (component: string, words: string | null): void =>
      health.set(component, words === null ? 'ok' : 'outdated', words ?? '');
    tell(`${p.provider}#limits`, ageOfLimits(list, p, clock.now()));
    tell(`${p.provider}#prices`, this.#ageOfPrices(p.provider));
    for (const { key, old } of filter.outdated(clock.now()))
      tell(
        `${key}#entry`,
        old
          ? 'This provider was allowed more than a year ago. See whether its terms still say the same.'
          : null,
      );
  }

  /** Which prices of a provider's models nobody has seen for long, wherever they came from. */
  #ageOfPrices(provider: string): string | null {
    const { clock, prices, profiles } = this.#o;
    const own = profiles.read().profiles.filter((p) => p.provider === provider);
    const ids = own.flatMap((p) => [
      ...p.models.map((m) => m.id),
      ...(this.#listed.get(profileKey(p))?.models.keys() ?? []),
    ]);
    const old = [...new Set(ids)].flatMap((model) => {
      const seen = prices.lastSeen({ provider, model });
      return seen === null || clock.now() - seen.at <= OLD_MS ? [] : [{ model, ...seen }];
    });
    const words = (list: typeof old, more: string): string[] => {
      if (list.length === 0) return [];
      const named = list.slice(0, 3).map((x) => x.model);
      const names = list.length > 3 ? `${named.join(', ')} and ${list.length - 3} more` : named.join(', ');
      const day = new Date(Math.min(...list.map((x) => x.at))).toISOString().slice(0, 10);
      return [`The price of ${names} was last seen on ${day}${more}.`];
    };
    const said = [
      ...words(
        old.filter((x) => !x.expired),
        '',
      ),
      ...words(
        old.filter((x) => x.expired),
        ' and is not used any more. Confirm it or enter your own',
      ),
    ];
    return said.length === 0 ? null : said.join(' ');
  }

  /** The published prices of the vendor's own address. */
  #publish(p: EndpointProfile): void {
    const rows = publishedPrices(this.#o.list, p);
    if (rows.length === 0) return;
    this.#o.store().tx((t) => {
      for (const { model, validFrom, checkedAt, set } of rows)
        this.#o.prices.put(t, {
          ...{ ...set, provider: p.provider, model, source: 'catalogue', validFrom },
          ...{ endpoint: p.baseUrl, checkedAt },
        });
    });
  }

  /** The prices that the catalogue states, and the configured models that it does not list. */
  #state(p: EndpointProfile, found: FoundModel[]): void {
    const priced = found.filter((m) => m.price !== undefined);
    if (priced.length > 0) {
      this.#o.store().tx((t) => {
        for (const { id, price } of priced)
          if (price !== undefined)
            this.#o.prices.put(t, {
              ...toSet(price),
              ...{ provider: p.provider, model: id, source: 'catalogue', validFrom: this.#o.clock.now() },
              endpoint: p.baseUrl,
            });
      });
    }
    for (const { id } of p.models) {
      const { state } = this.lookup(p, id);
      if (state === 'retired') this.#o.health.set(`${profileKey(p)}/${id}`, 'retired', unlisted(p, id));
      else this.#o.health.set(`${profileKey(p)}/${id}`, 'ok', '');
    }
  }

  /** Whether the fetched catalogue has the model, its dated form included; null while none was fetched. */
  #lists(p: Profile, id: string): boolean | null {
    const models = this.#listed.get(profileKey(p))?.models;
    if (models === undefined) return null;
    return models.has(id) || this.#dated(models, id) !== undefined;
  }

  #dated(models: Map<string, FoundModel>, id: string): FoundModel | undefined {
    return [...models.values()].find(
      (m) => m.id.startsWith(`${id}-`) && /^\d{8}$/.test(m.id.slice(id.length + 1)),
    );
  }

  lookup(p: Profile, id: string): Lookup {
    const makes = makersAt(this.#o.list, p).some((m) => m.id === id);
    // Not every list of a vendor has its models for pictures. One that is gone says so when it is asked.
    const listed = makes ? null : this.#lists(p, id);
    if (listed === false) return { state: 'retired', detail: unlisted(p, id) };
    const denied = this.denial(p, id);
    if (denied !== null && this.#o.clock.now() - denied.at < DENIED_MS)
      return { state: 'retired', detail: `${p.provider} says it has no model ${id}.` };
    const entry = makes ? this.#maker(p, id) : this.#entry(p, id, listed === true);
    return entry === null ? { state: 'unknown' } : { state: 'ok', entry };
  }

  #maker(p: Profile, id: string): ModelEntry {
    return {
      ...{ provider: p.provider, model: id, ...MAKER, efforts: [], verified: true, structured: false },
      priced: this.#o.prices.priced({ provider: p.provider, model: id }),
      makes: 'pictures',
    };
  }

  /** From the owner's settings first, then the provider's catalogue, then the published list. */
  #entry(p: Profile, id: string, verified: boolean): ModelEntry | null {
    const set = configured(p, this.#o.list).find((m) => m.id === id);
    const models = this.#listed.get(profileKey(p))?.models;
    const found = models?.get(id) ?? (models === undefined ? undefined : this.#dated(models, id));
    const plan = p.kind === 'plan_login';
    const known = plan
      ? undefined
      : knownModels(this.#o.list, p, this.#o.clock.now()).find(
          (m) => m.id === id || id.replace(/-\d{8}$/, '') === m.id,
        );
    if (set === undefined && known === undefined && found?.usable !== true) return null;
    const context = set?.contextTokens ?? found?.contextTokens ?? known?.contextTokens;
    const output = set?.maxOutputTokens ?? found?.maxOutputTokens ?? known?.maxOutputTokens;
    // Some proxies return only an id. Never import a vendor's prices or capabilities at another address.
    const proxy = !plan && p.wire === 'anthropic' && vendorAt(this.#o.list, p) === undefined;
    if ((context === undefined || output === undefined) && !(proxy && verified)) return null;
    const contextTokens = context ?? ASSUMED_CONTEXT;
    const maxOutputTokens = output ?? ASSUMED_OUTPUT.small;
    const assumed = set?.assumed ?? [
      ...(context === undefined ? (['contextTokens'] as const) : []),
      ...(output === undefined ? (['maxOutputTokens'] as const) : []),
    ];
    const capabilities = set?.capabilities ?? found?.capabilities ?? known?.capabilities ?? [];
    const efforts = capabilities.includes('reasoning')
      ? (set?.efforts ?? found?.efforts ?? known?.efforts ?? ['low', 'medium', 'high'])
      : [];
    const minTokens = known?.cacheMinTokens ?? 1024;
    const { store, clock } = this.#o;
    const isRefused =
      set?.notInPlan === true ||
      (plan &&
        store().readTx((r) => isRefusedInPlan(r, { profile: p.profile, model: id, now: clock.now() })));
    const explicit = !plan && p.wire === 'anthropic';
    return {
      ...{ provider: p.provider, model: id, contextTokens, maxOutputTokens, capabilities, efforts, verified },
      ...(assumed.length === 0 ? {} : { assumed }),
      ...(isRefused ? { notInPlan: true as const } : {}),
      // A plan is paid already: its turns are counted and cost nothing more.
      priced: plan || this.#o.prices.priced({ provider: p.provider, model: id }),
      structured: found?.structured ?? (!plan && p.wire !== 'openai_compatible'),
      ...(capabilities.includes('cache')
        ? { cache: { kind: explicit ? 'explicit' : 'automatic', maxMarks: explicit ? 4 : 0, minTokens } }
        : {}),
    };
  }

  /** Every model that one of the profiles offers, once. */
  models(): ModelInfo[] {
    const all = new Map<string, ModelInfo>();
    for (const p of this.#o.profiles.read().profiles)
      for (const m of p.paused ? [] : this.modelsOf(p)) {
        const key = JSON.stringify([m.provider, m.model]);
        if (!all.has(key)) all.set(key, m);
      }
    return [...all.values()];
  }

  /** What one profile offers. */
  modelsOf(p: Profile): ModelInfo[] {
    const listed = this.#listed.get(profileKey(p))?.models;
    // Until its own list could be read, the one that ships says what the vendor offers.
    const { clock, list } = this.#o;
    const shipped = p.kind === 'plan_login' ? [] : knownModels(list, p, clock.now()).map((m) => m.id);
    const ids = new Set([...configured(p, list).map((m) => m.id), ...(listed?.keys() ?? shipped)]);
    return [...ids].flatMap((id): ModelInfo[] => {
      const found = this.lookup(p, id);
      if (found.state !== 'ok' || found.entry.makes !== undefined) return [];
      const { provider, model, contextTokens, maxOutputTokens, capabilities, priced, efforts } = found.entry;
      const { assumed, notInPlan } = found.entry;
      return [
        {
          ...{ provider, model, contextTokens, maxOutputTokens, capabilities, priced, efforts },
          ...(assumed === undefined ? {} : { assumed }),
          ...(notInPlan === undefined ? {} : { notInPlan }),
        },
      ];
    });
  }
}
