import type { Json, JsonObject } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { paidIn } from '../installation/payer.ts';
import { ceilingOf } from '../policy/signed-items.ts';
import type { Store } from '../store/index.ts';
import { UP_TO_DOLLARS, everyModelIn, placeOf } from './every-model.ts';
import { checkPlace, socketPath } from './local-socket.ts';
import { modelName, vendorName } from './names.ts';
import type { Profile, Profiles } from './profiles.ts';
import { type VendorList, vendorAt } from './vendor-list.ts';

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
/** The model that an item of `models` names. */
const named = (m: JsonObject): string => (typeof m['model'] === 'string' ? m['model'] : '');
const spaceName = (space: string): string => space.replace(/^./, (c) => c.toUpperCase());

/** The owner is asked for no entry whose socket others could answer at, nor for a yes that would mean nothing. */
export function checkEntry(value: Json): void {
  if (!isObject(value)) return;
  if (value['socket'] !== undefined) checkPlace(socketPath(value['socket']));
  const every = value['everyModel'];
  if (every === undefined) return;
  const isWhole =
    isObject(every) &&
    Object.keys(every).every((profile) => every[profile] === null || everyModelIn(value, profile) !== null);
  if (!isWhole)
    throw new XinuError('invalid_argument', 'a yes for every model names the place and the highest price');
}

/** What the owner lets a space do with one sign-in. What is not said here stays as the entry in force has it. */
export interface Allowed {
  /** True: every model of it. False: only those that are named. */
  every?: boolean;
  models: readonly string[];
  /** Whether Automatic may take the named ones although they are of the class `top`. */
  automatic?: boolean;
  /** The owner has seen that the vendor does not train on what it is sent. False takes that word back. */
  trainsNot?: boolean;
  /** The same, of a plan: when the owner said that nothing is paid beside it. */
  noExtraUseAt?: number;
}
/** Whether an entry lets its space use this sign-in. Where nothing is said of one, the Personal space may. */
export function givesTo(value: unknown, space: string, profile: string): boolean {
  if (!isObject(value) || value['kind'] !== 'model') return false;
  const { profiles } = value;
  const said = isObject(profiles) ? profiles[profile] : undefined;
  return said === true || (said === undefined && space === 'personal');
}
/** The entry of a space that may not use this sign-in any more. All else in it stays, as others can stand in it too. */
export function entryWithout(before: JsonObject, { profile }: Pick<Profile, 'profile'>): JsonObject {
  const { everyModel: every, profiles } = before;
  return {
    ...before,
    profiles: { ...(isObject(profiles) ? profiles : {}), [profile]: false },
    ...(isObject(every) && every[profile] !== undefined ? { everyModel: { ...every, [profile]: null } } : {}),
  };
}
/**
 * What an entry says of training from now on. A word on what is paid is said again when somebody else has signed in at a
 * plan, and what was said of training was said of the one before. So without a new word of that, nothing is known of it.
 */
function trainsAfter(had: JsonObject, { trainsNot, noExtraUseAt }: Allowed): Json {
  if (trainsNot === true) return 'no';
  const before = had['trains'] ?? 'unknown';
  const isOver = trainsNot === false || noExtraUseAt !== undefined;
  return isOver && before === 'no' ? 'unknown' : before;
}

/** The entry of a space with this in it. */
export function entryWith(before: unknown, p: Profile, space: string, a: Allowed): JsonObject {
  const had = isObject(before) ? before : {};
  const [every, profiles] = [had['everyModel'], had['profiles']];
  const there = (Array.isArray(had['models']) ? had['models'] : []).filter(isObject);
  const kept = a.every === false ? there.filter((m) => a.models.includes(named(m))) : there;
  const models = [
    ...kept,
    ...a.models.filter((id) => !kept.some((m) => m['model'] === id)).map((model) => ({ model })),
  ];
  const marked = models.map((m): JsonObject => {
    if (a.automatic === undefined || !a.models.includes(named(m))) return m;
    const rest = Object.fromEntries(Object.entries(m).filter(([k]) => k !== 'automatic'));
    return a.automatic ? { ...rest, automatic: true } : rest;
  });
  const yes =
    a.every === undefined
      ? {}
      : { [p.profile]: a.every ? { at: placeOf(p), outputUpTo: UP_TO_DOLLARS } : null };
  const everyModel = { ...(isObject(every) ? every : {}), ...yes };
  return {
    ...had,
    ...{ slug: p.provider, kind: 'model' },
    trains: trainsAfter(had, a),
    dataClasses: had['dataClasses'] ?? ['public', space === 'work' ? 'work' : 'personal'],
    profiles: { ...(isObject(profiles) ? profiles : {}), [p.profile]: true },
    models: marked,
    ...(Object.keys(everyModel).length === 0 ? {} : { everyModel }),
    ...(p.kind === 'endpoint' && p.socket !== undefined ? { socket: p.socket } : {}),
    // The form in which the runtime of a plan reads it (L39). `at` tells a new word of the owner from an entry that is
    // signed again for something else and carries the old one along.
    ...(a.noExtraUseAt === undefined
      ? {}
      : { billing: { plan: true, overage: false, account: p.profile, at: a.noExtraUseAt } }),
  };
}

