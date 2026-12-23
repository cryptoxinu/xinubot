import { withDeadline } from '../clock.ts';
import { XinuError } from '../errors.ts';
import { sentence } from '../host.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import { profileKey } from './breakers.ts';
import type { Health } from './health.ts';
import { type FoundModel, type StatedPrice, fetchCatalogue } from './listing.ts';
import { NO_PRICE, type PriceBook, type PriceSet } from './prices.ts';
import type { Profile, Profiles } from './profiles.ts';
import type { ModelEntry, ModelInfo } from './types.ts';
import { type VendorList, knownModels, publishedPrices } from './vendor-list.ts';

const FETCH_MS = 10_000;
/** After a failure; the last wait repeats. */
const RETRY_MS = [1, 5, 30].map((m) => m * 60_000);
/** A good list is read again so that a retired model is noticed without a restart. */
const AGAIN_MS = 24 * 60 * 60_000;
const NOT_SOONER_MS = 60_000;

export type Lookup = { state: 'ok'; entry: ModelEntry } | { state: 'retired' } | { state: 'unknown' };

interface Listed {
  models: Map<string, FoundModel>;
  at: number;
}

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
  prices: PriceBook;
  health: Health;
  list: VendorList;
  key: (p: Profile) => Promise<string | null>;
}

export class Catalogue {
  readonly #o: CatalogueOptions;
  readonly #listed = new Map<string, Listed>();
  readonly #running = new Map<string, Promise<void>>();
  readonly #timers = new Map<string, { cancel(): void }>();
  readonly #failures = new Map<string, number>();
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

  /** Fetches in the background; a list that is a minute old is new enough. */
  soon(p: Profile): void {
    const at = this.#listed.get(profileKey(p))?.at;
    if (this.#signal.aborted || (at !== undefined && this.#o.clock.now() - at < NOT_SOONER_MS)) return;
    this.refresh(p).catch(() => undefined); // it has told the health list
  }

  refresh(p: Profile): Promise<void> {
    const key = profileKey(p);
    let run = this.#running.get(key);
    if (run === undefined) {
      run = this.#fetch(p).finally(() => this.#running.delete(key));
      this.#running.set(key, run);
    }
    return run;
  }

  async #fetch(p: Profile): Promise<void> {
    const key = profileKey(p);
    const { clock, health } = this.#o;
    this.#timers.get(key)?.cancel();
    this.#publish(p);
    const abort = new AbortController();
    const stop = (): void => abort.abort();
    this.#signal.addEventListener('abort', stop, { once: true });
    const again = (ms: number): void => {
      if (!this.#signal.aborted)
        this.#timers.set(
          key,
          clock.setTimer(ms, () => this.#again(p)),
        );
    };
    try {
      const work = (async () => fetchCatalogue(p, await this.#o.key(p), abort.signal, clock.now()))();
      const found = await withDeadline(
        clock,
        FETCH_MS,
        work,
        () => new XinuError('timeout', 'its catalogue took longer than 10 seconds'),
      );
      this.#listed.set(key, { models: new Map(found.map((m) => [m.id, m])), at: clock.now() });
      this.#failures.delete(key);
      this.#o
        .log()
        .info('models.catalogue', { provider: p.provider, profile: p.profile, models: found.length });
      this.#state(p, found);
      health.set(key, 'ok', '');
      again(AGAIN_MS);
    } catch (e) {
      const n = this.#failures.get(key) ?? 0;
      this.#failures.set(key, n + 1);
      if (!this.#signal.aborted) {
        const lost = e instanceof XinuError && e.code === 'provider_auth';
        health.set(key, lost ? 'sign_in_lost' : 'unverified', `The catalogue was not read: ${sentence(e)}.`);
      }
      again(RETRY_MS[Math.min(n, RETRY_MS.length - 1)] ?? AGAIN_MS);
      throw e;
    } finally {
      stop();
      this.#signal.removeEventListener('abort', stop);
    }
  }

  #again(before: Profile): void {
    const { profiles } = this.#o.profiles.read();
    const p = profiles.find((x) => x.profile === before.profile);
    if (p !== undefined && !p.paused) this.refresh(p).catch(() => undefined);
  }

  /** The published prices of the vendor's own address. */
  #publish(p: Profile): void {
    const rows = publishedPrices(this.#o.list, p);
    if (rows.length === 0) return;
    this.#o.store().tx((t) => {
      for (const { model, validFrom, set } of rows)
        this.#o.prices.put(t, { ...set, provider: p.provider, model, source: 'catalogue', validFrom });
    });
  }

