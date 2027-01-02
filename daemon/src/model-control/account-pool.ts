import { periodsNow } from '../engine/periods.ts';
import type { Reader } from '../engine/rows.ts';
import { ALL, type Scope, amountsBy } from '../engine/usage.ts';
import { ownerZone } from '../engine/zone.ts';
import { givesTo } from '../models/entry.ts';
import type { ModelFacts } from '../models/facts.ts';
import { vendorName } from '../models/names.ts';
import { EXTRA_USE_OPEN, type PlanDoor, endOf, planDoors, roomNow } from '../models/plan-door.ts';
import { tightest } from '../models/proxy-usage.ts';
import {
  CLAUDE_PROXY,
  type SwitchMode,
  accountGroup,
  canSwitch,
  switchPolicy,
} from '../models/switch-policy.ts';
import type {
  ContextPolicy,
  ModelControl,
  ModelRef,
  PlanRuntime,
  ProfileState,
  QuotaCount,
  Skipped,
} from '../models/types.ts';
import { itemsInForce } from '../policy/signed-items.ts';
import type { Clock } from '../ports.ts';
import { HEADROOM_PCT, roomOf } from './balanced.ts';
import { readBounds } from './bounds.ts';
import { signInNames, timeWords, unique } from './labels.ts';

/** How an account of the owner stands. Only the first two are ever asked. */
export type AccountStatus =
  | 'available'
  | 'near_limit'
  /** It rests for a moment: its company is out, or asked for a pause without naming a time of reset. */
  | 'cooling_down'
  | 'exhausted'
  | 'expired'
  | 'signed_out'
  /** Its program is not there or is switched off, or the owner has not said that it costs nothing beside its price. */
  | 'disabled'
  | 'paused';
export interface AccountUsed {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  /** Of a plan always 0: nothing is paid by the request. */
  costMicro: number;
}
/** One account and what is known of it now. What nobody has said is left out, and never guessed. */
export interface AccountState {
  id: string;
  label: string;
  provider: string;
  /** The product as its owner knows it: Claude, ChatGPT. */
  company: string;
  /** The program of a plan. Null: a key, which is paid by use. */
  runtime: PlanRuntime | null;
  claudeProxy?: true;
  status: AccountStatus;
  /** Of its tightest limit. */
  leftPct?: number;
  /** When that limit is full again. */
  resetsAt?: number;
  /** When a rest ends of which nobody knows whether it is a reset. */
  cooldownUntil?: number;
  /** When its sign-in is expected to end. */
  authExpiresAt?: number;
  /** That is within days, and the date stands still although the account is used. */
  endsSoon?: true;
  /** This month, in what the one who asks may see. */
  used: AccountUsed;
  /** Among several of one company: the one that would be asked now. */
  role?: 'active' | 'backup';
}

/** Why none of them can be asked. `earliest`: the one that is back first. */
export interface NoAccount {
  why: 'none' | 'not_allowed' | 'limit' | 'unusable';
  /** A sentence for the owner. */
  message: string;
  earliest?: { id: string; label: string; at: number };
}
export type PickedAccount = { ref: ModelRef } | { no: NoAccount };

/** For whoever chooses a model for a bot or hands on a part of its work. It reads, and changes nothing. */
export interface AccountPoolPort {
  /** Those that the owner allowed for this space, or all of them. */
  accounts(r: Reader, o?: { space?: string; seen?: Scope }): AccountState[];
  /** One line for a bot or a page: "Claude Personal: 82% left; Claude Backup: at its limit, back in 2 h 14 min, at 01:00". */
  summary(r: Reader, o?: { space?: string }): string;
  /**
   * The same model at the account that may be asked now: the one that is named, then the others of its company as far as
   * the owner lets them take over. Never a key for a plan, and never one that the space may not use. It is asked before
   * a request begins; what has acted already goes on where it is.
   */
  pick(r: Reader, ref: ModelRef, policy: ContextPolicy): PickedAccount;
  /** One reason for all of these together: each account of one company is at its limit. Null: it is not so. */
  held(r: Reader, skipped: readonly Skipped[]): NoAccount | null;
  /** What a bot should know before it begins. Empty while nothing is near its end. */
  news(r: Reader, space: string): string;
}
declare module '../host.ts' {
  interface PortMap {
    accountPool: AccountPoolPort;
  }
}

