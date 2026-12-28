import shipped from '../../data/vendor-models.json' with { type: 'json' };
import { EXPIRED_MS, NO_PRICE, OLD_MS, type PriceSet } from './prices.ts';
import type { EndpointProfile, Profile } from './profiles.ts';
import type { Early } from './wire.ts';
import type { Capability, ConfiguredModel, Effort, PlanRuntime, Wire } from './types.ts';

interface Dollars {
  input: number;
  cachedRead?: number;
  cacheWrite?: number;
  cacheWriteLong?: number;
  output: number;
}
export interface KnownModel {
  id: string;
  contextTokens?: number;
  maxOutputTokens?: number;
  capabilities: Capability[];
  efforts: Effort[];
  cacheMinTokens?: number;
  /** Its conditions are not those of the vendor's other models, so nobody allows it without naming it. */
  ownTerms?: boolean;
  prices: (Dollars & { validFrom?: string; steps?: (Dollars & { above: number })[] })[];
}
/** A model that makes pictures and answers no question. No chooser of the models that bots think with shows it. */
export interface Maker {
  id: string;
  /** For the owner. */
  name: string;
  /** What it is asked for: a new picture, or a change of one. */
  does: ('make' | 'change')[];
  /** Of one picture as it is asked for here. */
  outputTokens: number;
  /** `input` and `output` are of pictures; `words`: what the same tokens cost when they are words. */
  price: Dollars & { words?: { input?: number; output?: number } };
}
/** When a person last read these pages, and which. */
interface Checked {
  on: string;
  sources: string[];
}
/** From least to most able. `top` is dear, and nothing takes it by itself. */
export const STRENGTHS = ['small', 'middle', 'strong', 'top'] as const;
export type Strength = (typeof STRENGTHS)[number];
/** The models of a vendor that share a word of their name. */
export interface Family {
  word: string;
  strength: Strength;
  /** For the owner, in a few words. */
  goodFor: string;
}
export type Vendor = {
  wire: Wire;
  hosts: string[];
  id?: string;
  /** What the owner calls it. */
  name?: string;
  /** The programs that use a plan of this vendor. */
  plans?: string[];
  /** Where else the owner uses up the limit of that plan. */
  planSharedWith?: string;
  /** Of a vendor with a plan, in the words of the owner, who ticks it: what costs more than its price is off. */
  extraUseAsk?: string;
  /** Its base address, where the wire format does not say it. */
  address?: string;
  families?: Family[];
  unbilled?: Unbilled;
  /** For context windows, output limits, capabilities and levels of effort. */
  limitsFrom: Checked;
  pricesFrom: Checked;
  models: KnownModel[];
  makersFrom?: Checked;
  makers?: Maker[];
};
/** The dated list in `daemon/data`: what the vendors publish on their pages and not in their catalogues. */
export interface VendorList {
  vendors: Vendor[];
}
/** What the vendor's own pages call free. Anything else is taken to be billed. */
interface Unbilled {
  source?: string;
  /** Requests that ended with a status from the first to the last of these. */
  statuses?: [number, number];
  /** Refusals before the first output, by their category; null is a refusal that names none. */
  early?: 'any' | (string | null)[];
}
export const SHIPPED = shipped as unknown as VendorList;

const micro = (dollars: number | undefined): number | null =>
  dollars === undefined ? null : Math.round(dollars * 1_000_000);
const rates = (d: Dollars) => ({
  ...{ input: micro(d.input), cached: micro(d.cachedRead), write: micro(d.cacheWrite) },
  ...{ writeLong: micro(d.cacheWriteLong), output: micro(d.output) },
});

type Place = Pick<EndpointProfile, 'wire' | 'baseUrl'>;
/** What a vendor publishes holds at its own address only: a proxy may have other limits and charge something else. */
const vendorOf = (l: VendorList, p: Place): Vendor | undefined =>
  l.vendors.find((v) => v.wire === p.wire && v.hosts.includes(new URL(p.baseUrl).host));

/** The vendor behind a sign-in: by its address, or by the program that uses its plan. */
export const vendorAt = (l: VendorList, p: Profile | Place): Vendor | undefined =>
  'kind' in p && p.kind === 'plan_login'
    ? l.vendors.find((v) => v.plans?.includes(p.runtime))
    : vendorOf(l, p);

