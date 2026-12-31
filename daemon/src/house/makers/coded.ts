import type { Json, JsonObject } from '@xinu/proto';
import { ConnectionError } from '../../connections/oauth.ts';
import type { Entry, ServiceSaid } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { NearAsk } from '../accounts.ts';
import type { Description, Method } from '../describe/check.ts';
import { type Done, type Thing, isWell, trouble } from '../describe/run.ts';
import { type Ability, type Kind, type Value, isTold } from '../model.ts';

// Makers whose published interface no description can hold: their answers have to be put together out of several, or say
// a colour in numbers of their own. The code beside this file writes the requests and reads the answers. It is given a way
// to its maker and never sees an address or a key, and what a maker says gets no further than the forms of our model.

export interface Question {
  method: Method;
  /** With its query. */
  path: string;
  json?: Json;
  /** The answer is a picture. */
  isPicture?: true;
}
/** Asks the maker, or the one thing at home that this account is for. */
export type AskMaker = (q: Question, what: NearAsk) => Promise<ServiceSaid>;

export interface Wish {
  ref: string;
  ability: Ability;
  value: Value;
  /** A lamp that is off is to stay off. */
  quiet: boolean;
  /** Of a volume: nothing sets it louder. */
  most: number;
}
export interface Coded {
  /** Its requests stand in the code, so those in here are none. */
  readonly d: Description;
  /** Of a maker whose things stand at home: how they announce themselves. Each of them is an account of its own. */
  readonly sign?: string;
  /** It speaks TLS with a certificate that it made itself: the one of the first time counts from then on. */
  readonly isSealed?: true;
  /** Entries beside the key. */
  readonly entries?: readonly Entry[];
  /** The owner enters where it is. */
  readonly byAddress?: true;
  /** What the sheet says before anything is asked. */
  readonly note?: string;
  /** Without a key that somebody typed: one request, over and over until a button is pressed. Null: not pressed yet. */
  readonly pressed?: (ask: AskMaker) => Promise<string | null>;
  list(ask: AskMaker): Promise<Thing[]>;
  act(ask: AskMaker, w: Wish): Promise<Done>;
  /** What a camera of its own shows now, as a JPEG. Absent: it has none that shows us anything. */
  still?(ask: AskMaker, ref: string): Promise<Uint8Array>;
}

/** What a description of such a maker says beside its code. */
export function about(
  o: Pick<Description, 'slug' | 'name' | 'origin' | 'key' | 'can'> & { kind: Kind },
): Description {
  const { kind, ...more } = o;
  const nowhere = { method: 'POST' as const, path: '/' };
  return {
    ...{ v: 1 as const, ...more },
    things: { request: nowhere, each: '', id: '', name: '', kind },
    abilities: {},
  };
}

export const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
/** An object in every case: of what is none, nothing is there. */
export const objectOf = (v: Json | undefined): JsonObject => (isObject(v) ? v : {});
export const listOf = (v: Json | undefined): JsonObject[] => (Array.isArray(v) ? v.filter(isObject) : []);
export const textOf = (v: Json | undefined): string => (typeof v === 'string' ? v : '');
export const numberOf = (v: Json | undefined): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

/** The body of an answer to a question. Throws where it is the account that does not work. */
export function told({ status, body }: ServiceSaid): Json {
  const met = trouble(status);
  if (met !== null) throw met;
  if (!isWell(status)) throw new ConnectionError('bad_answer');
  return body;
}

/** The values that are of a form of ours. What is undefined was not said. */
export const statesOf = (all: Partial<Record<Ability, Value | undefined>>): Thing['states'] =>
  (Object.entries(all) as [Ability, Value | undefined][]).flatMap(([ability, value]) =>
    value !== undefined && isTold(ability, value) ? [{ ability, value }] : [],
  );
export const onOff = (v: Json | undefined): Value | undefined =>
  typeof v === 'boolean' ? (v ? 'on' : 'off') : undefined;
/** A brightness of a hundred steps. What is hardly bright is still no darkness. */
export const share = (v: number | undefined): number | undefined =>
  v === undefined ? undefined : v > 0 ? Math.min(100, Math.max(1, Math.round(v))) : 0;
/** In tenths of a degree, as the house counts. */
export const tenths = (v: number | undefined, isFahrenheit = false): number | undefined =>
  v === undefined ? undefined : Math.round((isFahrenheit ? (v - 32) / 1.8 : v) * 10);
export const degrees = (v: number, isFahrenheit: boolean): number =>
  isFahrenheit ? Math.round((v / 10) * 1.8 + 32) : v / 10;

export const refused: Done = { result: 'refused', also: [] };
export const silent: Done = { result: 'no_answer', also: [] };
/** What it says of itself after it was asked for something. That it says nothing then is no word on whether it was done. */
export const after = <T>(said: Promise<T>): Promise<T | null> =>
  said.catch((e: unknown) => {
    if (e instanceof XinuError) return null;
    throw e;
  });
