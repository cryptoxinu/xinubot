import shipped from '../../data/vendor-models.json' with { type: 'json' };
import { EXPIRED_MS, NO_PRICE, type PriceSet } from './prices.ts';
import type { Profile } from './profiles.ts';
import type { Early } from './wire.ts';
import type { Capability, Effort, Wire } from './types.ts';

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
  prices: (Dollars & { validFrom?: string; steps?: (Dollars & { above: number })[] })[];
}
/** When a person last read these pages, and which. */
interface Checked {
  on: string;
  sources: string[];
}
type Vendor = {
  wire: Wire;
  hosts: string[];
  unbilled?: Unbilled;
  /** For context windows, output limits, capabilities and levels of effort. */
  limitsFrom: Checked;
  pricesFrom: Checked;
  models: KnownModel[];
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

type Place = Pick<Profile, 'wire' | 'baseUrl'>;
/** What a vendor publishes holds at its own address only: a proxy may have other limits and charge something else. */
const vendorOf = (l: VendorList, p: Place): Vendor | undefined =>
  l.vendors.find((v) => v.wire === p.wire && v.hosts.includes(new URL(p.baseUrl).host));

const DAY_MS = 24 * 60 * 60_000;
/** From this age on the owner is told, and the figures are still used. */
const OLD_MS = 90 * DAY_MS;
const expired = (checkedAt: number, now: number): boolean => now - checkedAt > EXPIRED_MS;

/** The models of the vendor itself, unless its limits were read too long ago. */
export function knownModels(l: VendorList, p: Place, now: number): KnownModel[] {
  const v = vendorOf(l, p);
  return v === undefined || expired(Date.parse(v.limitsFrom.on), now) ? [] : v.models;
}

/** What the owner should know about the age of the figures for this address; null for those that are new enough. */
export function agesOf(
  l: VendorList,
  p: Place,
  now: number,
): { limits: string | null; prices: string | null } {
  const v = vendorOf(l, p);
  const words = (what: string, from: Checked | undefined, then: string): string | null => {
    if (from === undefined || now - Date.parse(from.on) <= OLD_MS) return null;
    const read = `The published ${what} of this vendor were last read on ${from.on.slice(0, 10)}`;
    return expired(Date.parse(from.on), now) ? `${read} and are not used any more. ${then}` : `${read}.`;
  };
  return {
    limits: words('limits', v?.limitsFrom, 'Its catalogue or your settings have to give them.'),
    prices: words('prices', v?.pricesFrom, 'Confirm them or enter your own.'),
  };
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
  p: Profile,
): { model: string; validFrom: number; checkedAt: number; set: PriceSet }[] {
  const v = vendorOf(l, p);
  if (v === undefined) return [];
  const checkedAt = Date.parse(v.pricesFrom.on);
  return v.models.flatMap((m) =>
    m.prices.map((d) => ({
      model: m.id,
      validFrom: d.validFrom === undefined ? checkedAt : Date.parse(d.validFrom),
      checkedAt,
      set: { ...NO_PRICE, ...rates(d), steps: (d.steps ?? []).map((s) => ({ above: s.above, ...rates(s) })) },
    })),
  );
}
