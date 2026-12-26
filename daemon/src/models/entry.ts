import type { Json, JsonObject } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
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
  /** The owner has seen that the vendor does not train on what it is sent. */
  trainsNot?: boolean;
  /** The same, of a plan: when the owner said that nothing is paid beside it. */
  noExtraUseAt?: number;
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
    trains: a.trainsNot === true ? 'no' : (had['trains'] ?? 'unknown'),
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

const inDollars = (micro: number): string => `${Number((micro / 1_000_000).toFixed(2))} dollars`;
/**
 * What the owner reads under the line of an entry that says more than names: whose models, through which sign-in, how
 * dear, and what holds the money.
 */
export function entryWords(
  r: Reader,
  { key, value }: { key: string; value: Json },
  o: { profiles: Pick<Profiles, 'read'>; list: VendorList },
): string[] {
  if (!isObject(value)) return [];
  const space = spaceName(key.split('/')[0] ?? '');
  const [every, billing, models] = [value['everyModel'], value['billing'], value['models']];
  const { profiles } = o.profiles.read();
  const day = ceilingOf(r, 'day');
  const within = day === null ? '' : `, within your limit of ${inDollars(day)} a day`;
  const all = (isObject(every) ? Object.keys(every) : []).flatMap((id) => {
    const yes = everyModelIn(value, id);
    if (yes === null) return [];
    const p = profiles.find((x) => x.profile === id);
    if (p === undefined) return [`${space} may use every model of a sign-in that is not there any more.`];
    const vendor = vendorAt(o.list, p)?.name ?? vendorName(p.provider);
    const paid =
      p.kind === 'plan_login'
        ? ', on your plan'
        : `, up to ${yes.outputUpTo} dollars for a million tokens${within}`;
    return [
      `${space} may use every model of ${vendor} through this sign-in, also those that come later${paid}.`,
    ];
  });
  const taken = (Array.isArray(models) ? models : [])
    .filter(isObject)
    .filter((m) => m['automatic'] === true)
    .map((m) => modelName(named(m)));
  return [
    ...all,
    ...(taken.length === 0
      ? []
      : [`Automatic may take ${taken.join(' and ')} by itself, for the hardest work.`]),
    ...(isObject(billing) && billing['overage'] === false
      ? ['You have seen that paid extra use is switched off in that plan.']
      : []),
  ];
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
