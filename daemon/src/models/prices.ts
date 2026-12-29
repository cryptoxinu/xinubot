import type { JsonObject } from '@xinu/proto';
import { usedSince } from '../engine/usage-months.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Row, Store, Tx } from '../store/index.ts';
import type { Cost, ModelRef, ModelRequest, Prices, TokenUsage, UnitName } from './types.ts';

/** Tokens held for one image, until E1 gives a figure for each provider. */
export const IMAGE_TOKENS = 5_000;
/** One token for 4 bytes: a plain estimate. */
export const PLAIN_RATIO = 1 / 4;
/** Without a history: 1.5 times the plain estimate (R-117). */
export const FIRST_RATIO = 1.5 * PLAIN_RATIO;
export const UNITS: readonly UnitName[] = [
  ...(['search_call', 'x_post', 'image', 'second'] as const),
  ...(['x_own_read', 'x_read', 'x_user_read', 'x_post_create', 'x_post_create_link'] as const),
  ...(['x_reply_called', 'x_media', 'x_media_note', 'x_delete'] as const),
  // Of a phone service (L97).
  ...(['call_minute', 'number_lookup'] as const),
];

type Micro = number | null;
/** Micro-dollars for a million tokens. `writeLong` is a cache write that lives longer. */
interface Rates {
  input: Micro;
  cached: Micro;
  write: Micro;
  writeLong: Micro;
  output: Micro;
}
export interface Step extends Rates {
  /** Holds for the whole request when its input, cached included, is longer than this. */
  above: number;
}
export interface PriceSet extends Rates {
  units: Partial<Record<UnitName, number>>;
  steps: Step[];
  /** Units whose price is an "up to about X" that the owner accepted, or a cap that the service enforces. */
  upTo: UnitName[];
  /**
   * Of a model that makes pictures: what a million of the tokens costs that were words. The other rates are those of
   * pictures, which are dearer, so what is held for a request is never too little.
   */
  words?: { input: Micro; output: Micro };
}
export interface PriceRow extends PriceSet {
  provider: string;
  model: string;
  version: number;
  source: 'catalogue' | 'owner';
  validFrom: number;
  /** The base address that a catalogue price was stated for. */
  endpoint?: string | null;
  /** When somebody or something last saw a catalogue price at its source, changed or not. Null for the owner's. */
  checkedAt?: number | null;
}
export const NO_PRICE: PriceSet = {
  ...{
    input: null,
    cached: null,
    write: null,
    writeLong: null,
    output: null,
    units: {},
    steps: [],
    upTo: [],
  },
};

const toRow = (r: Row): PriceRow => {
  const n = (c: string): Micro => (r[c] === null ? null : Number(r[c]));
  const tiers = JSON.parse(String(r['tiers'] ?? '{}')) as Partial<
    Pick<PriceSet, 'steps' | 'upTo' | 'writeLong' | 'words'>
  >;
  return {
    ...{ provider: String(r['provider']), model: String(r['model']), version: Number(r['version']) },
    ...{ source: r['source'] as PriceRow['source'], validFrom: Number(r['valid_from']) },
    ...{ input: n('input_micro_per_m'), cached: n('cached_micro_per_m') },
    ...{ write: n('cache_write_micro_per_m'), output: n('output_micro_per_m') },
    ...{ writeLong: tiers.writeLong ?? null, endpoint: r['endpoint'] as string | null },
    checkedAt: r['source'] === 'owner' ? null : Number(r['checked_at'] ?? r['created_at']),
    units: JSON.parse(String(r['unit_prices'] ?? '{}')) as PriceSet['units'],
    ...{ steps: tiers.steps ?? [], upTo: tiers.upTo ?? [] },
    ...(tiers.words === undefined ? {} : { words: tiers.words }),
  };
};
type Ttl = ModelRequest['cacheTtl'];
/** One price, read once: what is held for a request and what it then costs are worked out from the same one. */
export interface Quote {
  worst(u: Parameters<Prices['worstCase']>[1]): Cost;
  exact(u: TokenUsage): Cost;
  /** Whether it is still the price in force. */
  stands(): boolean;
}
/** From this age on, what a list or a catalogue said about a price or a limit counts as not known. */
export const EXPIRED_MS = 180 * 24 * 60 * 60_000;
/** From this age on the owner is told, and it is still used. */
export const OLD_MS = 90 * 24 * 60 * 60_000;
/** All of a price but when it was seen last. */
const termsOf = (r: PriceRow | null): string => JSON.stringify({ ...r, checkedAt: null });
/** A price put together from two rows is named by both: the owner's version times this, and the catalogue's. */
export const JOINED = 1_000_000;
const priceOf = (r: PriceRow): string =>
  JSON.stringify([r.input, r.cached, r.write, r.writeLong, r.output, r.units, r.steps, r.upTo, r.words]);

