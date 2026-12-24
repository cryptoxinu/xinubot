import type { Store } from '../store/index.ts';
import type { Profiles } from './profiles.ts';
import type { ContextPolicy, ModelRef } from './types.ts';

const YEAR_MS = 365 * 24 * 60 * 60_000;

interface Entry {
  dataClasses: unknown;
  kind: unknown;
  trains: unknown;
  /** By the id of the profile: whether this space may use it. */
  profiles: unknown;
  signed: boolean;
  /** When the owner read the vendor's terms; for an entry that does not say it, when it was put in force. */
  at: number;
}

/** A proof that is empty or blank is none. Whether it is a true one was checked before the entry came into force. */
const says = (v: unknown): boolean => typeof v === 'string' && v.trim() !== '';

/** `checkedAt` of the file, a date such as 2026-12-23. */
function readOn(v: unknown): number | null {
  const at = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isNaN(at) ? null : at;
}

function readEntries(store: Store): Map<string, Entry> {
  const rows = store.readTx((r) =>
    r
      .prepare(
        `SELECT key, value, signature, confirmed_by, created_at FROM policy_items
         WHERE kind = 'provider_entry' AND state = 'in_force' ORDER BY created_at, id`,
      )
      .all(),
  );
  return new Map(
    rows.map((r) => {
      const v = JSON.parse(String(r['value'])) as (Partial<Entry> & { checkedAt?: unknown }) | null;
      const signed = says(r['signature']) && says(r['confirmed_by']);
      return [
        String(r['key']),
        {
          dataClasses: v?.dataClasses,
          kind: v?.kind,
          trains: v?.trains,
          profiles: v?.profiles,
          signed,
          at: readOn(v?.checkedAt) ?? Number(r['created_at']),
        },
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
 * force and list the class; for anything but public data the owner must have signed that the provider does not train on it.
 * Who said a thing and how private it is are two questions, so the label `private` asks for the same on public data.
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
    if ((p.private || p.dataClass !== 'public') && !(e.trains === 'no' && e.signed))
      return `${space} has no signed statement that ${provider} does not train on its data`;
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

  /** What a context may go to. An entry that means no profile in use is left out: nobody can say what allows it. */
  allowed = (chain: ModelRef[], p: ContextPolicy): ModelRef[] => {
    const refusals = this.#refusals(chain, p);
    return chain.filter((ref, i) => refusals[i] === null && this.#profiles.find(ref) !== null);
  };

  reasons(chain: ModelRef[], p: ContextPolicy): string[] {
    return [...new Set(this.#refusals(chain, p))].filter((r) => r !== null);
  }

  /** The provider entries in force that the owner put there more than a year ago, by their key. */
  outdated(now: number): { key: string; old: boolean }[] {
    return [...readEntries(this.#store())]
      .filter(([, e]) => e.kind === 'model')
      .map(([key, e]) => ({ key, old: now - e.at > YEAR_MS }));
  }
}
