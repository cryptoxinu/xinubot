import type { Reader } from '../engine/rows.ts';
import { isLocalOnly } from '../policy/settings.ts';
import { itemsInForce } from '../policy/signed-items.ts';
import type { Store } from '../store/index.ts';
import { type Profiles, onThisMachine } from './profiles.ts';
import type { ContextPolicy, ModelRef } from './types.ts';

const YEAR_MS = 365 * 24 * 60 * 60_000;

interface Entry {
  dataClasses: unknown;
  kind: unknown;
  trains: unknown;
  /** By the id of the profile: whether this space may use it. */
  profiles: unknown;
  /** The installation's own process (R-273), which only the owner can say. */
  local: unknown;
  models: unknown;
  signed: boolean;
  /** When the owner read the vendor's terms; for an entry that does not say it, when it was put in force. */
  at: number;
}

/** `checkedAt` of the file, a date such as 2026-12-23. */
function readOn(v: unknown): number | null {
  const at = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isNaN(at) ? null : at;
}

/** `signed`: the owner's signature on exactly this entry counts at this moment (SH-14). */
const readEntries = (r: Reader): Map<string, Entry> =>
  new Map(
    itemsInForce(r, 'provider_entry').map(({ key, value, trust, since }) => {
      const v = value as (Partial<Entry> & { checkedAt?: unknown }) | null;
      return [
        key,
        {
          ...{ dataClasses: v?.dataClasses, kind: v?.kind, trains: v?.trains, profiles: v?.profiles },
          ...{ local: v?.local, models: v?.models },
          ...{ signed: trust === 'in_force', at: readOn(v?.checkedAt) ?? since },
        },
      ];
    }),
  );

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
 * force, name the model and list the class; for anything but public data the owner must have signed that the provider does not train on it.
 * Who said a thing and how private it is are two questions, so the label `private` asks for the same on public data.
 */
function refusal(
  r: Reader,
  entries: Map<string, Entry>,
  { provider, model, profile }: ModelRef,
  p: ContextPolicy,
): string | null {
  if (p.dataClass === 'restricted') return 'restricted data goes to no provider';
  if (p.spaces.length === 0) return 'the spaces of the context are not known';
  for (const space of p.spaces) {
    const e = entries.get(`${space}/${provider}`);
    if (e === undefined || e.kind !== 'model') return `${space} has no entry in force for ${provider}`;
    if (!Array.isArray(e.dataClasses) || !e.dataClasses.includes(p.dataClass))
      return `${space} does not allow ${p.dataClass} data at ${provider}`;
    if (!Array.isArray(e.models) || !e.models.some((m: { model?: unknown } | null) => m?.model === model))
      return `${space} has not allowed the model ${model} of ${provider}`;
    if ((p.private || p.dataClass !== 'public') && !(e.trains === 'no' && e.signed))
      return `${space} has no signed statement that ${provider} does not train on its data`;
    if (isLocalOnly(r, space) && !(e['local'] === true && e.signed))
      return `${space} is kept on this Mac, and ${provider} is not`;
    if (profile !== undefined && !mayUse(e, space, profile))
      return `${space} has not allowed the profile ${profile} of ${provider}`;
  }
  return null;
}

/** Whether each of these spaces lets data of this class go to this model. */
export function providerAllowed(
  r: Reader,
  spaces: readonly string[],
  provider: string,
  model: string,
  dataClass: ContextPolicy['dataClass'],
): boolean {
  const context = { spaces: [...spaces], private: false, dataClass };
  return refusal(r, readEntries(r), { provider, model }, context) === null;
}

/** The one filter (R-114). It reads the policy each time, so a change counts from the next attempt. */
export class PolicyFilter {
  readonly #store: () => Store;

  readonly #profiles: Pick<Profiles, 'find'>;
  readonly #vendorHere: (address: string) => boolean;

  constructor(
    store: () => Store,
    profiles: Pick<Profiles, 'find'>,
    vendorHere: (address: string) => boolean = () => false,
  ) {
    this.#store = store;
    this.#profiles = profiles;
    this.#vendorHere = vendorHere;
  }

  /**
   * A model server on a port of this Mac counts as an open endpoint: anybody with an account here can answer in its
   * place while it is down, so no signature opens it for more than public data (R-273). A model of the installation's own
   * runs as its child, on a socket in the data folder.
   */
  #isOpenPort(ref: ModelRef): boolean {
    const p = this.#profiles.find(ref);
    return p?.kind === 'endpoint' && onThisMachine(p.baseUrl) && !this.#vendorHere(p.baseUrl);
  }

  /** One reason or null for each entry. An entry without a profile is asked about the one that it means. */
  #refusals(chain: readonly ModelRef[], p: ContextPolicy): (string | null)[] {
    const profiles = chain.map((ref) => ref.profile ?? this.#profiles.find(ref)?.profile);
    const isPublic = p.dataClass === 'public' && !p.private;
    return this.#store().readTx((r) => {
      const entries = readEntries(r);
      return chain.map((ref, i) => {
        if (!isPublic && this.#isOpenPort(ref))
          return `${ref.provider} listens on a port of this Mac, where it gets public data only`;
        const { provider, model } = ref;
        const profile = profiles[i];
        return refusal(r, entries, { provider, model, ...(profile === undefined ? {} : { profile }) }, p);
      });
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
    return [...this.#store().readTx(readEntries)]
      .filter(([, e]) => e.kind === 'model')
      .map(([key, e]) => ({ key, old: now - e.at > YEAR_MS }));
  }
}
