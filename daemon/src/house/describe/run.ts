import type { HouseAbility, HouseKind, Json, JsonObject } from '@xinu/proto';
import { ConnectionError } from '../../connections/oauth.ts';
import type { AskService, Credentials, ServiceSaid } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import { type Ability, type Value, isAct, isTold, shownText } from '../model.ts';
import {
  type Description,
  type Field,
  MOST_ANSWER,
  MOST_BODY,
  type Reading,
  type Request,
  type Said,
  type Slot,
  type Test,
  sizeOf,
  wordOf,
} from './check.ts';
import { namesPlace, nearOf } from './near.ts';

// Does what a checked description says, and nothing beside it (rule 70). What a maker answers is outside text: of it only
// the values at the pointers get any further, in the forms of our own model.

/** How the key of an account is entered and kept. */
export const KEY = 'key';
/** What a maker calls a device goes into addresses, so it is of plain letters. */
export const REF = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
/** As many as a house has at most. */
export const MOST_THINGS = 500;
/** Of one thing at home, which is one switch of the owner's with all that it has. */
export const MOST_PARTS = 32;

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

/** One thing as its maker tells of it now. */
export interface Thing {
  ref: string;
  name: string;
  model?: string;
  room?: string;
  abilities: Ability[];
  /** The maker reaches it. Without that it has no states: what the maker kept is of some time before. */
  answers: boolean;
  states: { ability: Ability; value: Value }[];
  /** Of a maker that has things of several kinds. Else they are of the one that its description names. */
  kind?: HouseKind;
  /** Its maker does not know what it moves, so the owner is asked before anybody but them moves it. */
  unsaid?: true;
}

/** The value at a pointer (RFC 6901), or undefined. */
export function at(v: Json | undefined, pointer: string): Json | undefined {
  let now = v;
  for (const step of pointer.split('/').slice(1)) {
    const name = step.replaceAll('~1', '/').replaceAll('~0', '~');
    if (Array.isArray(now)) now = /^\d{1,6}$/.test(name) ? now[Number(name)] : undefined;
    else now = isObject(now) && Object.hasOwn(now, name) ? now[name] : undefined;
  }
  return now;
}
const holds = (t: Test, v: Json): boolean => t.is.some((x) => x === (at(v, t.at) ?? null));
const own = <T>(table: Readonly<Record<string, T>>, name: Json | undefined): T | undefined =>
  Object.hasOwn(table, wordOf(name)) ? table[wordOf(name)] : undefined;

function valueOf(f: Partial<Field>, v: Json): Value | undefined {
  const told = at(v, f.at ?? '');
  if (f.is !== undefined) return own(f.is, told);
  if (typeof told === 'number') return Math.round(told * (f.times ?? 1));
  return f.times === undefined && (typeof told === 'string' || typeof told === 'boolean') ? told : undefined;
}
/** Undefined where it says nothing of this, or something of another form than ours. */
function readOf(ability: Ability, r: Reading, v: Json): Value | undefined {
  if ((r.if !== undefined && !holds(r.if, v)) || (r.unless !== undefined && holds(r.unless, v)))
    return undefined;
  let value: Value | undefined;
  if (r.fields === undefined) value = valueOf(r, v);
  else {
    const all = Object.entries(r.fields).map(([name, f]) => [name, valueOf(f, v)] as const);
    const told = all.filter((x): x is [string, Json] => x[1] !== undefined);
    // Of a colour a half is none, and a sensor may measure less than the others of its kind.
    if (ability === 'sensor' ? told.length > 0 : told.length === all.length) value = Object.fromEntries(told);
  }
  return value === undefined || value === null || !isTold(ability, value) ? undefined : value;
}