/** The rates with nothing left open: a cached token at worst costs a fresh one, a written one twice that. */
function filled(r: Rates): {
  input: number;
  cached: number;
  write: number;
  writeLong: number;
  output: number;
} {
  if (r.input === null || r.output === null) throw new XinuError('price_unknown', 'the price is not known');
  const write = r.write ?? 2 * r.input;
  return {
    ...{ input: r.input, cached: r.cached ?? r.input, write, output: r.output },
    writeLong: r.writeLong ?? Math.max(write, 2 * r.input),
  };
}
/** Rounded up, so that a sum is never short. */
const part = (count: number, microPerM: number): number => Math.ceil((count * microPerM) / 1_000_000);
const checked = (c: Cost): Cost => {
  if (Number.isSafeInteger(c.micro) && c.micro >= 0) return c;
  throw new XinuError('price_unknown', 'the cost cannot be worked out');
};
/** The tokens that were words, where words have a price of their own. */
const wordsIn = (r: PriceSet, u: TokenUsage): { input: number; output: number } => ({
  input: (r.words?.input ?? null) === null ? 0 : Math.min(u.input, u.words?.input ?? 0),
  output: (r.words?.output ?? null) === null ? 0 : Math.min(u.output, u.words?.output ?? 0),
});
const usable = (v: Micro): v is number => Number.isSafeInteger(v) && (v as number) > 0;

export class PriceBook implements Prices {
  readonly #store: () => Store;
  readonly #clock: Clock;
  readonly #endpoint: (provider: string) => string | null;

  /** `endpoint` gives the one address of a provider. */
  constructor(store: () => Store, clock: Clock, endpoint: (provider: string) => string | null = () => null) {
    this.#store = store;
    this.#clock = clock;
    this.#endpoint = endpoint;
  }

