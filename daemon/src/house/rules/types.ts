import type { HouseGroup, HousePart, Json } from '@xinu/proto';
import type { JSONSchema } from '../../models/types.ts';
import { ABILITIES, type Ability, type Value } from '../model.ts';

// `HouseRule` as R-479 types it. Every length of time in it is in seconds, and every temperature in tenths of a degree.

/** "Everything": the word of a rule, and never the id of a group. */
export const EVERYTHING = 'everything';
export const MINUTE = 60;
export const HOUR = 60 * MINUTE;
/** Of the sun, before or after. */
export const MOST_OFFSET = 3 * HOUR;
/** A firing that is older than this when the server is back is not run, unless the rule says otherwise. */
export const WINDOW = 5 * MINUTE;
export const MOST_WINDOW = 6 * HOUR;
export const MOST_AFTER = 24 * HOUR;
export const MOST_FOR = 12 * HOUR;
/** How far back a proposed rule looks. */
export const REPLAY_DAYS = 7;

export type Presence = 'i_arrive' | 'i_leave' | 'first_arrives' | 'last_leaves';
export type Yes = 'motion' | 'contact' | 'leak' | 'smoke' | 'gas';
export type Measured = 'temperature' | 'humidity' | 'light' | 'battery' | 'watts';
export type Read = Yes | Measured;
export type Press = 'single' | 'double' | 'long';
export type Op = 'above' | 'below';

export interface WhenSun {
  sun: 'rise' | 'set';
  offset: number;
}
/** `value`: of what says yes or no, which of the two; else the line that is crossed, with `op`. */
export interface Sensed {
  sensor: string;
  what: Read;
  op?: Op;
  value?: boolean | number;
}
export interface Stands {
  state: string;
  ability: Ability;
  is: Value;
}
export type HouseWhen =
  | WhenSun
  | { presence: Presence }
  | (Sensed & { margin?: number })
  | (Stands & { for?: number })
  | { scene: string }
  | { button: string; press: Press };
export type Cond =
  { between: [string, string] } | { sun: 'up' | 'down' } | { home: 'somebody' | 'nobody' } | Stands | Sensed;
export interface RuleAct {
  part?: string;
  group?: string;
  scene?: string;
  ability?: Ability;
  value?: Value;
}
export interface Then {
  after?: number;
  at?: 'sunrise' | 'sunset';
  do: RuleAct[];
}
export interface HouseRule {
  /** Null: one of the triggers of L19 starts it. */
  when: HouseWhen | null;
  onlyIf?: Cond[];
  do: RuleAct[];
  except?: string[];
  then?: Then;
  window?: number;
}

/** What a rule is checked against, worded with and tried on. */
export interface RuleHouse {
  parts: readonly HousePart[];
  groups: readonly HouseGroup[];
  /** Null: the owner has not said yet where the house is. */
  place: Place | null;
}
/** In tenths of a degree, with the zone of the house. */
export interface Place {
  lat: number;
  lon: number;
  tz: string;
}

export const YES: readonly Yes[] = ['motion', 'contact', 'leak', 'smoke', 'gas'];
export const MEASURED: readonly Measured[] = ['temperature', 'humidity', 'light', 'battery', 'watts'];
export const isYes = (what: Read): what is Yes => (YES as readonly string[]).includes(what);
/** So far back over the line a value has to go before it can cross it again (R-480). */
export const MARGIN: Readonly<Record<Measured, number>> = {
  ...{ temperature: 5, humidity: 2, light: 10, battery: 2, watts: 2 },
};
export const PRESENCES: readonly Presence[] = ['i_arrive', 'i_leave', 'first_arrives', 'last_leaves'];

// The forms. A union is told apart by the one name that only its member has, so a fault speaks of the member that was meant.