/** What a thing calls itself, where it says it in a form that can be asked for. */
function refOf({ things }: Description, v: Json): string | null {
  const ref = at(v, things.id);
  return (typeof ref === 'string' || typeof ref === 'number') && REF.test(String(ref)) ? String(ref) : null;
}
function thingOf(d: Description, v: Json, key: string | null): Thing[] {
  const { things: t, abilities } = d;
  const ref = refOf(d, v);
  if (ref === null || t.needs?.some((p) => at(v, p) === undefined) === true) return [];
  const can = (Object.entries(abilities) as [HouseAbility, (typeof abilities)[HouseAbility] & object][])
    .filter(([, a]) => a.has === undefined || holds(a.has, v))
    .map(([ability, { read }]) => ({ ability, read }));
  if (can.length === 0) return [];
  const answers = t.answers === undefined || holds(t.answers, v);
  if (key !== null && ref.includes(key)) throw new ConnectionError('bad_answer');
  const text = (pointer: string | undefined): string => {
    const said = pointer === undefined ? undefined : at(v, pointer);
    // A maker that sends the key back would have it stand on a tile, and in front of a model.
    if (key !== null && typeof said === 'string' && said.includes(key))
      throw new ConnectionError('bad_answer');
    return typeof said === 'string' ? shownText(said) : '';
  };
  const [name, model, room] = [text(t.name), text(t.model), text(t.room)];
  return [
    {
      ...{ ref, name: name === '' ? d.name : name, answers },
      ...(model === '' ? {} : { model }),
      ...(room === '' ? {} : { room }),
      abilities: can.map((c) => c.ability),
      states: !answers
        ? []
        : can.flatMap(({ ability, read }) => {
            const value = readOf(ability, read, v);
            return value === undefined ? [] : [{ ability, value }];
          }),
    },
  ];
}

/** What fills the places of one act. Undefined for a value that the table of a slot does not have. */
function filled(slots: Readonly<Record<string, Slot>>, value: Value): Record<string, Json> | undefined {
  const all = Object.entries(slots).map(([name, s]) => {
    const part = s.of === undefined ? value : isObject(value) ? value[s.of] : undefined;
    if (s.is !== undefined) return [name, own(s.is, part)] as const;
    // Without a table only a number goes out: a text would say in their words what nobody has looked at.
    if (typeof part !== 'number') return [name, undefined] as const;
    return [name, Number((part * (s.times ?? 1)).toFixed(4))] as const;
  });
  return all.some(([, v]) => v === undefined) ? undefined : (Object.fromEntries(all) as Record<string, Json>);
}
/** A text that is one place alone becomes the value itself, so that a number stays one. */
function put(v: Json, places: Readonly<Record<string, Json>>): Json {
  if (Array.isArray(v)) return v.map((x) => put(x, places));
  if (isObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, put(x, places)]));
  if (typeof v !== 'string') return v;
  const whole = /^\{([a-z]+)\}$/.exec(v)?.[1];
  if (whole !== undefined) return places[whole] ?? null;
  return v.replace(/\{([a-z]+)\}/g, (_, name: string) => wordOf(places[name]));
}

export interface Ways {
  ask: AskService;
  c: Credentials;
  signal: AbortSignal;
}
/** Null: a thing at home that asks for none. */
export function keyOf(d: Pick<Description, 'key'>, { c }: Pick<Ways, 'c'>): string | null {
  if (d.key === undefined) return null;
  const key = c.entry(KEY);
  if (key === undefined || !/^[\x21-\x7e]+$/.test(key)) throw new ConnectionError('expired');
  return key;
}
/** Stands for the place of a thing at home, which this file does not know. It leads nowhere. */
export const AT_HOME = 'http://home.invalid';
async function asked(
  d: Description,
  q: Request,
  { ask, c, signal }: Ways,
  places: Readonly<Record<string, Json>> = {},
  more: JsonObject = {},
): Promise<ServiceSaid> {
  const pathOf = (all: Readonly<Record<string, Json>>): string =>
    q.path.replace(/\{([a-z]+)\}/g, (_, name: string) => encodeURIComponent(wordOf(all[name])));
  const path = pathOf(places);
  const base = nearOf(d) === null ? d.origin : AT_HOME;
  const url = new URL(path, base);
  // The check has seen the path, and the places have forms of their own. This holds whatever they let through.
  if (url.origin !== base || url.pathname !== path) throw new ConnectionError('not_supported');
  const key = keyOf(d, { c });
  const body = q.body === undefined ? undefined : { ...(put(q.body, places) as JsonObject), ...more };
  if (body !== undefined && sizeOf(body) > MOST_BODY) throw new ConnectionError('not_supported');
  // Put together out of its slots, a text can name a place that none of them names. What the thing calls itself is its own.
  const plain = { ...places, thing: 'x' };
  if (nearOf(d) !== null && namesPlace([decodeURIComponent(pathOf(plain)), put(q.body ?? {}, plain), more]))
    throw new ConnectionError('not_supported');
  return ask({
    ...{ url: url.href, method: q.method, signal, maxBytes: MOST_ANSWER },
    headers:
      d.key === undefined || key === null
        ? {}
        : { [d.key.header.toLowerCase()]: d.key.value.replace('{key}', () => key) },
    ...(body === undefined ? {} : { json: body }),
  }).catch((e: unknown) => {
    // One that is too large says nothing of the key, which would be forgotten without a reason.
    throw e instanceof XinuError && e.code === 'unsupported' ? new ConnectionError('bad_answer') : e;
  });
}
export const isWell = (status: number): boolean => status >= 200 && status < 300;
/** Of the account, and not of one thing. Null: the rest is a matter of what was asked. */
export function trouble(status: number): ConnectionError | null {
  if (status === 401 || status === 403) return new ConnectionError('expired');
  if (status === 429) return new ConnectionError('turned_away');
  return status >= 500 ? new ConnectionError('server_unreachable') : null;
}