/** What the vendor offers on its plan, as far as the list knows how much each takes. */
export const modelsOfPlan = (l: VendorList, runtime: PlanRuntime): ConfiguredModel[] =>
  (l.vendors.find((v) => v.plans?.includes(runtime))?.models ?? []).flatMap(
    ({ id, contextTokens, maxOutputTokens, capabilities, efforts }) =>
      contextTokens === undefined || maxOutputTokens === undefined
        ? []
        : [{ id, contextTokens, maxOutputTokens, capabilities, efforts }],
  );

const expired = (checkedAt: number, now: number): boolean => now - checkedAt > EXPIRED_MS;

/** The models of the vendor itself, unless its limits were read too long ago. */
export function knownModels(l: VendorList, p: Place, now: number): KnownModel[] {
  const v = vendorOf(l, p);
  return v === undefined || expired(Date.parse(v.limitsFrom.on), now) ? [] : v.models;
}

/** The models that make pictures at this address. */
export const makersAt = (l: VendorList, p: Profile): Maker[] =>
  p.kind === 'plan_login' ? [] : (vendorOf(l, p)?.makers ?? []);
/** What the owner calls the vendors that have such models. */
export const vendorsThatMake = (l: VendorList): string[] =>
  l.vendors.flatMap((v) => (v.makers === undefined || v.name === undefined ? [] : [v.name]));

/** What the owner should know about the age of the limits for this address; null when they are new enough. */
export function ageOfLimits(l: VendorList, p: Place, now: number): string | null {
  const on = vendorOf(l, p)?.limitsFrom.on;
  if (on === undefined || now - Date.parse(on) <= OLD_MS) return null;
  const read = `The published limits of this vendor were last read on ${on.slice(0, 10)}`;
  if (!expired(Date.parse(on), now)) return `${read}.`;
  return `${read} and are not used any more. Its catalogue or your settings have to give them.`;
}

/** Whether the vendor says that such an end costs nothing. Of a server that is not the vendor's own nothing is known. */
export function unbilled(l: VendorList, p: Place, end: { status: number | null; early?: Early }): boolean {
  const free = vendorOf(l, p)?.unbilled;
  if (free === undefined) return false;
  const { status, early } = end;
  if (status !== null)
    return free.statuses !== undefined && status >= free.statuses[0] && status <= free.statuses[1];
  return early !== undefined && (free.early === 'any' || free.early?.includes(early.category) === true);
}

/**
 * Refusals at the door: nothing was generated, but no vendor says that they cost nothing. They are taken to be free, so
 * that a day of them does not stop the owner's bot. Should an invoice say otherwise, empty this list.
 */
const TAKEN_AS_FREE: readonly number[] = [401, 402, 403, 404, 413, 429];
/** `status` is that of an answer that never began; null for one that did. */
export const assumedFree = (status: number | null): boolean =>
  status !== null && TAKEN_AS_FREE.includes(status);

/** The published prices. They hold at the vendor's own address only: a proxy may charge something else. */
export function publishedPrices(
  l: VendorList,
  p: EndpointProfile,
): { model: string; validFrom: number; checkedAt: number; set: PriceSet }[] {
  const v = vendorOf(l, p);
  if (v === undefined) return [];
  const checkedAt = Date.parse(v.pricesFrom.on);
  const madeAt = Date.parse((v.makersFrom ?? v.pricesFrom).on);
  const makers = (v.makers ?? []).map(({ id, price }) => ({
    ...{ model: id, validFrom: madeAt, checkedAt: madeAt },
    set: {
      ...{ ...NO_PRICE, ...rates(price) },
      ...(price.words === undefined
        ? {}
        : { words: { input: micro(price.words.input), output: micro(price.words.output) } }),
    },
  }));
  const models = v.models.flatMap((m) =>
    m.prices.map((d) => ({
      model: m.id,
      validFrom: d.validFrom === undefined ? checkedAt : Date.parse(d.validFrom),
      checkedAt,
      set: { ...NO_PRICE, ...rates(d), steps: (d.steps ?? []).map((s) => ({ above: s.above, ...rates(s) })) },
    })),
  );
  return [...models, ...makers];
}
