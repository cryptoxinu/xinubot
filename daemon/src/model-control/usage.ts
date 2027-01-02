import type { ModelAccountUse } from '@xinu/proto';
import { periodsNow } from '../engine/periods.ts';
import type { Reader } from '../engine/rows.ts';
import { type Scope, countBy, shownTo } from '../engine/usage.ts';
import type { ModelControl, ProfileState } from '../models/types.ts';
import type { Clock } from '../ports.ts';
import { signInNames } from './labels.ts';

export interface Used {
  requests: number;
  /** All that went in and came out. */
  tokens: number;
  costMicro: number;
}
/** What was counted for one sign-in or one bot. */
interface Times {
  today: Used;
  month: Used;
}
export interface SignInUse extends Times {
  provider: string;
  profile: string;
  /** The name that the owner gave it. */
  label: string;
  kind: ProfileState['kind'];
  /** Of a plan nothing is paid by the request, so its cost here is no money that was spent. */
  paidBy: 'request' | 'plan';
  state: ProfileState['state'];
  account?: ModelAccountUse;
  /** When it can be used again, if it cannot be now and that is known. */
  freeAt?: number;
  allowance?: string;
  /** What is left. A limit of which nothing is known is not in it; with none known at all it is `unknown`. */
  left: Left | 'unknown';
}
interface Left {
  tokens?: Counted;
  requests?: Counted;
  /** Of the credit entered for this sign-in, and of that entered for the provider as a whole. */
  creditMicro?: Counted;
  sharedCreditMicro?: Counted;
}
interface Counted {
  left: number;
  of?: number;
  resetsAt?: number;
}
export interface UseView {
  profiles: SignInUse[];
  bots: (Times & { bot: string })[];
  /** What no sign-in of now has: requests of one that is gone, or of the time before they were counted by sign-in. */
  unassigned?: Times;
}

const NOTHING: Used = { requests: 0, tokens: 0, costMicro: 0 };
const plus = (a: Used, b: Used): Used => ({
  requests: a.requests + b.requests,
  tokens: a.tokens + b.tokens,
  costMicro: a.costMicro + b.costMicro,
});

/** The use of each sign-in and each bot, for a device that sees no talk that is private to another. */
export function useView(
  r: Reader,
  o: {
    clock: Clock;
    control: ModelControl;
    bots: readonly string[];
    deviceId: string;
    accounts?: ReadonlyMap<string, ModelAccountUse>;
  },
): UseView {
  const { day: today, month } = periodsNow(r, o.clock.now());
  const periods = { today, month };
  const by = (column: string): Map<string, Times> => {
    const all = new Map<string, Times>();
    for (const time of ['today', 'month'] as const) {
      const seen: Scope = { ...shownTo(o.deviceId), period: periods[time] };
      for (const { key, ...used } of countBy(r, column, seen)) {
        const there = all.get(key ?? '') ?? { today: NOTHING, month: NOTHING };
        all.set(key ?? '', { ...there, [time]: used });
      }
    }
    return all;
  };
  const names = signInNames(r);
  const bySignIn = by('u.profile');
  const profiles = o.control.profiles().map((p): SignInUse => {
    const used = bySignIn.get(p.profile) ?? { today: NOTHING, month: NOTHING };
    bySignIn.delete(p.profile);
    const account = p.claudeProxy === true ? o.accounts?.get(p.profile) : undefined;
    return {
      ...{
        provider: p.provider,
        profile: p.profile,
        label: names.get(p.profile) ?? p.provider,
        kind: p.kind,
      },
      ...{ paidBy: p.kind === 'plan_login' ? 'plan' : 'request', state: p.state },
      ...(p.until === undefined ? {} : { freeAt: p.until }),
      ...(p.allowance === undefined ? {} : { allowance: p.allowance }),
      ...(account === undefined ? {} : { account }),
      ...{ left: leftOf(p), ...used },
    };
  });
  const rest = [...bySignIn.values()];
  const byBot = by('r.bot');
  const bots = [...new Set([...o.bots, ...byBot.keys()])].map((bot) => ({
    ...{ bot, today: NOTHING, month: NOTHING },
    ...byBot.get(bot),
  }));
  if (rest.length === 0) return { profiles, bots };
  const unassigned = rest.reduce((a, b) => ({
    today: plus(a.today, b.today),
    month: plus(a.month, b.month),
  }));
  return { profiles, bots, unassigned };
}

function leftOf(p: ProfileState): Left | 'unknown' {
  const { tokens, requests } = p.quota ?? {};
  const count = (c: Counted): Counted => ({
    left: c.left,
    ...(c.of === undefined ? {} : { of: c.of }),
    ...(c.resetsAt === undefined ? {} : { resetsAt: c.resetsAt }),
  });
  const credit = (left: number | undefined, of: number | undefined): Counted | undefined =>
    left === undefined ? undefined : { left: Math.max(0, left), ...(of === undefined ? {} : { of }) };
  const [own, shared] = [
    credit(p.creditLeftMicro, p.creditMicro),
    credit(p.sharedCreditLeftMicro, p.sharedCreditMicro),
  ];
  const left: Left = {
    ...(tokens === undefined ? {} : { tokens: count(tokens) }),
    ...(requests === undefined ? {} : { requests: count(requests) }),
    ...(own === undefined ? {} : { creditMicro: own }),
    ...(shared === undefined ? {} : { sharedCreditMicro: shared }),
  };
  return Object.keys(left).length === 0 ? 'unknown' : left;
}