/** All things of the account with what they are now, in one request. */
export async function thingsOf(d: Description, w: Ways): Promise<Thing[]> {
  const { status, body } = await asked(d, d.things.request, w);
  const met = trouble(status);
  if (met !== null) throw met;
  const told = at(body, d.things.each);
  // A thing at home speaks of itself alone, so what it says is no list.
  const isNear = nearOf(d) !== null;
  const list = isNear && isObject(told) ? [told] : told;
  if (!isWell(status) || !Array.isArray(list)) throw new ConnectionError('bad_answer');
  // One switch of the owner's stands for all of its parts, so a thing with more of them than a thing has is refused.
  if (isNear && list.length > MOST_PARTS) throw new ConnectionError('bad_answer');
  // One that is starting may answer before it knows who it is. That is no word on whether it is there.
  // One that says of itself that it has nothing has answered.
  if (isNear && list.length > 0 && !list.some((v) => refOf(d, v) !== null))
    throw new ConnectionError('bad_answer');
  const all = list.slice(0, MOST_THINGS).flatMap((v) => thingOf(d, v, keyOf(d, w)));
  // One that is named twice is one thing.
  return [...new Map(all.map((x) => [x.ref, x])).values()];
}

export interface Done {
  result: Said;
  /** What is so now beside what was asked: a lamp that got a brightness is on. */
  also: { ability: Ability; value: Value }[];
}
/** Asks one thing for one value. Throws where it is the account that does not work. */
export async function doneAt(
  d: Description,
  w: Ways,
  q: { ref: string; ability: Ability; value: Value; quiet?: boolean },
): Promise<Done> {
  // No light at all is what a lamp is when it is off. It keeps its own brightness for the next time.
  const isDark = q.ability === 'level' && q.value === 0 && d.abilities.power?.set !== undefined;
  const { ability, value } = isDark ? { ability: 'power' as const, value: 'off' } : q;
  const a = d.abilities[ability];
  const places = a?.set === undefined ? undefined : filled(a.slots ?? {}, value);
  if (a?.set === undefined || places === undefined || !REF.test(q.ref) || !isAct(ability, value, {}))
    return { result: 'refused', also: [] };
  const wakes = q.quiet === true || a.wakes === undefined ? undefined : a.wakes;
  const { status, body } = await asked(d, a.set, w, { ...places, thing: q.ref }, wakes);
  const met = trouble(status);
  if (met !== null) throw met;
  if (!isWell(status)) return { result: 'refused', also: [] };
  // An answer that says something which nobody knows is no yes.
  const result = a.answer === undefined ? 'sent' : (own(a.answer.is, at(body, a.answer.at)) ?? 'sent');
  const isOn = wakes !== undefined && d.abilities.power !== undefined;
  return {
    result,
    also:
      result !== 'confirmed'
        ? []
        : isDark || isOn
          ? [{ ability: 'power', value: isDark ? 'off' : 'on' }]
          : [],
  };
}