export interface PoolParts {
  clock: Clock;
  control: () => ModelControl | null;
  facts: () => ModelFacts | null;
  /** The word of the owner that nothing is paid beside a plan is signed and holds. */
  isPlanOnly: (runtime: PlanRuntime, id: string) => boolean;
  /** The account whose model answers the owner now, where nothing narrower is chosen. */
  inUse?: (r: Reader) => string | undefined;
}

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** From here on the owner and the bots are told that a sign-in ends. */
export const ENDS_SOON_MS = 7 * DAY_MS;
/** A difference below this is none, so that two accounts do not change places with every answer. */
const STEP_PCT = 10;
const NOTHING: AccountUsed = { requests: 0, inputTokens: 0, outputTokens: 0, costMicro: 0 };
const USABLE: ReadonlySet<AccountStatus> = new Set(['available', 'near_limit']);
/** What only time brings back. Anything else needs the owner, or is not theirs to use here. */
const HELD: ReadonlySet<Skipped['why']> = new Set(['quota', 'cooling']);

/** `2 h 14 min`, `3 days`. */
export function waitWords(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / MINUTE_MS));
  if (minutes >= 48 * 60) return `${Math.round(minutes / (24 * 60))} days`;
  const [h, m] = [Math.floor(minutes / 60), minutes % 60];
  return h === 0 ? `${m} min` : m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** What is known of an account, in a few words behind its name. */
export function accountWords(a: AccountState, now: number, zone: string): string {
  const back = (at: number | undefined): string =>
    at === undefined ? '' : `, back in ${waitWords(at - now)}, ${timeWords(at, now, zone)}`;
  const ends =
    a.endsSoon === true && a.authExpiresAt !== undefined && USABLE.has(a.status)
      ? `, and its sign-in ends ${timeWords(a.authExpiresAt, now, zone)}`
      : '';
  const full = a.resetsAt === undefined ? '' : `, full again ${timeWords(a.resetsAt, now, zone)}`;
  switch (a.status) {
    case 'available':
      if (a.claudeProxy === true)
        return a.leftPct === undefined ? 'ready, usage unknown' : `${a.leftPct}% left${full}`;
      return `${a.leftPct === undefined ? 'ready' : `${a.leftPct}% left`}${ends}`;
    case 'near_limit':
      return `only ${a.leftPct ?? 0}% left${full}${ends}`;
    case 'exhausted':
      return `at its limit${back(a.resetsAt)}`;
    case 'cooling_down':
      return `resting${back(a.cooldownUntil)}`;
    case 'expired':
      return a.runtime === null ? 'needs a new key' : 'needs a new sign-in';
    case 'signed_out':
      return a.runtime === null ? 'waits for its key' : 'nobody is signed in';
    case 'disabled':
      return 'not in use';
    case 'paused':
      return 'paused';
  }
}

/** All accounts that this model is asked at, of one company and one program. */
const isSibling = (p: ProfileState, of: ProfileState): boolean =>
  accountGroup(p) !== undefined && accountGroup(p) === accountGroup(of) && p.profile !== of.profile;

/**
 * The owner's accounts as one thing to look at and to choose from (R-148). It keeps nothing itself: limits stand in the
 * breakers, what is left at the program of each plan, and use in the bills. So an account is free again the moment its
 * time has passed, also after a restart, and no second count can disagree.
 */
export class AccountPool implements AccountPoolPort {
  readonly #o: PoolParts;

  constructor(o: PoolParts) {
    this.#o = o;
  }

