import type { Reader } from '../engine/rows.ts';
import { isLocalOnly } from '../policy/settings.ts';
import { itemsInForce } from '../policy/signed-items.ts';
import type { Store } from '../store/index.ts';
import { type Covering, type Uncovered, everyModelIn } from './every-model.ts';
import { isClaudeProxy } from './switch-policy.ts';
import { type Profile, type Profiles, onThisMachine, runsHere } from './profiles.ts';
import { ONE_PLAN_ALONE } from './switch-policy.ts';
import type { ContextPolicy, ModelRef } from './types.ts';

const YEAR_MS = 365 * 24 * 60 * 60_000;

interface Entry {
  dataClasses: unknown;
  kind: unknown;
  trains: unknown;
  /** By the id of the profile: whether this space may use it. */
  profiles: unknown;
  /** The socket of a model or proxy that the owner means by this entry (R-273). */
  socket: unknown;
  models: unknown;
  /** By the id of the profile: that every model of it may be used, within what is said there (R-563). */
  everyModel: unknown;
  /** By the id of the profile: who pays, in an installation on the computer of another person (R-248). */
  paidBy: unknown;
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
          ...{ socket: v?.socket, models: v?.models, everyModel: v?.everyModel, paidBy: v?.paidBy },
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

/** Why the owner's yes for every model of a sign-in does not count for this one, as the end of a sentence. */
const NOT_COVERED: Readonly<Record<Uncovered, string>> = {
  no_yes: '',
  odd_name: ', whose name has characters that no model needs',
  other_place: ', as the sign-in leads to another place than the one that was allowed',
  top: ', which is of the dearest class and has to be named',
  price_unknown: ', whose price is not known',
  dearer: ', which costs more than what was allowed for every model',
  once_dearer: ', which has cost more than what was allowed for every model',
  own_terms: ', whose conditions may differ, for anything but public data',
};

/** Whether the person has said whose account a sign-in is, where that has to be said (R-248). */
type PaidFor = (r: Reader, entry: { paidBy: unknown; signed: boolean }, profile: string) => boolean;

const isPublic = (p: ContextPolicy): boolean => p.dataClass === 'public' && !p.private;

/**
 * Why a provider may not see this context, or null when it may. The entry of every space that contributed must be in
 * force, name the model and list the class; for anything but public data the owner must have signed that the provider does not train on it.
 * Who said a thing and how private it is are two questions, so the label `private` asks for the same on public data.
 * `at`: where the provider answers by its settings, null when no profile in use is meant.
 */
function refusal(
  r: Reader,
  entries: Map<string, Entry>,
  { provider, model, profile }: ModelRef,
  p: ContextPolicy,
  at: { socket: string | null; local: boolean } | null,
  covering: Pick<Covering, 'why'>,
  isPaidFor: PaidFor,
): string | null {
  if (p.dataClass === 'restricted') return 'restricted data goes to no provider';
  if (p.spaces.length === 0) return 'the spaces of the context are not known';
  for (const space of p.spaces) {
    const e = entries.get(`${space}/${provider}`);
    if (e === undefined || e.kind !== 'model') return `${space} has no entry in force for ${provider}`;
    if (!Array.isArray(e.dataClasses) || !e.dataClasses.includes(p.dataClass))
      return `${space} does not allow ${p.dataClass} data at ${provider}`;
    if (!Array.isArray(e.models) || !e.models.some((m: { model?: unknown } | null) => m?.model === model)) {
      const yes = e.signed && profile !== undefined ? everyModelIn(e, profile) : null;
      const ref = { provider, model, ...(profile === undefined ? {} : { profile }) };
      const no = covering.why(yes, ref, isPublic(p));
      if (no !== null) return `${space} has not allowed the model ${model} of ${provider}${NOT_COVERED[no]}`;
    }
    if (!isPublic(p) && !(e.trains === 'no' && e.signed))
      return `${space} has no signed statement that ${provider} does not train on its data`;
    // The consent is for the place that the owner read. Settings that name another one since are no part of it.
    if (at !== null && at.socket !== (e.socket ?? null) && (e.socket !== undefined || !isPublic(p)))
      return `${space} has allowed another place of ${provider} than ${at.socket ?? 'its address'}`;
    if (isLocalOnly(r, space) && !(at?.local === true && typeof e.socket === 'string' && e.signed))
      return `${space} is kept on this Mac, and ${provider} is not`;
    if (profile !== undefined && !mayUse(e, space, profile))
      return `${space} has not allowed the profile ${profile} of ${provider}`;
    if (profile !== undefined && !isPaidFor(r, e, profile))
      return `nobody has confirmed whose account the sign-in at ${provider} is, and who pays for it`;
  }
  return null;
}

/** Some servers pass a model on to its maker, and say so in its name. */
const SAYS_CLOUD = /(?<![a-z])cloud(?![a-z])/iu;
/**
 * Whether this model surely answers on this host. The place decides: the installation's own process on a socket that only
 * its account can answer at (R-273). An address is none, also one that leads here: another account can take a port, and a
 * name can lead elsewhere tomorrow. A name never opens. One that speaks of a cloud closes, as whatever is unsure does.
 */
const isOwnModel = (p: Profile | null, model: string): boolean => runsHere(p) && !SAYS_CLOUD.test(model);
const NO_CLOUD =
  'numbers from Apple Health go only to a model that runs on this host itself, and to none while they are off';

const openPort = (provider: string): string =>
  `${provider} listens on a port of this Mac, which every account here can reach, so it gets public data only. ` +
  'To use it for more, let it listen on a socket in a folder that only this account can open, and name that socket in its settings and in its entry';

/** The models that run here, for a context that no other may see. The filter still says of each whether it may. */
export const ownModelsOf = (profiles: Pick<Profiles, 'read'>): ModelRef[] =>
  profiles
    .read()
    .profiles.flatMap((p) =>
      runsHere(p) && !p.paused
        ? p.models.map(({ id }) => ({ provider: p.provider, model: id, profile: p.profile }))
        : [],
    );

/** The one filter (R-114). It reads the policy each time, so a change counts from the next attempt. */
export class PolicyFilter {
  readonly #store: () => Store;