  rows(): PriceRow[] {
    return this.#store().readTx((q) =>
      q.prepare('SELECT * FROM prices ORDER BY provider, model, version').all().map(toRow),
    );
  }

  /**
   * The newest row of one source that is already valid. What another address charged is no price of this one, and what
   * a catalogue said too long ago is none any more.
   */
  from(source: PriceRow['source'], ref: Pick<ModelRef, 'provider' | 'model'>): PriceRow | null {
    return this.#newest(source, ref, this.#clock.now() - EXPIRED_MS);
  }

  #newest(
    source: PriceRow['source'],
    ref: Pick<ModelRef, 'provider' | 'model'>,
    seenSince: number,
  ): PriceRow | null {
    const endpoint = source === 'owner' ? null : this.#endpoint(ref.provider);
    const r = this.#store().readTx((q) =>
      q
        .prepare(
          `SELECT * FROM prices WHERE provider = ? AND model = ? AND source = ? AND valid_from <= ? AND endpoint IS ?
             AND (source = 'owner' OR ifnull(checked_at, created_at) >= ?)
           ORDER BY valid_from DESC, version DESC LIMIT 1`,
        )
        .get([ref.provider, ref.model, source, this.#clock.now(), endpoint, seenSince]),
    );
    return r === undefined ? null : toRow(r);
  }

  /**
   * When the catalogue's price of a model was seen last, and whether that is too long ago to use it. Null when there is
   * none, or when the owner's stands before it.
   */
  lastSeen(ref: Pick<ModelRef, 'provider' | 'model'>): { at: number; expired: boolean } | null {
    if ((this.from('owner', ref)?.input ?? null) !== null) return null;
    const inUse = this.from('catalogue', ref);
    const row = inUse ?? this.#newest('catalogue', ref, 0);
    return row === null ? null : { at: row.checkedAt ?? 0, expired: inUse === null };
  }

  /** What the owner said first, then the catalogue; an owner's price for a unit leaves those for tokens in force. */
  current(ref: ModelRef): PriceRow | null {
    const [own, listed] = [this.from('owner', ref), this.from('catalogue', ref)];
    if (own === null || listed === null) return own ?? listed;
    return {
      ...(own.input === null ? listed : own),
      ...{ source: 'owner', version: own.version * JOINED + listed.version },
      ...{ units: { ...listed.units, ...own.units }, upTo: [...new Set([...listed.upTo, ...own.upTo])] },
    };
  }

  /** The most that a catalogue has ever asked for a million tokens of output of the models that are meant; 0 for none. */
  highestOutput(provider: string, isMeant: (model: string) => boolean): number {
    const rows = this.#store().readTx((q) =>
      q
        .prepare(
          `SELECT model, max(output_micro_per_m) AS most FROM prices
           WHERE provider = ? AND source = 'catalogue' AND output_micro_per_m IS NOT NULL GROUP BY model`,
        )
        .all([provider]),
    );
    return Math.max(0, ...rows.flatMap((r) => (isMeant(String(r['model'])) ? [Number(r['most'])] : [])));
  }

  priced(ref: ModelRef): boolean {
    const r = this.current(ref);
    return r !== null && r.input !== null && r.output !== null;
  }

  #of(ref: ModelRef): PriceRow {
    const r = this.current(ref);
    if (r === null)
      throw new XinuError('price_unknown', `there is no price for ${ref.model} at ${ref.provider}`);
    return r;
  }

  #units(r: PriceRow, units: TokenUsage['units']): { micro: number; estimated: boolean } {
    let micro = 0;
    let estimated = false;
    for (const [name, count] of Object.entries(units) as [UnitName, number][]) {
      if (count === 0) continue;
      const price = r.units[name];
      if (price === undefined)
        throw new XinuError('price_unknown', `there is no price for one ${name} at ${r.provider}`);
      micro += Math.ceil(count * price);
      estimated ||= r.upTo.includes(name);
    }
    return { micro, estimated };
  }

  /** Throws `price_unknown` when there is none. */
  quote(ref: ModelRef, ttl: Ttl = 'short'): Quote {
    const r = this.#of(ref);
    const terms = termsOf(r);
    return {
      worst: (u) => this.#worst(r, u, ttl),
      exact: (u) => this.#exact(r, u, ttl),
      stands: () => termsOf(this.current(ref)) === terms,
    };
  }

  worstCase: Prices['worstCase'] = (ref, u, ttl) => this.quote(ref, ttl).worst(u);
  exact: Prices['exact'] = (ref, u, ttl) => this.quote(ref, ttl).exact(u);

  #worst(r: PriceRow, u: Parameters<Prices['worstCase']>[1], ttl: Ttl): Cost {
    const tokens = Math.ceil(u.requestBytes * (u.ratio ?? FIRST_RATIO)) + (u.images ?? 0) * IMAGE_TOKENS;
    let micro = this.#units(r, u.units ?? {}).micro;
    if (tokens > 0 || u.maxOutputTokens > 0) {
      const possible: Rates[] = [r, ...r.steps.filter((s) => tokens > s.above)];
      micro += Math.max(
        ...possible.map((rates) => {
          const f = filled(rates);
          const dearest = Math.max(f.input, f.cached, ttl === 'long' ? f.writeLong : f.write);
          // Three parts of the input are rounded up one by one in the exact cost, hence the 2.
          return part(tokens, dearest) + (dearest === 0 ? 0 : 2) + part(u.maxOutputTokens, f.output);
        }),
      );
    }
    return checked({ micro, priceVersion: r.version, estimated: true });
  }

  #exact(r: PriceRow, u: TokenUsage, ttl: Ttl): Cost {
    const units = this.#units(r, u.units);
    let { micro, estimated } = units;
    const inputs = u.input + u.cachedRead + u.cacheWrite;
    if ([u.input, u.cachedRead, u.cacheWrite, u.output].some((n) => !(n >= 0)))
      throw new XinuError('price_unknown', 'the tokens were not counted rightly');
    if (inputs + u.output > 0) {
      const step = r.steps.filter((s) => inputs > s.above).sort((a, b) => b.above - a.above)[0];
      const rates = step ?? r;
      const f = filled(rates);
      const write = ttl === 'long' ? f.writeLong : f.write;
      // Where writes have a price and were not counted, any of the fresh input may have been one.
      const unseen = u.unreported?.includes('cacheWrite') === true && rates.write !== null && write > f.input;
      estimated ||= unseen && u.input > 0;
      const said = wordsIn(r, u);
      micro +=
        part(u.input - said.input, unseen ? write : f.input) +
        part(said.input, r.words?.input ?? 0) +
        part(u.cachedRead, f.cached) +
        part(u.cacheWrite, write) +
        part(u.output - said.output, f.output) +
        part(said.output, r.words?.output ?? 0);
    }
    return checked({ micro, priceVersion: r.version, estimated });
  }

  /**
   * Adds a row when it says something new. A catalogue that says the same again was looked at, and only that is noted.
   * Only the owner can say zero; what a catalogue has to say is above it.
   */
  put(t: Tx, p: Omit<PriceRow, 'version'>): void {
    const set: Omit<PriceRow, 'version'> = p.source === 'owner' ? p : { ...p, ...cleaned(p) };
    const endpoint = p.source === 'owner' ? null : (p.endpoint ?? null);
    const checkedAt = p.source === 'owner' ? null : (p.checkedAt ?? this.#clock.now());
    const rows = t
      .prepare('SELECT * FROM prices WHERE provider = ? AND model = ? ORDER BY version DESC')
      .all([p.provider, p.model])
      .map(toRow);
    const version = (rows[0]?.version ?? 0) + 1;
    const same = rows
      .filter((r) => r.source === p.source && r.endpoint === endpoint && r.validFrom <= p.validFrom)
      .sort((a, b) => b.validFrom - a.validFrom || b.version - a.version)[0];
    if (
      p.source === 'catalogue' &&
      priceOf(same ?? { ...set, ...NO_PRICE, version }) === priceOf({ ...set, version })
    ) {
      if (same !== undefined && (checkedAt ?? 0) > (same.checkedAt ?? 0))
        t.prepare('UPDATE prices SET checked_at = ? WHERE provider = ? AND model = ? AND version = ?').run([
          ...[checkedAt, p.provider, p.model, same.version],
        ]);
      return;
    }
    const { steps, upTo, writeLong, words } = set;
    t.prepare(
      `INSERT INTO prices (provider, model, version, source, input_micro_per_m, cached_micro_per_m,
         cache_write_micro_per_m, output_micro_per_m, unit_prices, tiers, valid_from, endpoint, checked_at,
         created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run([
      ...[p.provider, p.model, version, p.source, set.input, set.cached, set.write, set.output],
      ...[JSON.stringify(set.units), JSON.stringify({ steps, upTo, writeLong, words })],
      ...[p.validFrom, endpoint, checkedAt, this.#clock.now()],
    ]);
  }

  credits(): { provider: string; profile: string | null; loadedMicro: number; leftMicro: number }[] {
    return this.#store().readTx((q) => {
      const rows = q
        .prepare(
          `SELECT provider, profile, sum(loaded_micro) AS loaded, min(loaded_at) AS since FROM credits
           GROUP BY provider, profile ORDER BY provider, profile`,
        )
        .all();
      return rows.map((r) => {
        const provider = String(r['provider']);
        const profile = r['profile'] === null ? null : String(r['profile']);
        const loadedMicro = Number(r['loaded']);
        const used = usedSince(q, provider, Number(r['since']), profile);
        return { provider, profile, loadedMicro, leftMicro: loadedMicro - used };
      });
    });
  }
}

/** A catalogue's prices without those that cannot be one. */
function cleaned(p: PriceSet): PriceSet {
  const rate = (v: Micro): Micro => (usable(v) ? v : null);
  const rates = <T extends Rates>(r: T): T => ({
    ...r,
    ...{ input: rate(r.input), cached: rate(r.cached), write: rate(r.write) },
    ...{ writeLong: rate(r.writeLong), output: rate(r.output) },
  });
  const r = rates(p);
  const steps = p.steps.map(rates);
  // Half a price is none: the missing half would be charged as nothing. The same goes for a step.
  const whole = [r, ...steps].every((x) => x.input !== null && x.output !== null);
  const units = Object.fromEntries(Object.entries(p.units).filter(([, v]) => usable(v)));
  const { words, ...own } = whole ? r : NO_PRICE;
  return {
    ...{ ...own, units, steps: whole ? steps : [], upTo: p.upTo },
    ...(words === undefined ? {} : { words: { input: rate(words.input), output: rate(words.output) } }),
  };
}

/** What `POST /prices` takes. Prices of tokens are in micro-dollars for a million, those of units for one. */
export type PriceEntry =
  | { kind: 'price'; provider: string; model: string; set: PriceSet }
  | { kind: 'per_item'; provider: string; model: string; unit: UnitName; upToMicro: number }
  | { kind: 'credit'; provider: string; profile: string | null; loadedMicro: number };

export function readPriceEntry(e: JsonObject): PriceEntry {
  const bad = (what: string): never => {
    throw new XinuError('invalid_argument', `the entry needs a valid ${what}`);
  };
  const word = (k: string): string => {
    const v = e[k];
    return typeof v === 'string' && v !== '' && v.length <= 200 ? v : bad(k);
  };
  const whole = (v: unknown, k: string): number =>
    Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : bad(k);
  const only = (...keys: string[]): void => {
    const extra = Object.keys(e).find((k) => !['kind', ...keys].includes(k));
    if (extra !== undefined)
      throw new XinuError('invalid_argument', 'the entry has a field that is not known');
  };
  const unitName = (v: unknown): UnitName => UNITS.find((u) => u === v) ?? bad('unit');
  const provider = word('provider');
  if (e['kind'] === 'credit') {
    only('provider', 'profile', 'loadedMicro');
    const profile = e['profile'] === undefined ? null : word('profile');
    return { kind: 'credit', provider, profile, loadedMicro: whole(e['loadedMicro'], 'loadedMicro') };
  }
  const model = word('model');
  if (e['kind'] === 'per_item') {
    only('provider', 'model', 'unit', 'acceptedMicro');
    const upToMicro = whole(e['acceptedMicro'], 'acceptedMicro');
    return { kind: 'per_item', provider, model, unit: unitName(e['unit']), upToMicro };
  }
  if (e['kind'] !== 'price') return bad('kind');
  only('provider', 'model', 'input', 'cachedRead', 'cacheWrite', 'output', 'units');
  const rate = (k: string): Micro => (e[k] === undefined ? null : whole(e[k], k));
  const given = (e['units'] ?? {}) as JsonObject;
  const units = Object.fromEntries(Object.entries(given).map(([k, v]) => [unitName(k), whole(v, 'units')]));
  const set: PriceSet = {
    ...NO_PRICE,
    ...{
      input: rate('input'),
      cached: rate('cachedRead'),
      write: rate('cacheWrite'),
      output: rate('output'),
    },
    units,
  };
  if ((set.input === null) !== (set.output === null)) bad('input and output, both or neither');
  if (set.input === null && Object.keys(units).length === 0) bad('price');
  return { kind: 'price', provider, model, set };
}
