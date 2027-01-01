import type { Reader } from '../engine/rows.ts';
import { EXTRA_USE_OPEN, NOT_IN_PLAN } from '../models/plan-door.ts';
import { MAYBE_SAME_ACCOUNT, SAME_ACCOUNT } from '../models/switch-policy.ts';
import type { ModelRef, Skipped } from '../models/types.ts';
import { sameModel as sameRef } from '../runtime/context.ts';
import type { From, Role } from './types.ts';

export { sameModel as sameRef, unique } from '../runtime/context.ts';

export const sameModel = (a: ModelRef, b: ModelRef): boolean =>
  a.provider === b.provider && a.model === b.model;
/** An entry without a sign-in speaks for each of its provider. */
export const speaksFor = (a: ModelRef, b: ModelRef): boolean =>
  sameModel(a, b) && (a.profile === undefined || a.profile === b.profile);

export const ROLE_WORDS: Readonly<Record<Role, string>> = {
  talk: 'talking',
  write_out: 'writing to other people',
  background: 'background work',
  vision: 'pictures',
};
export const FROM_WORDS: Readonly<Record<From, string>> = {
  message: 'you chose it for this message',
  thread: 'you chose it for this talk',
  bot: 'you chose it for this bot',
  space: 'you chose it for this space',
  everyone: 'you chose it for everyone',
  set_up: 'it is what this space is set up with',
};

/** The name of each sign-in, as the owner gave it. */
export function signInNames(r: Reader): ReadonlyMap<string, string> {
  const rows = r.prepare("SELECT id, label FROM accounts WHERE kind = 'provider'").all();
  return new Map(rows.map((x) => [String(x['id']), String(x['label'])]));
}
/** The model, and its sign-in where that is what tells it from `other`. */
export function nameOf(ref: ModelRef, names: ReadonlyMap<string, string>, other?: ModelRef): string {
  const isAlike = other !== undefined && sameModel(ref, other) && !sameRef(ref, other);
  const signIn = isAlike && ref.profile !== undefined ? names.get(ref.profile) : undefined;
  return signIn === undefined ? ref.model : `${ref.model} (${signIn})`;
}

/** What stays so until somebody does something, unlike a limit that ends by itself. */
export const LASTING: readonly Skipped['why'][] = ['policy', 'paused', 'auth', 'price', 'model'];
/** Why a model did not answer, behind its name. */
export const REASONS: Readonly<Record<Skipped['why'], string>> = {
  policy: 'may not see what is in this talk',
  paused: 'is paused',
  auth: 'needs a new sign-in',
  cooling: 'cannot take more now',
  quota: 'has reached its limit',
  limit: 'shares a limit that is reached',
  left_out: 'was left out',
  price: 'has no price',
  unsupported: 'cannot do what this needs',
  too_long: 'is too small for this talk',
  model: 'is not offered any more',
  failed: 'did not answer',
  declined: 'turned this down',
};
export const reasonOf = (s: Pick<Skipped, 'why' | 'detail'>): string =>
  s.why === 'model' && s.detail === NOT_IN_PLAN
    ? `is ${NOT_IN_PLAN}`
    : s.detail === EXTRA_USE_OPEN
      ? s.detail
      : (ACCOUNTS[s.detail] ?? reasonBy(s));
/** Why a plan does not take over from another one of its company that cannot answer. */
const ACCOUNTS: Readonly<Record<string, string>> = {
  [SAME_ACCOUNT]: 'is the same account as one that cannot answer',
  [MAYBE_SAME_ACCOUNT]: 'may be the same account as one that cannot answer',
};
const reasonBy = (s: Pick<Skipped, 'why' | 'detail'>): string =>
  s.why === 'unsupported' && s.detail.includes('pictures')
    ? 'cannot see pictures'
    : s.why === 'unsupported' && s.detail.includes('program of its vendor')
      ? 'cannot be used in this kind of work'
      : REASONS[s.why];

/** `at 14:05`, with the day when it is another one. */
export const timeWords = (at: number, now: number, zone: string): string =>
  `${dayOf(at, zone) === dayOf(now, zone) ? 'at' : 'on'} ${clockWords(at, now, zone)}`;
const dayOf = (at: number, zone: string): string =>
  new Date(at).toLocaleDateString('en-CA', { timeZone: zone });
/** `14:05`, or `3 May at 14:05`. */
export function clockWords(at: number, now: number, zone: string): string {
  const time = new Date(at).toLocaleTimeString('en-GB', {
    ...{ timeZone: zone, hour: '2-digit', minute: '2-digit' },
  });
  if (dayOf(at, zone) === dayOf(now, zone)) return time;
  const date = new Date(at).toLocaleDateString('en-GB', { timeZone: zone, day: 'numeric', month: 'long' });
  return `${date} at ${time}`;
}

/** "One, two and three". */
export const listed = (all: readonly string[]): string =>
  all.length < 2 ? all.join('') : `${all.slice(0, -1).join(', ')} and ${all.at(-1) ?? ''}`;
