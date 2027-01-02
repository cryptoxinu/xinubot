import type { Json } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Reader } from '../engine/rows.ts';
import type { Store, Tx } from '../store/index.ts';
import { ON_A_SOCKET, socketPath } from './local-socket.ts';
import {
  type ConfiguredModel,
  type ConfiguredPlan,
  type ConfiguredProvider,
  type ModelRef,
  PLAN_RUNTIMES,
  type PlanRuntime,
  type Wire,
} from './types.ts';
import { canSwitch, isClaudeProxy } from './switch-policy.ts';
import { SHIPPED, type VendorList, modelsOfPlan } from './vendor-list.ts';

/** One sign-in at a provider: a row of `accounts` of kind `provider`, with `config.provider` as its settings. */
export type Profile = EndpointProfile | PlanProfile;
interface SignIn {
  provider: string;
  profile: string;
  models: ConfiguredModel[];
  /** What the owner calls the limit it draws on; null when they did not say. */
  allowance: string | null;
  paused: boolean;
  signInLost: boolean;
  /** Counts the changes of the row, and those of what its key stands for. */
  rev: number;
  binding: number;
}
/** An address that the daemon itself asks, with a key or without one. */
export interface EndpointProfile extends SignIn {
  kind: 'endpoint';
  wire: Wire;
  baseUrl: string;
  /** A private transport. An Anthropic proxy still sends the request off this machine. */
  socket?: string;
  auth: 'api_key' | 'none';
  keyName: string;
}
/** The owner's plan at a vendor. Only the vendor's own program uses it, so there is nothing here to send a request with. */
export interface PlanProfile extends SignIn {
  kind: 'plan_login';
  runtime: PlanRuntime;
}

/** A private connection to a proxy says nothing about where it runs the model. */
export const runsHere = (p: Profile | null): p is EndpointProfile & { socket: string } =>
  p?.kind === 'endpoint' && p.wire === 'openai_compatible' && p.socket !== undefined;

/** Where each vendor itself answers. */
export const OWN_ADDRESS: Partial<Record<Wire, string>> = {
  anthropic: 'https://api.anthropic.com/v1',
  openai: 'https://api.openai.com/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta',
};
const PLAN_FIELDS: readonly string[] = ['slug', 'kind', 'runtime', 'models', 'allowance'];
const WIRES: readonly string[] = ['anthropic', 'openai', 'google', 'openai_compatible'];
export const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

const bad = (why: string): never => {
  throw new XinuError('invalid_argument', why);
};

/** An address that no resolver sends anywhere else. */
export function isLoopback(address: string): boolean {
  const host = new URL(address).hostname;
  return ['localhost', '[::1]'].includes(host) || /^127(\.\d+){3}$/.test(host);
}

/**
 * Whether an address is a port of this machine, which every account on it can reach, and take while nobody holds it. A
 * name of the owner's own that leads here is not known for one: with `https` the server must prove that name.
 */
export function onThisMachine(address: string): boolean {
  const host = new URL(address).hostname.replace(/\.$/, '');
  return (
    isLoopback(address) ||
    ['localhost', '0.0.0.0', '[::]', '[::ffff:0:0]'].includes(host) ||
    host.endsWith('.localhost') ||
    /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/.test(host)
  );
}

/** `https`, or `http` to this machine. No user, query or fragment, so that nothing secret hides in an address. */
export function checkedAddress(address: string): string {
  const u = URL.parse(address) ?? bad('the base address is not an address');
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLoopback(u.href)))
    bad('the base address must be https, or http on this machine');
  if (u.username !== '' || u.password !== '' || u.search !== '' || u.hash !== '')
    bad('the base address must be a plain address');
  return u.href.replace(/\/+$/, '');
}

function readModel(v: unknown): ConfiguredModel {
  const m = v as Partial<ConfiguredModel> | null;
  const count = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) > 0;
  if (typeof m?.id !== 'string' || m.id === '' || !count(m.contextTokens) || !count(m.maxOutputTokens))
    return bad('a configured model needs its id, contextTokens and maxOutputTokens');
  return {
    ...{ id: m.id, contextTokens: m.contextTokens, maxOutputTokens: m.maxOutputTokens },
    capabilities: Array.isArray(m.capabilities) ? m.capabilities : [],
    ...(Array.isArray(m.efforts) ? { efforts: m.efforts } : {}),
  };
}