  accounts(r: Reader, { space, seen = ALL }: { space?: string; seen?: Scope } = {}): AccountState[] {
    const control = this.#o.control();
    if (control === null) return [];
    const now = this.#o.clock.now();
    const names = signInNames(r);
    const used = new Map(
      amountsBy(r, 'u.profile', { ...seen, period: periodsNow(r, now).month }).map(({ key, ...x }) => [
        key,
        x,
      ]),
    );
    const entries = itemsInForce(r, 'provider_entry').filter((i) => i.trust === 'in_force');
    const isAllowed = (p: ProfileState): boolean =>
      space === undefined ||
      entries.some((i) => i.key === `${space}/${p.provider}` && givesTo(i.value, space, p.profile));
    const keyless = new Set(
      r
        .prepare("SELECT id FROM accounts WHERE kind = 'provider' AND state = 'needs_sign_in'")
        .all()
        .map((x) => String(x['id'])),
    );
    const all = control.profiles().filter(isAllowed);
    const states = all.map((p): AccountState => ({
      ...{ id: p.profile, label: names.get(p.profile) ?? p.provider, provider: p.provider },
      ...{ company: this.#companyOf(p), runtime: p.runtime ?? null },
      ...(p.claudeProxy === true ? { claudeProxy: true as const } : {}),
      ...this.#standing(p, now),
      // A key that was never handed over has lost nothing.
      ...(p.runtime === undefined && !p.usable && keyless.has(p.profile)
        ? { status: 'signed_out' as const }
        : {}),
      used: used.get(p.profile) ?? NOTHING,
    }));
    const groupOf = (a: AccountState): AccountState[] => states.filter((b) => isOfOne(a, b));
    if (states.every((a) => a.claudeProxy !== true && groupOf(a).length < 2)) return states;
    const inUse = this.#o.inUse?.(r);
    return states.map((a) => {
      const group = groupOf(a);
      if (group.length < 2 && a.claudeProxy !== true) return a;
      const active = group.find((b) => b.id === inUse)?.id ?? this.#active(r, group);
      return { ...a, role: active === a.id ? 'active' : 'backup' };
    });
  }

  summary(r: Reader, o: { space?: string } = {}): string {
    const [now, zone] = [this.#o.clock.now(), ownerZone(r)];
    return this.accounts(r, o)
      .map((a) => {
        const role = a.claudeProxy === true && a.role !== undefined ? ` (${a.role})` : '';
        return `${a.label}${role}: ${accountWords(a, now, zone)}`;
      })
      .join('; ');
  }

  news(r: Reader, space: string): string {
    const now = this.#o.clock.now();
    const isNews = (a: AccountState): boolean =>
      ['near_limit', 'exhausted', 'expired'].includes(a.status) ||
      (USABLE.has(a.status) && a.endsSoon === true);
    const plans = this.accounts(r, { space }).filter((a) => a.runtime !== null || a.claudeProxy === true);
    if (!plans.some(isNews)) return '';
    const zone = ownerZone(r);
    return [
      ...plans.map((a) => `- ${a.label}: ${accountWords(a, now, zone)}`),
      'Say it when the owner asks, or when long work would not fit. You cannot switch accounts yourself.',
    ].join('\n');
  }

  /** The sign-ins that end within days, for the list of dates. */
  ends(r: Reader): { name: string; at: number }[] {
    return this.accounts(r).flatMap((a) =>
      a.authExpiresAt === undefined || a.endsSoon !== true || a.status === 'paused'
        ? []
        : [{ name: a.label, at: a.authExpiresAt }],
    );
  }

  pick(r: Reader, ref: ModelRef, policy: ContextPolicy): PickedAccount {
    const control = this.#o.control();
    if (control === null)
      return { no: { why: 'none', message: 'The models are switched off, so no account can be asked.' } };
    const written = control.choices([ref], policy);
    const one = written.find((c) => c.skipped?.why !== 'policy' && c.skipped?.why !== 'paused') ?? written[0];
    // One that is named is asked first. Without a name the plan that the owner has put first is.
    const all = this.lined(r, [one?.ref ?? ref], policy, ref.profile === undefined ? 0 : Infinity);
    const choices = control.choices(all, policy);
    const free = choices.find((c) => c.skipped === undefined && !this.#isFull(c.ref));
    if (free !== undefined) return { ref: free.ref };
    const skipped = choices.map((c): Skipped => c.skipped ?? this.#fullAt(c.ref));
    return { no: this.none(r, skipped) };
  }

  /**
   * These models, each with the accounts of its company around it that may be asked: before it the plan that the owner
   * has put first since `chosenAt`, and behind it, where they let Xinu Bot switch by itself, the others, the one with the
   * most room first. What must not take over is not in it at all. Whether a limit bars one is decided by `choices`.
   */
  lined(r: Reader, refs: readonly ModelRef[], policy: ContextPolicy, chosenAt: number): ModelRef[] {
    const control = this.#o.control();
    if (control === null) return [...refs];
    const { switching, firstPlans } = readBounds(r);
    if (switching === 'manual' && Object.keys(firstPlans).length === 0) return [...refs];
    const profiles = control.profiles();
    const now = this.#o.clock.now();
    return unique(
      refs.flatMap((ref) => {
        const own = profiles.find((p) => p.provider === ref.provider && p.profile === ref.profile);
        if (own === undefined) return [ref];
        const group = accountGroup(own);
        if (group === undefined) return [ref];
        const may = profiles
          .filter((p) => isSibling(p, own) && this.#offers(control, p, ref.model))
          .map((p) => ({ p, ref: { ...ref, provider: p.provider, profile: p.profile } }))
          .filter(({ p, ref: at }) => this.#mayAnswer(control, p, at, policy, now));
        const first = firstPlans[group];
        const lead =
          first === undefined || first.at <= chosenAt ? [] : may.filter((x) => x.p.profile === first.account);
        const others = this.#byRoom(
          may.filter((x) => !lead.includes(x)),
          now,
        );
        // If a proxy was put first, the former address is a backup and must pass the switch policy too.
        const moved = group === CLAUDE_PROXY && lead.length > 0;
        const named = { p: own, ref };
        const start = moved ? lead : [...lead, named];
        const rest = this.#takingOver(
          switching,
          start.map((x) => x.p),
          moved ? [named, ...others] : others,
        );
        return [...start, ...rest].map((x) => x.ref);
      }),
    );
  }
  /**
   * Those that may take over by themselves. Nobody knows yet why the ones before them will be left, so each has to be
   * known as another login than all of these, whether that is for a limit or because one cannot be reached.
   */
  #takingOver<T extends { p: ProfileState }>(
    mode: SwitchMode,
    before: readonly ProfileState[],
    others: readonly T[],
  ): T[] {
    const isOpen = (from: ProfileState, to: ProfileState): boolean =>
      (['limit', 'unavailable'] as const).every(
        (why) => switchPolicy(endOf(from), endOf(to), why, mode).policy === 'automatic',
      );
    return others.reduce<T[]>(
      (all, x) => ([...before, ...all.map((y) => y.p)].every((p) => isOpen(p, x.p)) ? [...all, x] : all),
      [],
    );
  }

  /** Of these one is full: an account of the same company with room that only the owner can switch to. */
  instead(r: Reader, skipped: readonly Skipped[], policy: ContextPolicy): string | null {
    const control = this.#o.control();
    if (control === null || readBounds(r).switching === 'automatic') return null;
    const profiles = control.profiles();
    const now = this.#o.clock.now();
    for (const { ref, why } of skipped) {
      const own = profiles.find((p) => p.profile === ref.profile);
      if (own === undefined || !HELD.has(why)) continue;
      if (own.claudeProxy !== true && (own.runtime === undefined || !canSwitch(own.runtime))) continue;
      const found = profiles.find((p) => {
        const at = { ...ref, provider: p.provider, profile: p.profile };
        return (
          isSibling(p, own) &&
          (own.claudeProxy === true ||
            switchPolicy(endOf(own), endOf(p), 'unavailable').policy !== 'not_allowed') &&
          this.#offers(control, p, ref.model) &&
          control.choices([at], policy)[0]?.skipped === undefined &&
          USABLE.has(this.#standing(p, now).status)
        );
      });
      if (found !== undefined) return signInNames(r).get(found.profile) ?? null;
    }
    return null;
  }

  /** What is said when nobody is left, with the one that is back first. */
  none(r: Reader, skipped: readonly Skipped[]): NoAccount {
    const names = signInNames(r);
    const label = ({ ref }: Skipped): string => names.get(ref.profile ?? '') ?? ref.provider;
    if (skipped.length === 0) return { why: 'none', message: 'There is no account for this model.' };
    if (skipped.every((s) => s.why === 'policy' && s.detail !== EXTRA_USE_OPEN))
      return { why: 'not_allowed', message: 'This space may use none of these accounts.' };
    const held = this.#heldBy(r, skipped);
    if (held !== null) return held.no;
    const back = soonest(skipped);
    const [one] = skipped;
    return {
      why: 'unusable',
      message:
        one === undefined || skipped.length > 1
          ? 'None of these accounts can be used now. Look at them under your models.'
          : `${label(one)} cannot be used now. Look at it under your models.`,
      ...(back === null
        ? {}
        : { earliest: { id: back.ref.profile ?? '', label: label(back), at: back.until } }),
    };
  }

  /**
   * Two accounts or more of one company, each at its limit, and nothing else that could be asked. Of a single one whoever
   * has asked says it in their own words.
   */
  held(r: Reader, skipped: readonly Skipped[]): NoAccount | null {
    const held = this.#heldBy(r, skipped);
    return held === null || held.count < 2 ? null : held.no;
  }
  /** `count`: how many accounts are held. One that is paused, or not for this space, is none of them. */
  #heldBy(r: Reader, skipped: readonly Skipped[]): { no: NoAccount; count: number } | null {
    const control = this.#o.control();
    const asked = skipped.filter((s) => s.why !== 'policy' && s.why !== 'paused');
    const ids = [...new Set(asked.map((s) => s.ref.profile))];
    const all = control?.profiles().filter((p) => ids.includes(p.profile)) ?? [];
    const [one] = all;
    if (one === undefined || accountGroup(one) === undefined || asked.some((s) => !HELD.has(s.why)))
      return null;
    if (all.length !== ids.length || all.some((p) => p !== one && !isSibling(p, one))) return null;
    // An outage of the company is no limit of anybody.
    if (all.some((p) => p.held?.cause === 'vendor')) return null;
    const names = signInNames(r);
    const company = this.#companyOf(one);
    const back = soonest(asked);
    const earliest =
      back === null
        ? undefined
        : {
            ...{ id: back.ref.profile ?? '', at: back.until },
            label: names.get(back.ref.profile ?? '') ?? company,
          };
    const at = earliest === undefined ? '' : timeWords(earliest.at, this.#o.clock.now(), ownerZone(r));
    const message =
      all.length > 1
        ? `All ${company} accounts have hit their limit.${earliest === undefined ? '' : ` ${earliest.label} is back first, ${at}.`}`
        : `${names.get(one.profile) ?? company} has hit its limit.${at === '' ? '' : ` It is back ${at}.`}`;
    return {
      no: { why: 'limit', message, ...(earliest === undefined ? {} : { earliest }) },
      count: all.length,
    };
  }

  /** The product that the owner pays for. */
  #companyOf(p: ProfileState): string {
    const facts = this.#o.facts();
    const { runtime } = p;
    if (runtime === undefined) return facts?.vendorOf(p.profile)?.name ?? vendorName(p.provider);
    const own = facts?.vendors().find((v) => v.plans?.includes(runtime));
    return own?.planSharedWith ?? own?.name ?? vendorName(p.provider);
  }

  #offers = (control: ModelControl, p: ProfileState, model: string): boolean =>
    control.models(p.profile).some((m) => m.model === model && m.notInPlan !== true);

  /** Whether it may be asked now, or as soon as a limit lets it. */
  #mayAnswer(
    control: ModelControl,
    p: ProfileState,
    ref: ModelRef,
    policy: ContextPolicy,
    now: number,
  ): boolean {
    const why = control.choices([ref], policy)[0]?.skipped?.why;
    if (why !== undefined && !HELD.has(why)) return false;
    return !['expired', 'signed_out', 'disabled', 'paused'].includes(this.#standing(p, now).status);
  }

  #byRoom<T extends { p: ProfileState }>(all: readonly T[], now: number): T[] {
    const rank = ({ p }: T): [number, number] => {
      const s = this.#standing(p, now);
      if (!USABLE.has(s.status)) return [3, s.resetsAt ?? s.cooldownUntil ?? Infinity];
      if (s.leftPct === undefined) return [1, 0];
      return s.status === 'near_limit' ? [2, 0] : [0, -Math.floor(s.leftPct / STEP_PCT)];
    };
    return all
      .map((x, i) => ({ x, rank: rank(x), i }))
      .sort(({ rank: a, i }, { rank: b, i: j }) => a[0] - b[0] || (a[1] === b[1] ? i - j : a[1] - b[1]))
      .map(({ x }) => x);
  }

  /** Who would be asked now: what the owner put first, else the first in their order; if that one is out, who stands in. */
  #active(r: Reader, group: readonly AccountState[]): string | undefined {
    const { switching, firstPlans } = readBounds(r);
    const [one] = group;
    const runtime = one?.claudeProxy === true ? CLAUDE_PROXY : (one?.runtime ?? null);
    const put = runtime === null ? undefined : group.find((a) => a.id === firstPlans[runtime]?.account);
    const first = put ?? one;
    if (first === undefined || USABLE.has(first.status)) return first?.id;
    const free = group
      .filter((a) => USABLE.has(a.status))
      .toSorted((a, b) => (b.leftPct ?? 0) - (a.leftPct ?? 0));
    if (runtime === null) return free[0]?.id ?? first.id;
    // The page names nobody who would not take over.
    const profiles = this.#o.control()?.profiles() ?? [];
    const own = profiles.filter((p) => p.profile === first.id);
    const others = free.flatMap((a) => profiles.filter((p) => p.profile === a.id).map((p) => ({ p })));
    return (own.length === 0 ? [] : this.#takingOver(switching, own, others))[0]?.p.profile ?? first.id;
  }

  #doorOf = (p: ProfileState): PlanDoor | undefined =>
    p.runtime === undefined ? undefined : planDoors.get(p.runtime);
  #isFull(ref: ModelRef): boolean {
    const runtime = this.#o.control()?.runtimeOf(ref) ?? null;
    const door = runtime === null ? undefined : planDoors.get(runtime);
    const room = door === undefined ? null : roomNow(door, ref.profile ?? '', this.#o.clock.now());
    return room !== null && room.usedPct >= 100;
  }
  #fullAt(ref: ModelRef): Skipped {
    const runtime = this.#o.control()?.runtimeOf(ref) ?? null;
    const at = runtime === null ? undefined : planDoors.get(runtime)?.room(ref.profile ?? '')?.fullAgainAt;
    return { ref, why: 'quota', detail: 'its limit is used up', ...(at === undefined ? {} : { until: at }) };
  }

  #standing(
    p: ProfileState,
    now: number,
  ): Pick<AccountState, 'status' | 'leftPct' | 'resetsAt' | 'cooldownUntil' | 'authExpiresAt' | 'endsSoon'> {
    if (p.state === 'paused') return { status: 'paused' };
    return p.runtime === undefined ? ofKey(p) : this.#ofPlan(p, p.runtime, now);
  }

