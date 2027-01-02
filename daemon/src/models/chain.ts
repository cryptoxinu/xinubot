import type { ErrorCode } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import { type Breakers, type Hold, profileKey } from './breakers.ts';
import type { Catalogue } from './catalogue.ts';
import type { Health } from './health.ts';
import { modelName } from './names.ts';
import { EXTRA_USE_OPEN, NOT_IN_PLAN, endOf, planDoors } from './plan-door.ts';
import type { PolicyFilter } from './policy-filter.ts';
import type { PriceBook } from './prices.ts';
import type { EndpointProfile, PlanProfile, Profile, Profiles } from './profiles.ts';
import type { ProxyUsage } from './proxy-usage.ts';
import { isSubscriptionToken } from './secrets.ts';
import { type SwitchMode, isClaudeProxy, switchPolicy } from './switch-policy.ts';
import {
  type Choice,
  type ContentBlock,
  type ContextPolicy,
  EFFORTS,
  type Effort,
  type ModelEntry,
  type ModelRef,
  type ModelRequest,
  type SecretSource,
  type Skipped,
} from './types.ts';

export interface Target {
  ref: ModelRef;
  profile: EndpointProfile;
  entry: ModelEntry;
  key: string | null;
}
/** An entry that nothing stands against. One of a plan is run by the vendor's own program, and never asked here. */
type Open<P extends Profile> = Omit<Target, 'key' | 'profile'> & { profile: P };
/** A sign-in that was left, or would be, because its limit is reached. */
export interface Limited {
  profile: Profile;
  until: number;
}
/** The level asked for, or the nearest one below that the model has; without one below, its lowest. */
export function effortFor(has: readonly Effort[], wanted: Effort): Effort | null {
  const rank = (e: Effort): number => EFFORTS.indexOf(e);
  const rising = [...has].sort((a, b) => rank(a) - rank(b));
  return rising.findLast((e) => rank(e) <= rank(wanted)) ?? rising[0] ?? null;
}

const hasImage = (content: ContentBlock[]): boolean =>
  content.some((b) => b.type === 'image' || (b.type === 'tool_result' && hasImage(b.content)));

/** What this request needs and the model does not have; null when nothing. */
function lacking(p: EndpointProfile, entry: ModelEntry, req: ModelRequest): string | null {
  if (entry.makes === 'pictures' && req.picture === undefined)
    return `${entry.model} makes pictures and answers nothing`;
  if (entry.makes !== 'pictures' && req.picture !== undefined) return `${entry.model} makes no pictures`;
  if (!entry.capabilities.includes('images') && req.messages.some((m) => hasImage(m.content)))
    return `${entry.model} reads no pictures`;
  const vendorTools = req.tools.flatMap((t) => (t.vendorTool === undefined ? [] : [t.vendorTool]));
  const speaks = p.wire === 'anthropic' || p.wire === 'openai';
  return vendorTools.some((v) => !speaks || v.provider !== p.provider)
    ? 'it does not have a tool of another vendor'
    : null;
}

const HELD: Record<Hold['cause'], ['quota' | 'cooling', string]> = {
  quota: ['quota', 'its credit or its limit is used up'],
  limit: ['cooling', 'it is at its rate limit'],
  vendor: ['cooling', 'its vendor is out of capacity'],
};

/** What the row of a plan says can be from before a restore. Its program knows who is signed in. */
export function isSignedOut(p: Profile): boolean {
  const door = p.kind === 'plan_login' ? planDoors.get(p.runtime) : undefined;
  return door === undefined ? p.signInLost : door.signIn(p.profile).step !== 'signed_in';
}

interface ChainOptions {
  proxyUsage: ProxyUsage;
  clock: Pick<Clock, 'now'>;
  profiles: Profiles;
  breakers: Breakers;
  prices: PriceBook;
  catalogue: Catalogue;
  filter: PolicyFilter;
  health: Health;
  secrets: () => SecretSource;
  /** The owner has signed that this plan costs nothing beside its price, and nothing since has shown otherwise. */
  isPlanOnly: (p: Pick<PlanProfile, 'runtime' | 'profile'>) => boolean;
  /** What the owner chose for several plans of one company, as it is now. */
  switching: () => SwitchMode;
}

export class Chain {
  readonly #o: ChainOptions;

  constructor(o: ChainOptions) {
    this.#o = o;
  }

  /** The profile's key, or null for a server without one. */
  async key(p: EndpointProfile): Promise<string | null> {
    if (p.auth === 'none') return null;
    const key = await this.#o.secrets().get(p.keyName);
    if (isSubscriptionToken(key, p.wire))
      throw new XinuError('invalid_argument', `the key of ${p.profile} is a sign-in token, not an API key`);
    return key;
  }

