import { signedItem } from '../policy/signed-items.ts';
import type { Store } from '../store/index.ts';
import type { Catalogue } from './catalogue.ts';
import { type Covering, type Uncovered, everyModelIn, isForAutomatic } from './every-model.ts';
import { familyOf, strengthsOf } from './families.ts';
import { modelName, vendorName } from './names.ts';
import type { PriceBook } from './prices.ts';
import type { Profile, Profiles } from './profiles.ts';
import { isClaudeProxy } from './switch-policy.ts';
import type { ModelInfo, ModelRef, Wire } from './types.ts';
import { type Strength, type Vendor, type VendorList, vendorAt } from './vendor-list.ts';

/** Micro-dollars for a million tokens. */
export interface PerMillion {
  input: number;
  cached: number;
  output: number;
}
export interface KnownVendor {
  /** Of the dated list, else the slug of the sign-in: two sign-ins of one company have the same. */
  id: string;
  name: string;
  hasFamilies: boolean;
  claudeProxy?: true;
}
export interface KnownKind {
  ref: ModelRef;
  info: ModelInfo;
  name: string;
  vendor: KnownVendor;
  /** The word of its family, and what that is good for. */
  family: string | null;
  goodFor: string | null;
  /** Null: nothing says how able or how dear it is. */
  strength: Strength | null;
  isPlan: boolean;
  price: PerMillion | null;
}
/** What the entry of a space says about one model. `named`: by its name; `every`: by the yes for all of its sign-in. */
export interface Standing {
  yes: 'named' | 'every' | null;
  /** Without a yes: why the one for every model does not cover it. */
  why?: Uncovered;
  /** Whether Automatic may take it although it is of the class `top`. */
  forAutomatic: boolean;
}
export interface ModelFacts {
  /**
   * All that the sign-ins in use offer, each with its sign-in, those of a sign-in together. `isPaused`: all that those offer
   * which are paused, and nothing else.
   */
  all(o?: { isPaused: true }): KnownKind[];
  standing(ref: ModelRef, space: string): Standing;
  vendorOf(profile: string): KnownVendor | null;
  /** The companies of the dated list that this version can talk with. */
  vendors(): Vendor[];
  /** A sign-in as it is set up, or why its settings are no good. Null: there is none. */
  signIn(profile: string): Profile | { fault: string } | null;
  /** Reads its catalogue again, with the key that it has now. Throws what stood in the way. */
  look(profile: string): Promise<void>;
  /** Whether its list was not asked for yet with the key that it has now. */
  isNew(profile: string): boolean;
}

/** The name without the word that all models of the vendor begin with. */
function shortName(v: Vendor | undefined, id: string): string {
  const name = modelName(id);
  const lead = v?.name === undefined ? '' : `${v.name} `;
  return lead !== '' && name.startsWith(lead) ? name.slice(lead.length) : name;
}

export function modelFacts(o: {
  store: () => Store;
  profiles: Profiles;
  catalogue: Catalogue;
  prices: PriceBook;
  covering: Covering;
  list: VendorList;
  wires: readonly Wire[];
}): ModelFacts {
  const vendorOf = (p: Profile): KnownVendor => {
    // Distinct addresses remain distinct vendors for routing untrusted content and authorizing a named agent.
    if (isClaudeProxy(p))
      return { id: p.provider, name: 'Claude proxy', hasFamilies: false, claudeProxy: true };
    const v = vendorAt(o.list, p);
    const id = v?.id ?? p.provider;
    return { id, name: v?.name ?? vendorName(p.provider), hasFamilies: (v?.families ?? []).length > 0 };
  };
  const priceOf = (ref: ModelRef): PerMillion | null => {
    const r = o.prices.current(ref);
    if (r === null || r.input === null || r.output === null) return null;
    return { input: r.input, cached: r.cached ?? r.input, output: r.output };
  };
  const kindsOf = (p: Profile): KnownKind[] => {
    const v = vendorAt(o.list, p);
    const models = o.catalogue.modelsOf(p).map((info) => {
      const ref = { provider: p.provider, model: info.model, profile: p.profile };
      return { ref, info, price: p.kind === 'plan_login' ? null : priceOf(ref) };
    });
    const strengths = strengthsOf(
      v,
      models.map(({ ref, price }) => ({ id: ref.model, output: price?.output ?? null })),
    );
    return models.map(({ ref, info, price }): KnownKind => {
      const family = familyOf(v, ref.model);
      return {
        ...{ ref, info, name: shortName(v, ref.model), vendor: vendorOf(p) },
        ...{ family: family?.word ?? null, goodFor: family?.goodFor ?? null },
        ...{ strength: strengths.get(ref.model) ?? null, isPlan: p.kind === 'plan_login', price },
      };
    });
  };
  return {
    all: ({ isPaused = false }: { isPaused?: boolean } = {}) =>
      o.profiles.read().profiles.flatMap((p) => (p.paused === isPaused ? kindsOf(p) : [])),
    standing(ref, space) {
      const value = o.store().readTx((r) => signedItem(r, 'provider_entry', `${space}/${ref.provider}`));
      const models = (value as { models?: unknown } | null)?.models;
      const isNamed =
        Array.isArray(models) && models.some((m: { model?: unknown } | null) => m?.model === ref.model);
      const forAutomatic = isForAutomatic(value, ref.model);
      if (isNamed) return { yes: 'named', forAutomatic };
      const yes = ref.profile === undefined ? null : everyModelIn(value, ref.profile);
      const why = o.covering.why(yes, ref, false);
      return why === null ? { yes: 'every', forAutomatic } : { yes: null, why, forAutomatic };
    },
    vendorOf(profile) {
      const p = o.profiles.read().profiles.find((x) => x.profile === profile);
      return p === undefined ? null : vendorOf(p);
    },
    vendors: () => o.list.vendors.filter((v) => o.wires.includes(v.wire)),
    signIn(profile) {
      const { profiles, faults } = o.profiles.read();
      const fault = faults.find((f) => f.profile === profile);
      return (
        profiles.find((p) => p.profile === profile) ?? (fault === undefined ? null : { fault: fault.why })
      );
    },
    isNew(profile) {
      const p = o.profiles.read().profiles.find((x) => x.profile === profile);
      return p !== undefined && o.catalogue.isNew(p);
    },
    async look(profile) {
      const p = o.profiles.read().profiles.find((x) => x.profile === profile);
      if (p !== undefined && !p.paused) await o.catalogue.refresh(p);
    },
  };
}
