import type { ErrorCode } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import { type Breakers, profileKey, vendorKey } from './breakers.ts';
import type { Catalogue } from './catalogue.ts';
import type { Health } from './health.ts';
import type { PolicyFilter } from './policy-filter.ts';
import type { PriceBook } from './prices.ts';
import type { Profile, Profiles } from './profiles.ts';
import { isSubscriptionToken } from './secrets.ts';
import { type ContentBlock, EFFORTS, type Effort } from './types.ts';
import type { ModelEntry, ModelRef, ModelRequest, SecretSource } from './types.ts';

export interface Target {
  ref: ModelRef;
  profile: Profile;
  entry: ModelEntry;
  key: string | null;
}
/** Why an entry of the chain gets no request now. */
export interface Skip {
  ref: ModelRef;
  why: 'policy' | 'cooling' | 'quota' | 'auth' | 'price' | 'unsupported' | 'model';
  detail: string;
  until?: number;
}

/** The level asked for, or the nearest one below that the model has; without one below, its lowest. */
export function effortFor(has: readonly Effort[], wanted: Effort): Effort | null {
  const rank = (e: Effort): number => EFFORTS.indexOf(e);
  const rising = [...has].sort((a, b) => rank(a) - rank(b));
  return rising.findLast((e) => rank(e) <= rank(wanted)) ?? rising[0] ?? null;
}

const hasImage = (content: ContentBlock[]): boolean =>
  content.some((b) => b.type === 'image' || (b.type === 'tool_result' && hasImage(b.content)));

interface ChainOptions {
  clock: Clock;
  profiles: Profiles;
  breakers: Breakers;
  prices: PriceBook;
  catalogue: Catalogue;
  filter: PolicyFilter;
  health: Health;
  secrets: () => SecretSource;
}

export class Chain {
  readonly #o: ChainOptions;

  constructor(o: ChainOptions) {
    this.#o = o;
  }

  /** The profile's key, or null for a server without one. */
  async key(p: Profile): Promise<string | null> {
    if (p.auth === 'none') return null;
    const key = await this.#o.secrets().get(p.keyName);
    if (isSubscriptionToken(key, p.wire))
      throw new XinuError('invalid_argument', `the key of ${p.profile} is a sign-in token, not an API key`);
    return key;
  }

  /** Decides about one entry, just before its attempt. Throws only for a key that must never be used. */
  async target(asked: ModelRef, req: ModelRequest): Promise<Target | Skip> {
    const { profiles, breakers, prices, catalogue, filter, health, clock } = this.#o;
    const skip = (why: Skip['why'], detail: string, until?: number): Skip => ({
      ...{ ref: asked, why, detail },
      ...(until === undefined ? {} : { until }),
    });
    if (filter.allowed([asked], req.policy).length === 0)
      return skip('policy', 'the policy does not allow it');
    const p = profiles.find(asked);
    if (p === null || p.paused) return skip('auth', `${asked.provider} has no such profile in use`);
    const ref = { provider: asked.provider, model: asked.model, profile: p.profile };
    if (p.signInLost) return skip('auth', `${p.profile} needs a new sign-in`);
    const found = catalogue.lookup(p, ref.model);
    if (found.state === 'retired') {
      catalogue.retired(p, ref.model);
      return skip('model', `${ref.provider} no longer lists ${ref.model}`);
    }
    if (found.state === 'unknown')
      return skip('model', `nothing is known about ${ref.model} at ${ref.provider}`);
    const { entry } = found;
    if (!entry.capabilities.includes('images') && req.messages.some((m) => hasImage(m.content)))
      return skip('unsupported', `${ref.model} reads no pictures`);
    const foreign = req.tools.find(
      (t) => t.vendorTool !== undefined && t.vendorTool.provider !== ref.provider,
    );
    const speaks = p.wire === 'anthropic' || p.wire === 'openai';
    if (foreign !== undefined || (!speaks && req.tools.some((t) => t.vendorTool !== undefined)))
      return skip('unsupported', `${ref.provider} does not have a tool of another vendor`);
    const open = [breakers.open(profileKey(p)), breakers.open(vendorKey(p))]
      .filter((b) => b !== null)
      .sort((a, b) => b.until - a.until)[0];
    if (open !== undefined)
      return skip(open.state === 'quota' ? 'quota' : 'cooling', `${profileKey(p)} is left alone`, open.until);
    if (!prices.priced(ref)) {
      health.set(`${ref.provider}/${ref.model}`, 'unpriced', `${ref.model} has no price, so it is not used.`);
      return skip('price', `there is no price for ${ref.model} at ${ref.provider}`);
    }
    health.set(`${ref.provider}/${ref.model}`, 'ok', '');
    try {
      return { ref, profile: p, entry, key: await this.key(p) };
    } catch (e) {
      if (e instanceof XinuError && e.code === 'invalid_argument') {
        health.set(profileKey(p), 'misconfigured', e.message);
        throw e;
      }
      this.signInLost(p, 'there is no key');
      return skip('auth', `there is no key for ${profileKey(p)}`, clock.now());
    }
  }

  signInLost(p: Profile, why: string): void {
    this.#o.breakers.trip(profileKey(p), 'sign_in_lost', 'auth');
    this.#o.health.set(profileKey(p), 'sign_in_lost', `${p.provider} does not accept this sign-in: ${why}.`);
  }

  /** The one error for a chain in which no entry got a request. */
  nothingSent(skips: Skip[], req: ModelRequest): { code: ErrorCode; detail: string } {
    const { spaces, dataClass, private: secret } = req.policy;
    const rest = skips.filter((s) => s.why !== 'policy');
    if (rest.length === 0) {
      const reasons = this.#o.filter.reasons(req.chain, req.policy).join('; ') || 'the chain is empty';
      const what = `${dataClass} data${secret ? ', private,' : ''} of ${spaces.join(', ') || 'no known space'}`;
      return { code: 'provider_not_allowed', detail: `No provider may see ${what}: ${reasons}.` };
    }
    const of = (why: Skip['why']): Skip[] => rest.filter((s) => s.why === why);
    const codes = [
      ...[['cooling', 'provider_capacity'] as const, ['quota', 'provider_quota'] as const],
      ...[['auth', 'provider_auth'] as const, ['price', 'price_unknown'] as const],
      ...[['unsupported', 'unsupported'] as const, ['model', 'provider_error'] as const],
    ];
    const [why, code] = codes.find(([w]) => of(w).length > 0) ?? (['model', 'provider_error'] as const);
    const until = [...of('cooling'), ...of('quota')].flatMap((s) => (s.until === undefined ? [] : [s.until]));
    const when =
      until.length === 0 ? '' : ` The earliest is free at ${new Date(Math.min(...until)).toISOString()}.`;
    return {
      code,
      detail: `${of(why)
        .map((s) => s.detail)
        .join('; ')}.${when}`,
    };
  }
}