  readonly #profiles: Pick<Profiles, 'find'>;
  readonly #vendorHere: (address: string) => boolean;
  readonly #covering: Pick<Covering, 'why'>;
  readonly #isHealthOn: (r: Reader) => boolean;
  readonly #isPaidFor: PaidFor;
  readonly #isLocalOffered: () => boolean;
  readonly #isSecondPlan: (p: Profile) => boolean;

  constructor(
    store: () => Store,
    profiles: Pick<Profiles, 'find'>,
    vendorHere: (address: string) => boolean = () => false,
    /** Without it a yes for every model of a sign-in covers none. */
    covering: Pick<Covering, 'why'> = { why: () => 'no_yes' },
    /** Asked of each sign-in. At a computer of the own nobody has to say it. */
    isPaidFor: PaidFor = () => true,
    /** False on the computer of another person, whose ports and memory are not for this (R-250). */
    isLocalOffered: () => boolean = () => true,
    /** Whether the owner's signature for the numbers from Apple Health counts now. Without it no model gets one. */
    isHealthOn: (r: Reader) => boolean = () => false,
    /** One plan too many at a company that allows one. No signature and no choice opens it (R-714). */
    isSecondPlan: (p: Profile) => boolean = () => false,
  ) {
    this.#store = store;
    this.#profiles = profiles;
    this.#covering = covering;
    this.#isPaidFor = isPaidFor;
    this.#isLocalOffered = isLocalOffered;
    this.#vendorHere = vendorHere;
    this.#isHealthOn = isHealthOn;
    this.#isSecondPlan = isSecondPlan;
  }

  /**
   * A model server on a port of this Mac counts as an open endpoint: anybody with an account here can answer in its
   * place while it is down, so no signature opens it for more than public data. A private socket can carry what
   * the owner has allowed in its entry (R-273). Only a local model may answer for a local-only space.
   */
  #isOpenPort(p: Profile | null): boolean {
    if (p?.kind !== 'endpoint' || p.socket !== undefined) return false;
    return onThisMachine(p.baseUrl) && !this.#vendorHere(p.baseUrl);
  }

  /** The same host boundary applies before catalogue discovery and before a model request. */
  canReach(p: Profile | null): boolean {
    const here =
      (p?.kind === 'endpoint' && (p.socket !== undefined || isClaudeProxy(p))) || this.#isOpenPort(p);
    return !here || this.#isLocalOffered();
  }

  /** One reason or null for each entry. An entry without a profile is asked about the one that it means. */
  #refusals(chain: readonly ModelRef[], p: ContextPolicy): (string | null)[] {
    const profiles = chain.map((ref) => this.#profiles.find(ref));
    const second = profiles.map((found) => found !== null && this.#isSecondPlan(found));
    return this.#store().readTx((r) => {
      const entries = readEntries(r);
      const isClosed = p.health && !this.#isHealthOn(r);
      return chain.map((ref, i) => {
        const found = profiles[i] ?? null;
        const { provider, model } = ref;
        // Before any entry is read: no signature, promise, mode or access opens another way (R-642).
        if (isClosed || (p.health && !isOwnModel(found, model))) return NO_CLOUD;
        if (second[i] === true) return ONE_PLAN_ALONE;
        if (!this.canReach(found)) return `${provider} runs on this computer, which is another person's`;
        if (!isPublic(p) && this.#isOpenPort(found)) return openPort(provider);
        const profile = ref.profile ?? found?.profile;
        const socket = found?.kind === 'endpoint' ? (found.socket ?? null) : null;
        const at = found === null ? null : { socket, local: runsHere(found) };
        const asked = { provider, model, ...(profile === undefined ? {} : { profile }) };
        return refusal(r, entries, asked, p, at, this.#covering, this.#isPaidFor);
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