  /** What stands in the way of a request to this entry now; without `req`, whatever the request is. Changes nothing. */
  look(asked: ModelRef, policy: ContextPolicy, req: ModelRequest): Open<EndpointProfile> | Skipped;
  look(asked: ModelRef, policy: ContextPolicy): Open<Profile> | Skipped;
  look(asked: ModelRef, policy: ContextPolicy, req?: ModelRequest): Open<Profile> | Skipped {
    const { profiles, breakers, prices, catalogue, filter } = this.#o;
    let ref = asked;
    const skip = (why: Skipped['why'], detail: string, until?: number): Skipped => ({
      ...{ ref, why, detail },
      ...(until === undefined ? {} : { until }),
    });
    const p = profiles.find(asked);
    if (p !== null) ref = { provider: asked.provider, model: asked.model, profile: p.profile };
    const [no] = filter.reasons([asked], policy);
    if (no !== undefined) return skip('policy', no);
    if (p === null) {
      const fault = profiles.read().faults.find((f) => f.profile === asked.profile);
      return skip('auth', fault?.why ?? 'there is no such profile in use');
    }
    if (p.paused) return skip('paused', 'the owner has paused it');
    if (isSignedOut(p)) return skip('auth', 'it needs a new sign-in');
    if (p.kind === 'plan_login' && !this.#o.isPlanOnly(p)) return skip('policy', EXTRA_USE_OPEN);
    if (req !== undefined && p.kind === 'plan_login') {
      // A plan is run by the vendor's own program, not asked here — but when its limit has just held it at a breaker,
      // the owner's next model must say so (the limit and its reset), not the generic "its program runs it" line, which
      // would read as the wrong reason for the switch (LN-6).
      const held = breakers.hold(p);
      if (held !== null) return skip(...HELD[held.cause], held.until);
      return skip('unsupported', 'a plan is used by the program of its vendor alone');
    }
    const found = catalogue.lookup(p, ref.model);
    if (found.state === 'retired') return skip('model', found.detail);
    if (found.state === 'unknown') return skip('model', `nothing is known about ${ref.model} there`);
    const { entry } = found;
    if (entry.notInPlan === true) return skip('model', NOT_IN_PLAN);
    const lacks = req === undefined || p.kind === 'plan_login' ? null : lacking(p, entry, req);
    if (lacks !== null) return skip('unsupported', lacks);
    const hold = breakers.hold(p);
    if (hold !== null) return skip(...HELD[hold.cause], hold.until);
    const reset = this.#o.proxyUsage.until(p);
    if (reset !== undefined) return skip('quota', 'its limit is used up', reset);
    if (p.kind === 'endpoint' && !prices.priced(ref))
      return skip('price', `there is no price for ${ref.model}`);
    return { ref, profile: p, entry };
  }

  /** Decides about one entry, just before its attempt. Throws only for a key that must never be used. */
  async target(asked: ModelRef, req: ModelRequest): Promise<Target | Skipped> {
    const { profiles, catalogue } = this.#o;
    const health: Pick<Health, 'set'> = req.aside === true ? { set: () => undefined } : this.#o.health;
    const p = profiles.find(asked);
    if (p !== null && !p.paused) catalogue.want(p);
    const seen = this.look(asked, req.policy, req);
    if ('why' in seen) {
      if (p === null && asked.profile !== undefined) {
        const fault = profiles.read().faults.find((f) => f.profile === asked.profile);
        if (fault !== undefined)
          health.set(profileKey({ ...asked, profile: fault.profile }), 'misconfigured', fault.why);
      } else if (p !== null && seen.why === 'model' && catalogue.lookup(p, asked.model).state === 'retired')
        health.set(`${profileKey(p)}/${asked.model}`, 'retired', seen.detail);
      else if (seen.why === 'price')
        health.set(`${asked.provider}/${asked.model}`, 'unpriced', `${seen.detail}, so it is not used.`);
      return seen;
    }
    const { profile, ref } = seen;
    health.set(`${ref.provider}/${ref.model}`, 'ok', '');
    try {
      return { ...seen, key: await this.key(profile) };
    } catch (e) {
      if (e instanceof XinuError && e.code === 'invalid_argument') {
        health.set(profileKey(profile), 'misconfigured', e.message);
        throw e;
      }
      if (req.aside !== true) this.signInLost(profile, 'there is no key');
      return { ref, why: 'auth', detail: 'there is no key for it' };
    }
  }

  /** Those of these entries whose limit is reached. */
  limited(refs: readonly ModelRef[]): Limited[] {
    return refs.flatMap((ref) => {
      const profile = this.#o.profiles.find(ref);
      if (profile === null) return [];
      const until = this.#o.breakers.limited(profile) ?? this.#o.proxyUsage.until(profile);
      return until === undefined ? [] : [{ profile, until }];
    });
  }
  /** A connection can fail after the chain was chosen. Manual still holds for the next address. */
  proxyFallback(passed: readonly Skipped[], next: Target): Skipped | null {
    if (!isClaudeProxy(next.profile) || passed.length === 0) return null;
    const away = passed.flatMap(({ ref }) => {
      const p = this.#o.profiles.find(ref);
      return p !== null && p.profile !== next.profile.profile && isClaudeProxy(p) ? [p] : [];
    });
    return this.#isNoOther(away, next);
  }

  /** Why this entry may not take over from those that have reached their limit (R-148). */
  barred(limited: readonly Limited[], { ref, profile }: Open<Profile>): Skipped | null {
    if (limited.length === 0) return null;
    const [to, mode] = [endOf(profile), this.#o.switching()];
    for (const from of limited) {
      const { policy, reason = '' } = switchPolicy(endOf(from.profile), to, 'limit', mode);
      if (policy !== 'automatic') return { ref, why: 'limit', detail: reason, until: from.until };
    }
    return null;
  }

  /**
   * Why this entry may not take over from those that are out for another reason than a limit: paused, signed out, without
   * the word on its bill, or with a vendor that is away. The same login twice is one account then as well, and what is not
   * known to be another one is none where the owner lets Xinu Bot switch by itself (R-148).
   */
  #isNoOther(away: readonly Profile[], { ref, profile }: Open<Profile>): Skipped | null {
    if (away.length === 0) return null;
    const [to, mode] = [endOf(profile), this.#o.switching()];
    for (const from of away) {
      const { policy, reason = '' } = switchPolicy(endOf(from), to, 'unavailable', mode);
      if (policy === 'not_allowed') return { ref, why: 'policy', detail: reason };
    }
    return null;
  }

  /** The chain with every profile written out. None of it goes around a limit, or to an account that may be the same. */
  choices(chain: readonly ModelRef[], policy: ContextPolicy): Choice[] {
    const all = this.#o.profiles.read().profiles;
    const limited: Limited[] = [];
    const away: Profile[] = [];
    return chain.flatMap((c) => {
      const own = all.filter((p) => c.profile === undefined && p.provider === c.provider);
      const refs = own.length === 0 ? [c] : own.map((p) => ({ ...c, profile: p.profile }));
      return refs.map((asked): Choice => {
        const seen = this.look(asked, policy);
        const isOut = 'why' in seen;
        const skipped = isOut ? seen : (this.barred(limited, seen) ?? this.#isNoOther(away, seen));
        limited.push(...this.limited([seen.ref]));
        const from = isOut && isAway(seen) ? this.#o.profiles.find(seen.ref) : null;
        if (from !== null) away.push(from);
        return { ref: seen.ref, ...(skipped === null ? {} : { skipped }) };
      });
    });
  }

  signInLost(p: Profile, why: string): void {
    this.#o.breakers.trip(p, 'sign_in', 'auth');
    this.#o.health.set(profileKey(p), 'sign_in_lost', `${p.provider} does not accept this sign-in: ${why}.`);
  }

  /**
   * What stood against these entries, as it is now. The holds are read again, so that this answer and the next one name
   * the same time.
   */
  explained(skips: readonly Skipped[]): Skipped[] {
    const { profiles, breakers } = this.#o;
    return skips.map((s): Skipped => {
      if (!['cooling', 'quota', 'failed'].includes(s.why)) return s;
      const p = profiles.find(s.ref);
      const hold = p === null ? null : breakers.hold(p);
      if (hold === null) {
        const until = p === null ? undefined : this.#o.proxyUsage.until(p);
        return { ref: s.ref, why: s.why, detail: s.detail, ...(until === undefined ? {} : { until }) };
      }
      const [why, own] = HELD[hold.cause];
      // The time is that of the hold, so its own reason goes with it, whatever this request ended with.
      return {
        ref: s.ref,
        why,
        detail: s.why === 'failed' ? `${s.detail}, and ${own}` : own,
        until: hold.until,
      };
    });
  }

  /** Those that are only held back, and no longer than this; `ms`: until all of them can be asked. */
  soon(skips: readonly Skipped[], within: number): { skips: Skipped[]; ms: number } {
    const now = this.#o.clock.now();
    const waits = skips.flatMap((s) => {
      const p = ['cooling', 'failed'].includes(s.why) ? this.#o.profiles.find(s.ref) : null;
      // A plan is not asked here, whatever holds it.
      const hold = p === null || p.kind === 'plan_login' ? null : this.#o.breakers.hold(p);
      const ms = (hold?.until ?? Infinity) - now;
      return ms <= within ? [{ s, ms }] : [];
    });
    return { skips: waits.map(({ s }) => s), ms: Math.max(0, ...waits.map(({ ms }) => ms)) };
  }

  /**
   * The one error for a chain that gave no answer; `codes` has that of each request that failed. The time it names is
   * that of the entry that is back first.
   */
  exhausted(
    skips: readonly Skipped[],
    codes: ReadonlyMap<Skipped, ErrorCode>,
    req: ModelRequest,
  ): { code: ErrorCode; detail: string; ref?: ModelRef; skipped: Skipped[] } {
    const skipped = this.explained(skips);
    const rest = skipped.filter((s) => s.why !== 'policy');
    // It may see the talk. What is missing is a word of the owner on what it costs, which is no matter of privacy.
    const unsaid = rest.length === 0 ? skipped.find((s) => s.detail === EXTRA_USE_OPEN) : undefined;
    if (unsaid !== undefined) {
      const detail = `${modelName(unsaid.ref.model)} ${EXTRA_USE_OPEN}. You give it with that sign-in, where your models are.`;
      return { code: 'provider_not_allowed', detail, ref: unsaid.ref, skipped };
    }
    if (rest.length === 0) {
      const { spaces, dataClass, private: secret } = req.policy;
      const what = `${dataClass} data${secret ? ', private,' : ''} of ${spaces.join(', ') || 'no known space'}`;
      const reasons = [...new Set(skipped.map((s) => s.detail))].join('; ') || 'the request names none';
      return { code: 'provider_not_allowed', detail: `No provider may see ${what}: ${reasons}.`, skipped };
    }
    const first = rest
      .filter((s) => s.until !== undefined)
      .sort((a, b) => (a.until ?? 0) - (b.until ?? 0))[0];
    const free = rest.findLast((s) => s.why === 'failed' || (s.why === 'cooling' && s.until === undefined));
    // A shorter request helps at once, whatever became of the models with room.
    const small = rest.find((s) => s.why === 'too_long');
    const chosen =
      small ?? free ?? first ?? ORDER.flatMap((w) => rest.filter((s) => s.why === w))[0] ?? rest[0];
    const from = chosen === undefined ? undefined : skips[skipped.indexOf(chosen)];
    const code =
      (chosen?.why === 'failed' && from !== undefined ? codes.get(from) : undefined) ??
      CODES[chosen?.why ?? 'left_out'];
    const all = skipped.map((s) => {
      const till = s.until === undefined ? '' : ` until ${new Date(s.until).toISOString()}`;
      return `${nameOf(s.ref)} ${s.ref.model}: ${s.detail.replace(/\.$/, '')}${till}`;
    });
    const back =
      first?.until === undefined
        ? ''
        : ` First back: ${nameOf(first.ref)} at ${new Date(first.until).toISOString()}.`;
    return {
      ...{ code, detail: `No model answered. ${all.join('; ')}.${back}`, skipped },
      ...(chosen === undefined ? {} : { ref: chosen.ref }),
    };
  }
}

/** Whether the whole sign-in is out, and not one model of it, and not because the space may not use it. */
const isAway = ({ why, detail }: Skipped): boolean =>
  ['paused', 'auth', 'cooling'].includes(why) || detail === EXTRA_USE_OPEN;
const nameOf = (r: ModelRef): string => (r.profile === undefined ? r.provider : `${r.provider}/${r.profile}`);
const ORDER: readonly Skipped['why'][] = [
  'quota',
  'limit',
  'auth',
  'paused',
  'price',
  'unsupported',
  'model',
];
const CODES: Record<Skipped['why'], ErrorCode> = {
  ...{ policy: 'provider_not_allowed', paused: 'provider_auth', auth: 'provider_auth' },
  ...{ cooling: 'provider_capacity', quota: 'provider_quota', limit: 'provider_quota' },
  // The choice of the part above leaves nothing: neither a policy nor a provider is in the way.
  left_out: 'conflict',
  ...{
    price: 'price_unknown',
    unsupported: 'unsupported',
    too_long: 'context_too_long',
    model: 'provider_error',
    failed: 'provider_error',
    declined: 'provider_error',
  },
};
