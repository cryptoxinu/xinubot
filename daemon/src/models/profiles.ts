import type { Json } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Store } from '../store/index.ts';
import type { ConfiguredModel, ConfiguredProvider, ModelRef, Wire } from './types.ts';

/** One sign-in at a provider: a row of `accounts` of kind `provider`, with `config.provider` as its settings. */
export interface Profile {
  provider: string;
  profile: string;
  wire: Wire;
  baseUrl: string;
  auth: 'api_key' | 'none';
  keyName: string;
  models: ConfiguredModel[];
  paused: boolean;
  signInLost: boolean;
  /** Counts the changes of the row, and those of what its key stands for. */
  rev: number;
  binding: number;
}

/** Where each vendor itself answers. */
export const OWN_ADDRESS: Partial<Record<Wire, string>> = {
  anthropic: 'https://api.anthropic.com/v1',
  openai: 'https://api.openai.com/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta',
};
const WIRES: readonly string[] = ['anthropic', 'openai', 'google', 'openai_compatible'];
export const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

const bad = (why: string): never => {
  throw new XinuError('invalid_argument', why);
};

/** `https`, or `http` to this machine. No user, query or fragment, so that nothing secret hides in an address. */
function checkedAddress(address: string): string {
  const u = URL.parse(address) ?? bad('the base address is not an address');
  const loopback = ['localhost', '[::1]'].includes(u.hostname) || /^127(\.\d+){3}$/.test(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback))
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

function readProfile(row: AccountRow): Profile {
  const c: Partial<Record<keyof ConfiguredProvider, unknown>> =
    (row.config as { provider?: object } | null)?.provider ?? {};
  const { slug, wire, baseUrl, auth = 'api_key', keyName, models = [] } = c;
  if (typeof slug !== 'string' || !SLUG.test(slug)) return bad('the slug is not valid');
  if (typeof wire !== 'string' || !WIRES.includes(wire)) return bad('there is no such wire format');
  if (auth !== 'api_key' && auth !== 'none') return bad('auth is api_key or none');
  const address = typeof baseUrl === 'string' ? baseUrl : OWN_ADDRESS[wire as Wire];
  if (address === undefined) return bad('a compatible endpoint needs a base address');
  return {
    ...{ provider: slug, profile: row.id, wire: wire as Wire, baseUrl: checkedAddress(address), auth },
    keyName: typeof keyName === 'string' ? keyName : `provider.${slug}.${row.id}`,
    models: Array.isArray(models) ? models.map(readModel) : [],
    ...{ paused: row.paused, signInLost: row.state === 'needs_sign_in' },
    ...{ rev: row.rev, binding: row.binding },
  };
}

/** Reads the profiles from the database each time, so that a change counts from the next attempt. */
export class Profiles {
  readonly #store: () => Store;
  readonly #released: readonly Wire[];

  constructor(store: () => Store, released: readonly Wire[]) {
    this.#store = store;
    this.#released = released;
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
        const p = readProfile({
          ...{ id, config, paused: row['paused'] === 1, state: String(row['state']) },
          ...{ rev: Number(row['rev']), binding: Number(row['binding']) },
        });
        if (!this.#released.includes(p.wire)) bad(`the adapter for ${p.wire} is not released`);
        // One slug is one bill: prices, credit and use are kept by it.
        const first = profiles.find((x) => x.provider === p.provider);
        if (first !== undefined && (first.wire !== p.wire || first.baseUrl !== p.baseUrl))
          bad(`${p.provider} already stands for another address, so this one needs a slug of its own`);
        profiles.push(p);
      } catch (e) {
        faults.push({ profile: id, why: e instanceof XinuError ? e.message : 'the settings are not valid' });
      }
    }
    return { profiles, faults };
  }

  /** The one address of a provider. */
  endpoint = (provider: string): string | null =>
    this.read().profiles.find((p) => p.provider === provider)?.baseUrl ?? null;

  /** The profile that a reference means. */
  find(ref: ModelRef): Profile | null {
    const own = this.read().profiles.filter((p) => p.provider === ref.provider);
    if (ref.profile !== undefined) return own.find((p) => p.profile === ref.profile) ?? null;
    return own.find((p) => !p.paused) ?? null;
  }
}