interface AccountRow {
  id: string;
  config: Json;
  paused: boolean;
  state: string;
  rev: number;
  binding: number;
}

function readProfile(row: AccountRow, list: VendorList): Profile {
  const c: Partial<Record<keyof ConfiguredProvider | keyof ConfiguredPlan, unknown>> =
    (row.config as { provider?: object } | null)?.provider ?? {};
  const { slug, kind, wire, baseUrl, socket, auth = 'api_key', keyName, models = [], allowance = null } = c;
  if (typeof slug !== 'string' || !SLUG.test(slug)) return bad('the slug is not valid');
  if (allowance !== null && (typeof allowance !== 'string' || !SLUG.test(allowance)))
    return bad('the name of the allowance is not valid');
  const signIn: SignIn = {
    ...{ provider: slug, profile: row.id, allowance },
    models: Array.isArray(models) ? models.map(readModel) : [],
    ...{ paused: row.paused, signInLost: row.state === 'needs_sign_in' },
    ...{ rev: row.rev, binding: row.binding },
  };
  if (kind === 'plan_login') {
    const more = Object.keys(c).filter((k) => !PLAN_FIELDS.includes(k));
    if (more.length > 0) return bad(`a plan sign-in holds no ${more.join(', ')}`);
    const runtime = PLAN_RUNTIMES.find((r) => r === c.runtime);
    if (runtime === undefined) return bad('there is no such program for a plan sign-in');
    // One that was added from the apps names none: it offers what its vendor publishes, until its program says more.
    const offered = signIn.models.length > 0 ? signIn.models : modelsOfPlan(list, runtime);
    if (offered.length === 0) return bad('a plan sign-in needs the models that it offers');
    return { ...signIn, models: offered, kind, runtime };
  }
  if (kind !== undefined && kind !== 'endpoint') return bad('there is no such kind of sign-in');
  if (typeof wire !== 'string' || !WIRES.includes(wire)) return bad('there is no such wire format');
  if (auth !== 'api_key' && auth !== 'none') return bad('auth is api_key or none');
  if (socket !== undefined) {
    if (wire !== 'openai_compatible' && wire !== 'anthropic')
      return bad('a socket speaks the compatible or Anthropic format');
    if (baseUrl !== undefined) return bad('a model has a socket or an address, not both');
    return {
      ...{ ...signIn, kind: 'endpoint', wire, baseUrl: ON_A_SOCKET, socket: socketPath(socket), auth },
      keyName: typeof keyName === 'string' ? keyName : `provider.${slug}.${row.id}`,
    };
  }
  const address = typeof baseUrl === 'string' ? baseUrl : OWN_ADDRESS[wire as Wire];
  if (address === undefined) return bad('a compatible endpoint needs a base address');
  const url = checkedAddress(address);
  const proxy = isClaudeProxy({ kind: 'endpoint', provider: slug, wire });
  if (proxy && (auth !== 'api_key' || !url.startsWith('https://')))
    return bad('a Claude proxy needs a private socket or HTTPS and a key');
  return {
    ...{ ...signIn, kind: 'endpoint', wire: wire as Wire, baseUrl: url, auth },
    keyName: typeof keyName === 'string' ? keyName : `provider.${slug}.${row.id}`,
  };
}

/**
 * Whose program a row signs in at, and under which slug. It also knows a sign-in that has no models yet, which nobody can
 * choose and which `Profiles` therefore calls a fault. Null: the row is no plan's, or on its way out.
 */
export function planSignInOf(
  store: Store,
  account: string,
): { runtime: PlanRuntime; provider: string } | null {
  const row = store.readTx((r) =>
    r
      .prepare("SELECT config FROM accounts WHERE id = ? AND kind = 'provider' AND state <> 'removing'")
      .get([account]),
  );
  if (row === undefined) return null;
  const c = (JSON.parse(String(row['config'])) as { provider?: Partial<ConfiguredPlan> }).provider;
  const runtime = PLAN_RUNTIMES.find((x) => x === c?.runtime);
  if (c?.kind !== 'plan_login' || runtime === undefined || typeof c.slug !== 'string') return null;
  return { runtime, provider: c.slug };
}