  #ofPlan(p: ProfileState, runtime: PlanRuntime, now: number): ReturnType<typeof ofKey> {
    const door = this.#doorOf(p);
    if (door?.program().step !== 'ready') return { status: 'disabled' };
    const who = door.signIn(p.profile);
    if (who.step === 'lost') return { status: 'expired' };
    if (who.step !== 'signed_in') return { status: 'signed_out' };
    const { endsAt, endsSaidAt = 0 } = who;
    const isNear = endsAt !== undefined && endsAt - now <= ENDS_SOON_MS && now - endsSaidAt >= DAY_MS;
    const ends =
      endsAt === undefined ? {} : { authExpiresAt: endsAt, ...(isNear ? { endsSoon: true as const } : {}) };
    if (endsAt !== undefined && endsAt <= now) return { status: 'expired', authExpiresAt: endsAt };
    if (!this.#o.isPlanOnly(runtime, p.profile)) return { status: 'disabled', ...ends };
    const room = roomNow(door, p.profile, now);
    const leftPct = room === null ? undefined : Math.round(Math.min(100, Math.max(0, 100 - room.usedPct)));
    const isLimit = p.held !== undefined && p.held.cause !== 'vendor' && p.held.isGuess !== true;
    if (leftPct === 0 || isLimit) {
      const at = isLimit ? p.until : room?.fullAgainAt;
      return { status: 'exhausted', leftPct: 0, ...(at === undefined ? {} : { resetsAt: at }), ...ends };
    }
    const resets = room?.fullAgainAt === undefined ? {} : { resetsAt: room.fullAgainAt };
    const left = leftPct === undefined ? {} : { leftPct };
    if (p.until !== undefined)
      return { status: 'cooling_down', cooldownUntil: p.until, ...left, ...resets, ...ends };
    const isLow = leftPct !== undefined && leftPct <= HEADROOM_PCT;
    return { status: isLow ? 'near_limit' : 'available', ...left, ...resets, ...ends };
  }
}