interface Known {
  profiles: Pick<Profiles, 'read'>;
  list: VendorList;
}
/**
 * How an entry is called in what the owner reads and signs. The name of an address that is at no company known here was
 * given by hand, and can be that of any company, so the host stands before it.
 */
export function calledInEntry(key: string, { profiles, list }: Known): string | undefined {
  const slug = key.slice(key.indexOf('/') + 1);
  const p = profiles.read().profiles.find((x) => x.provider === slug);
  if (p?.kind === 'endpoint' && p.wire === 'anthropic' && p.socket !== undefined)
    return `Claude proxy at ${p.socket} (sends data off this Mac)`;
  if (p?.kind !== 'endpoint' || p.socket !== undefined || vendorAt(list, p) !== undefined) return undefined;
  return `${new URL(p.baseUrl).host} (you call it ${vendorName(slug)})`;
}

const inDollars = (micro: number): string => `${Number((micro / 1_000_000).toFixed(2))} dollars`;
/**
 * What the owner reads under the line of an entry that says more than names: whose models, through which sign-in, how
 * dear, and what holds the money.
 */
export function entryWords(r: Reader, { key, value }: { key: string; value: Json }, o: Known): string[] {
  if (!isObject(value)) return [];
  const nameOf = (p: Profile): string =>
    vendorAt(o.list, p)?.name ?? calledInEntry(key, o) ?? vendorName(p.provider);
  const space = spaceName(key.split('/')[0] ?? '');
  const [every, billing, models] = [value['everyModel'], value['billing'], value['models']];
  const { profiles } = o.profiles.read();
  const said = isObject(value['profiles']) ? value['profiles'] : {};
  const barred = profiles
    .filter((p) => key.endsWith(`/${p.provider}`) && said[p.profile] === false)
    .map((p) => `${space} may not use this sign-in at ${nameOf(p)}.`);
  const day = ceilingOf(r, 'day');
  const within = day === null ? '' : `, within your limit of ${inDollars(day)} a day`;
  const all = (isObject(every) ? Object.keys(every) : []).flatMap((id) => {
    const yes = everyModelIn(value, id);
    if (yes === null) return [];
    const p = profiles.find((x) => x.profile === id);
    if (p === undefined) return [`${space} may use every model of a sign-in that is not there any more.`];
    const paid =
      p.kind === 'plan_login'
        ? ', on your plan'
        : `, up to ${yes.outputUpTo} dollars for a million tokens${within}`;
    return [
      `${space} may use every model of ${nameOf(p)} through this sign-in, also those that come later${paid}.`,
    ];
  });
  const taken = (Array.isArray(models) ? models : [])
    .filter(isObject)
    .filter((m) => m['automatic'] === true)
    .map((m) => modelName(named(m)));
  return [
    ...barred,
    ...all,
    ...(taken.length === 0
      ? []
      : [`Automatic may take ${taken.join(' and ')} by itself, for the hardest work.`]),
    ...(isObject(billing) && billing['overage'] === false
      ? ['You have seen that paid extra use is switched off in that plan.']
      : []),
    ...profiles
      .filter((p) => key.endsWith(`/${p.provider}`))
      .flatMap((p) => paidWords(value, p.profile, nameOf(p))),
  ];
}

/** On the computer of another person: whose account it is, and whose money (R-248). */
function paidWords(value: JsonObject, profile: string, at: string): string[] {
  const paid = paidIn(value, profile);
  if (paid === null) return [];
  const whose =
    paid.account === null
      ? `${at} does not say whose account this is. You say that it is yours.`
      : `The account at ${at} is ${paid.account}. You say that it is yours.`;
  return [whose, paid.by === 'self' ? 'You pay for it.' : 'Whoever runs this computer pays for it.'];
}

/** The key of a sign-in has opened its catalogue, so it waits for none any more. */
export function noteKey(store: Store, profile: string): void {
  store.tx((t) => {
    const row = t
      .prepare(
        `UPDATE accounts SET state = 'ok', rev = rev + 1 WHERE id = ? AND kind = 'provider' AND state = 'needs_sign_in'
         RETURNING rev`,
      )
      .get([profile]);
    if (row !== undefined)
      t.append({ type: 'connection.changed', payload: { accountId: profile, rev: Number(row['rev']) } });
  });
}
