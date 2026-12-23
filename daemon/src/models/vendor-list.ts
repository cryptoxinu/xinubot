import shipped from '../../data/vendor-models.json' with { type: 'json' };
import { NO_PRICE, type PriceSet } from './prices.ts';
import type { Profile } from './profiles.ts';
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
/** The dated list in `daemon/data`: what the vendors publish on their pages and not in their catalogues. */
export interface VendorList {
  checkedOn: string;
  vendors: { wire: Wire; hosts: string[]; models: KnownModel[] }[];
}
export const SHIPPED = shipped as unknown as VendorList;

const micro = (dollars: number | undefined): number | null =>
  dollars === undefined ? null : Math.round(dollars * 1_000_000);
const rates = (d: Dollars) => ({
  ...{ input: micro(d.input), cached: micro(d.cachedRead), write: micro(d.cacheWrite) },
  ...{ writeLong: micro(d.cacheWriteLong), output: micro(d.output) },
});

export const knownModels = (l: VendorList, p: Profile): KnownModel[] =>
  l.vendors.find((v) => v.wire === p.wire)?.models ?? [];

/** The published prices. They hold at the vendor's own address only: a proxy may charge something else. */
export function publishedPrices(
  l: VendorList,
  p: Profile,
): { model: string; validFrom: number; set: PriceSet }[] {
  const vendor = l.vendors.find((v) => v.wire === p.wire && v.hosts.includes(new URL(p.baseUrl).host));
  return (vendor?.models ?? []).flatMap((m) =>
    m.prices.map((d) => ({
      model: m.id,
      validFrom: Date.parse(d.validFrom ?? l.checkedOn),
      set: { ...NO_PRICE, ...rates(d), steps: (d.steps ?? []).map((s) => ({ above: s.above, ...rates(s) })) },
    })),
  );
}