/** Several plans of one program, or several keys at one place. A plan and a key are never one group. */
const isOfOne = (a: AccountState, b: AccountState): boolean =>
  a.claudeProxy === true || b.claudeProxy === true
    ? a.claudeProxy === b.claudeProxy
    : a.runtime === null
      ? b.runtime === null && a.provider === b.provider
      : a.runtime === b.runtime;

function proxyRoom(limit: QuotaCount | undefined): number | null {
  if (limit?.left === 0) return 0;
  return limit?.of === undefined ? null : (100 * limit.left) / limit.of;
}

function ofKey(
  p: ProfileState,
): Pick<AccountState, 'status' | 'leftPct' | 'resetsAt' | 'cooldownUntil' | 'authExpiresAt' | 'endsSoon'> {
  if (p.state === 'sign_in_lost') return { status: 'expired' };
  const limit = tightest(p.quota);
  // The spending page shows prepaid credit separately from the proxy's usage window.
  const room = p.claudeProxy === true ? proxyRoom(limit) : roomOf(p);
  const leftPct = room === null ? undefined : Math.floor(room);
  const resets = limit?.resetsAt === undefined ? {} : { resetsAt: limit.resetsAt };
  const left = leftPct === undefined ? {} : { leftPct };
  if (p.state === 'quota')
    return { status: 'exhausted', leftPct: 0, ...(p.until === undefined ? {} : { resetsAt: p.until }) };
  if (p.until !== undefined) return { status: 'cooling_down', cooldownUntil: p.until, ...left, ...resets };
  const isNear = leftPct !== undefined && leftPct <= HEADROOM_PCT;
  return { status: isNear ? 'near_limit' : 'available', ...left, ...resets };
}

function soonest(all: readonly Skipped[]): (Skipped & { until: number }) | null {
  const timed = all.flatMap((s) => (s.until === undefined ? [] : [{ ...s, until: s.until }]));
  // One that the limit of another bars names the time of that other one, and not its own.
  const own = timed.filter((s) => s.why !== 'limit');
  return (own.length > 0 ? own : timed).toSorted((a, b) => a.until - b.until)[0] ?? null;
}
