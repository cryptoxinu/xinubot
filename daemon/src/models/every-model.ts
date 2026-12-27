import type { Json } from '@xinu/proto';
import { bare, familyOf } from './families.ts';
import type { PriceBook } from './prices.ts';
import type { Profile, Profiles } from './profiles.ts';
import type { ModelRef } from './types.ts';
import { type VendorList, vendorAt } from './vendor-list.ts';

/** What the owner signs for a sign-in when it may be used with every model of it, those of later too (R-563). */
export interface EveryModel {
  /** Where the sign-in leads. The yes ends when it leads elsewhere. */
  at: string;
  /** Whole dollars for a million tokens of output. */
  outputUpTo: number;
}
/** Why the yes for every model of a sign-in does not cover this one, so that it has to be named. */
export type Uncovered =
  'no_yes' | 'odd_name' | 'other_place' | 'top' | 'price_unknown' | 'dearer' | 'once_dearer' | 'own_terms';

export const UP_TO_DOLLARS = 30;
/** What ids are made of. Anything else can only be there to look like another name. */
const PLAIN_ID = /^[A-Za-z0-9._:/@+-]{1,200}$/;

/** Where the requests of a sign-in go, as an entry names it. */
export const placeOf = (p: Profile): string =>
  p.kind === 'plan_login' ? `plan:${p.runtime}` : p.socket === undefined ? p.baseUrl : `socket:${p.socket}`;

/** `everyModel` of an entry for one sign-in. What does not have this form says nothing. */
export function everyModelIn(value: unknown, profile: string): EveryModel | null {
  const all = (value as { everyModel?: Record<string, unknown> } | null)?.everyModel;
  const own = typeof all === 'object' && all !== null && Object.hasOwn(all, profile) ? all[profile] : null;
  const { at, outputUpTo } = (own ?? {}) as Partial<EveryModel>;
  const isWhole = Number.isSafeInteger(outputUpTo) && (outputUpTo ?? 0) > 0;
  return typeof at === 'string' && at !== '' && isWhole ? { at, outputUpTo: outputUpTo ?? 0 } : null;
}

/**
 * Whether such a yes covers a model. A catalogue is text from outside and can take a model out, but never put one in that
 * was too dear: what counts is the id, our own dated list, and the highest price that was ever seen.
 */
export class Covering {
  readonly #o: { profiles: Pick<Profiles, 'find'>; prices: PriceBook; list: VendorList };

  constructor(o: { profiles: Pick<Profiles, 'find'>; prices: PriceBook; list: VendorList }) {
    this.#o = o;
  }

  /** Null: it is covered. */
  why(yes: EveryModel | null, ref: ModelRef, isPublic: boolean): Uncovered | null {
    const { profiles, prices, list } = this.#o;
    const p = profiles.find(ref);
    if (yes === null || p === null) return 'no_yes';
    const { model } = ref;
    if (!PLAIN_ID.test(model)) return 'odd_name';
    if (yes.at !== placeOf(p)) return 'other_place';
    const vendor = vendorAt(list, p);
    if (familyOf(vendor, model)?.strength === 'top') return 'top';
    const known: { ownTerms?: boolean } | undefined =
      vendor?.models.find((m) => m.id === model || m.id === model.replace(/-\d{8}$/, '')) ??
      (p.kind === 'endpoint' ? vendor?.makers?.find((m) => m.id === model) : undefined);
    if (p.kind === 'endpoint') {
      const upTo = yes.outputUpTo * 1_000_000;
      const now = prices.current(ref);
      if (now?.output == null) return 'price_unknown';
      // A long request can cost more for each token, and the yes holds for those too.
      const rates = [now, ...now.steps];
      if (rates.some((r) => (r.output ?? 0) > upTo || (r.input ?? 0) > upTo)) return 'dearer';
      // Our own list and the owner's own price are not the vendor's word.
      const isOurs = known !== undefined || prices.from('owner', ref)?.output != null;
      if (!isOurs && prices.highestOutput(ref.provider, (id) => bare(id) === bare(model)) > upTo)
        return 'once_dearer';
    }
    // Gateways call the free and relayed variants of a model so, and those often keep what they are sent.
    if (!isPublic && (known?.ownTerms === true || model.includes(':'))) return 'own_terms';
    return null;
  }
}

/** Whether the owner has allowed Automatic this model of the class `top`, by its name. */
export const isForAutomatic = (value: unknown, model: string): boolean => {
  const models = (value as { models?: Json } | null)?.models;
  return (
    Array.isArray(models) &&
    models.some((m) => {
      const said = m as { model?: unknown; automatic?: unknown } | null;
      return said?.model === model && said.automatic === true;
    })
  );
};