const int = (minimum: number, maximum: number): JSONSchema => ({ type: 'integer', minimum, maximum });
const oneOf = (...values: readonly string[]): JSONSchema => ({ type: 'string', enum: [...values] });
const ID: JSONSchema = { type: 'string', minLength: 1, maxLength: 64 };
const ANY: JSONSchema = {
  type: ['string', 'integer', 'boolean', 'object'],
  maxLength: 40,
};
const form = (properties: Record<string, JSONSchema>, ...optional: string[]): JSONSchema => ({
  ...{ type: 'object', properties, additionalProperties: false },
  required: Object.keys(properties).filter((k) => !optional.includes(k)),
});
const TIME: JSONSchema = { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', maxLength: 5 };
const ABILITY = oneOf(...ABILITIES);
const SENSED = {
  ...{ sensor: ID, what: oneOf(...YES, ...MEASURED), op: oneOf('above', 'below') },
  value: { type: ['boolean', 'integer'] } satisfies JSONSchema,
};
const STANDS = { state: ID, ability: ABILITY, is: ANY };

export const WHENS: Readonly<Record<string, JSONSchema>> = {
  sun: form({ sun: oneOf('rise', 'set'), offset: int(-MOST_OFFSET, MOST_OFFSET) }),
  presence: form({ presence: oneOf(...PRESENCES) }),
  sensor: form({ ...SENSED, margin: int(0, 1000) }, 'op', 'value', 'margin'),
  state: form({ ...STANDS, for: int(1, MOST_FOR) }, 'for'),
  scene: form({ scene: ID }),
  button: form({ button: ID, press: oneOf('single', 'double', 'long') }),
};
export const CONDS: Readonly<Record<string, JSONSchema>> = {
  between: form({ between: { type: 'array', items: TIME, minItems: 2, maxItems: 2 } }),
  sun: form({ sun: oneOf('up', 'down') }),
  home: form({ home: oneOf('somebody', 'nobody') }),
  state: form(STANDS),
  sensor: form(SENSED, 'op', 'value'),
};
const VALUED = { ability: ABILITY, value: ANY };
export const ACTS: Readonly<Record<string, JSONSchema>> = {
  part: form({ part: ID, ...VALUED }),
  group: form({ group: ID, ...VALUED }),
  scene: form({ scene: ID }),
};
const LIST = (maxItems: number): JSONSchema => ({
  ...{ type: 'array', items: { type: 'object' }, minItems: 1, maxItems },
});
export const MOST_ACTS = 10;
export const THEN: JSONSchema = form(
  { after: int(1, MOST_AFTER), at: oneOf('sunrise', 'sunset'), do: LIST(MOST_ACTS) },
  ...['after', 'at'],
);
export const RULE: JSONSchema = form(
  {
    ...{ when: { type: ['object', 'null'] }, onlyIf: LIST(5), do: LIST(MOST_ACTS) },
    except: { type: 'array', items: ID, minItems: 1, maxItems: 50, uniqueItems: true },
    ...{ then: { type: 'object' }, window: int(1, MOST_WINDOW) },
  },
  ...['onlyIf', 'except', 'then', 'window'],
);

/** The name by which a member of one of the unions is known, or null for what is none. */
export const memberOf = (of: Readonly<Record<string, JSONSchema>>, v: unknown): string | null =>
  typeof v === 'object' && v !== null ? (Object.keys(of).find((k) => Object.hasOwn(v, k)) ?? null) : null;

/** For the model, which writes one. The words are few, as each request pays for them. */
export const RULE_WORDS =
  '{when, onlyIf?, do, except?: part ids, then?: {after: seconds | at:"sunrise"|"sunset", do}, window?: seconds}. when: {sun:"rise"|"set", offset: seconds, below 0 for before} | {presence:"i_arrive"|"i_leave"|"first_arrives"|"last_leaves"} | {sensor: part, what:"motion"|"contact"|"leak"|"smoke"|"gas", value: boolean, contact is true when closed} | {sensor: part, what:"temperature" in tenths|"humidity"|"light"|"battery"|"watts", op:"above"|"below", value, margin?} | {state: part, ability, is, for?: seconds} | {scene: id} | {button: part, press:"single"|"double"|"long"} | null with a trigger beside the rule. onlyIf: [{between:["22:00","06:00"]} | {sun:"up"|"down"} | {home:"somebody"|"nobody"} | {state: part, ability, is} | {sensor: part, what, op?, value}]. do: [{part, ability, value} | {group: id or "everything", ability, value} | {scene: id}].';

export const isSame = (a: Json | undefined, b: Json | undefined): boolean => canon(a) === canon(b);
const canon = (v: Json | undefined): string =>
  JSON.stringify(v, (_, x: unknown) =>
    typeof x === 'object' && x !== null && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([p], [q]) => (p < q ? -1 : 1)))
      : x,
  ) ?? '';
