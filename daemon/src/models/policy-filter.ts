import type { Store } from '../store/index.ts';
import type { Profiles } from './profiles.ts';
import type { ContextPolicy, ModelRef } from './types.ts';

interface Entry {
  dataClasses: unknown;
  kind: unknown;
  trains: unknown;
  /** By the id of the profile: whether this space may use it. */
  profiles: unknown;
  signed: boolean;
}

function readEntries(store: Store): Map<string, Entry> {
  const rows = store.readTx((r) =>
    r
      .prepare(
        `SELECT key, value, signature, confirmed_by FROM policy_items
         WHERE kind = 'provider_entry' AND state = 'in_force' ORDER BY created_at, id`,
      )
      .all(),
  );
  return new Map(
    rows.map((r) => {
      const v = JSON.parse(String(r['value'])) as Partial<Entry> | null;
      const signed = r['signature'] !== null && r['confirmed_by'] !== null;
      return [
        String(r['key']),
        { dataClasses: v?.dataClasses, kind: v?.kind, trains: v?.trains, profiles: v?.profiles, signed },
      ] as const;
    }),
  );
}

/**
 * A sign-in belongs to the installation, and each space says whether it may use it. Where nothing is said, the Personal
 * space may; any other needs the owner's signature.
 */
function mayUse(e: Entry, space: string, profile: string): boolean {
  const said = (e.profiles as Record<string, unknown> | null | undefined)?.[profile];
  return space === 'personal' ? said === undefined || said === true : said === true && e.signed;
}

/**
 * Why a provider may not see this context, or null when it may. The entry of every space that contributed must be in
 * force and list the class; for a private context the owner must have signed that the provider does not train on it.
 */
function refusal(
  entries: Map<string, Entry>,
  { provider, profile }: Pick<ModelRef, 'provider' | 'profile'>,
  p: ContextPolicy,
): string | null {
  if (p.dataClass === 'restricted') return 'restricted data goes to no provider';
  if (p.spaces.length === 0) return 'the spaces of the context are not known';
  for (const space of p.spaces) {
    const e = entries.get(`${space}/${provider}`);
    if (e === undefined || e.kind !== 'model') return `${space} has no entry in force for ${provider}`;
    if (!Array.isArray(e.dataClasses) || !e.dataClasses.includes(p.dataClass))
      return `${space} does not allow ${p.dataClass} data at ${provider}`;
    if (p.private && !(e.trains === 'no' && e.signed))
      return `${space} has no signed statement that ${provider} does not train on private data`;
    if (profile !== undefined && !mayUse(e, space, profile))
      return `${space} has not allowed the profile ${profile} of ${provider}`;
  }
  return null;
}

/** The one filter (R-114). It reads the policy each time, so a change counts from the next attempt. */
export class PolicyFilter {
  readonly #store: () => Store;

  readonly #profiles: Pick<Profiles, 'find'>;

  constructor(store: () => Store, profiles: Pick<Profiles, 'find'>) {
    this.#store = store;
    this.#profiles = profiles;
  }

  /** One reason or null for each entry. An entry without a profile is asked about the one that it means. */
  #refusals(chain: readonly ModelRef[], p: ContextPolicy): (string | null)[] {
    const entries = readEntries(this.#store());
    return chain.map((ref) => {
      const profile = ref.profile ?? this.#profiles.find(ref)?.profile;
      return refusal(entries, { provider: ref.provider, ...(profile === undefined ? {} : { profile }) }, p);
    });
  }

  allowed = (chain: ModelRef[], p: ContextPolicy): ModelRef[] => {
    const refusals = this.#refusals(chain, p);
    return chain.filter((_, i) => refusals[i] === null);
  };

  reasons(chain: ModelRef[], p: ContextPolicy): string[] {
    return [...new Set(this.#refusals(chain, p))].filter((r) => r !== null);
  }
}