  /** The prices that the catalogue states, and the configured models that it does not list. */
  #state(p: Profile, found: FoundModel[]): void {
    const priced = found.filter((m) => m.price !== undefined);
    if (priced.length > 0) {
      this.#o.store().tx((t) => {
        for (const { id, price } of priced)
          if (price !== undefined)
            this.#o.prices.put(t, {
              ...toSet(price),
              ...{ provider: p.provider, model: id, source: 'catalogue', validFrom: this.#o.clock.now() },
            });
      });
    }
    for (const { id } of p.models) {
      if (this.#lists(p, id) === false) this.retired(p, id);
      else this.#o.health.set(`${profileKey(p)}/${id}`, 'ok', '');
    }
  }

  retired(p: Profile, model: string): void {
    const detail = `${p.provider} no longer lists ${model}. Nothing was put in its place.`;
    this.#o.health.set(`${profileKey(p)}/${model}`, 'retired', detail);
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
    const listed = this.#lists(p, id);
    if (listed === false) return { state: 'retired' };
    if (listed === null) this.soon(p);
    const entry = this.#entry(p, id, listed === true);
    return entry === null ? { state: 'unknown' } : { state: 'ok', entry };
  }

  /** From the owner's settings first, then the provider's catalogue, then the published list. */
  #entry(p: Profile, id: string, verified: boolean): ModelEntry | null {
    const set = p.models.find((m) => m.id === id);
    const models = this.#listed.get(profileKey(p))?.models;
    const found = models?.get(id) ?? (models === undefined ? undefined : this.#dated(models, id));
    const known = knownModels(this.#o.list, p).find((m) => m.id === id || id.replace(/-\d{8}$/, '') === m.id);
    if (set === undefined && known === undefined && found?.usable !== true) return null;
    const contextTokens = set?.contextTokens ?? found?.contextTokens ?? known?.contextTokens;
    const maxOutputTokens = set?.maxOutputTokens ?? found?.maxOutputTokens ?? known?.maxOutputTokens;
    if (contextTokens === undefined || maxOutputTokens === undefined) return null;
    const capabilities = set?.capabilities ?? found?.capabilities ?? known?.capabilities ?? [];
    const efforts = capabilities.includes('reasoning')
      ? (set?.efforts ?? found?.efforts ?? known?.efforts ?? ['low', 'medium', 'high'])
      : [];
    const minTokens = known?.cacheMinTokens ?? 1024;
    const explicit = p.wire === 'anthropic';
    return {
      ...{ provider: p.provider, model: id, contextTokens, maxOutputTokens, capabilities, efforts, verified },
      priced: this.#o.prices.priced({ provider: p.provider, model: id }),
      structured: found?.structured ?? p.wire !== 'openai_compatible',
      ...(capabilities.includes('cache')
        ? { cache: { kind: explicit ? 'explicit' : 'automatic', maxMarks: explicit ? 4 : 0, minTokens } }
        : {}),
    };
  }

  /** Every model that one of the profiles offers, once. */
  models(provider?: string): ModelInfo[] {
    const all = new Map<string, ModelInfo>();
    for (const p of this.#o.profiles.read().profiles) {
      if (p.paused || (provider !== undefined && p.provider !== provider)) continue;
      const listed = this.#listed.get(profileKey(p))?.models;
      const ids = new Set([...p.models.map((m) => m.id), ...(listed?.keys() ?? [])]);
      for (const id of ids) {
        const key = JSON.stringify([p.provider, id]);
        if (all.has(key) || this.#lists(p, id) === false) continue;
        const e = this.#entry(p, id, listed !== undefined);
        if (e === null) continue;
        const { model, contextTokens, maxOutputTokens, capabilities, priced, efforts } = e;
        all.set(key, {
          provider: p.provider,
          model,
          contextTokens,
          maxOutputTokens,
          capabilities,
          priced,
          efforts,
        });
      }
    }
    return [...all.values()];
  }
}