/** A restore ends every sign-in, and marks its row so. */
export const needsSignIn = (r: Reader, account: string): boolean =>
  r.prepare("SELECT 1 FROM accounts WHERE id = ? AND state = 'needs_sign_in'").get([account]) !== undefined;
/** The owner has signed in to a plan anew, so that mark goes. Without this nothing would ever choose it again. */
export function signedInAgain(t: Tx, account: string): void {
  t.prepare(
    `UPDATE accounts SET state = 'ok', rev = rev + 1, binding = binding + 1
     WHERE id = ? AND kind = 'provider' AND state = 'needs_sign_in'`,
  ).run([account]);
}

/** What a request to it reaches: an address, or the program of a plan. */
const reachOf = (p: Profile): string =>
  p.kind === 'plan_login' ? `plan:${p.runtime}` : `${p.wire} ${p.socket ?? p.baseUrl}`;
/** Reads the profiles from the database each time, so that a change counts from the next attempt. */
export class Profiles {
  readonly #store: () => Store;
  readonly #released: readonly Wire[];
  readonly #list: VendorList;
  readonly #canReach: (p: EndpointProfile) => boolean;

  constructor(
    store: () => Store,
    released: readonly Wire[],
    list: VendorList = SHIPPED,
    canReach: (p: EndpointProfile) => boolean = () => true,
  ) {
    this.#canReach = canReach;
    this.#store = store;
    this.#released = released;
    this.#list = list;
  }

  read(): { profiles: Profile[]; faults: { profile: string; why: string }[] } {
    const rows = this.#store().readTx((r) =>
      r
        .prepare(
          `SELECT id, config, paused, state, rev, binding FROM accounts
           WHERE kind = 'provider' AND state <> 'removing' ORDER BY created_at, id`,
        )
        .all(),
    );
    const profiles: Profile[] = [];
    const faults: { profile: string; why: string }[] = [];
    for (const row of rows) {
      const id = String(row['id']);
      try {
        const config = JSON.parse(String(row['config'])) as Json;
        const p = readProfile(
          {
            ...{ id, config, paused: row['paused'] === 1, state: String(row['state']) },
            ...{ rev: Number(row['rev']), binding: Number(row['binding']) },
          },
          this.#list,
        );
        if (p.kind === 'endpoint' && !this.#released.includes(p.wire))
          bad(`the adapter for ${p.wire} is not released`);
        // Restored rows also go through here, before even the first catalogue lookup or key check.
        if (p.kind === 'endpoint' && !this.#canReach(p))
          bad('a model on this computer is another person’s, so your bots cannot use it');
        // One slug is one bill: prices, credit and use are kept by it.
        const first = profiles.find((x) => x.provider === p.provider);
        if (first !== undefined && reachOf(first) !== reachOf(p))
          bad(`${p.provider} already stands for another address, so this one needs a slug of its own`);
        profiles.push(p);
      } catch (e) {
        faults.push({ profile: id, why: e instanceof XinuError ? e.message : 'the settings are not valid' });
      }
    }
    return { profiles, faults };
  }

  /**
   * A second plan of a company whose terms allow one (R-714). The one that was added first is the one, also while it is
   * paused, signed out or at its limit: only the owner changes that, by taking it away.
   */
  isSecondPlan = (p: Profile): boolean =>
    p.kind === 'plan_login' &&
    !canSwitch(p.runtime) &&
    this.read().profiles.find((x) => x.kind === 'plan_login' && x.runtime === p.runtime)?.profile !==
      p.profile;

  /** The one address of a provider. */
  endpoint = (provider: string): string | null => {
    const p = this.read().profiles.find((x) => x.provider === provider);
    return p?.kind === 'endpoint' ? p.baseUrl : null;
  };

  /** The profile that a reference means. */
  find(ref: ModelRef): Profile | null {
    const own = this.read().profiles.filter((p) => p.provider === ref.provider);
    if (ref.profile !== undefined) return own.find((p) => p.profile === ref.profile) ?? null;
    return own.find((p) => !p.paused) ?? null;
  }
}
