import { ConnectionError } from '../../connections/oauth.ts';
import type { Credentials } from '../../connections/types.ts';
import type { NumberFacts } from '../line.ts';

/** The sound of one telephone, as the service sends it and takes it. */
export interface Media {
  /** What is said there, in pieces of 16,000 samples a second. */
  onSound(fn: (pcm: Uint8Array) => void): void;
  /** What was put behind a mark has been heard, or was thrown away. */
  onMark(fn: (name: string) => void): void;
  onKey(fn: () => void): void;
  /** Once. The connection was lost, or the call is over. */
  onEnd(fn: () => void): void;
  play(pcm: Uint8Array): void;
  mark(name: string): void;
  /** Throws away what is not heard yet. Its marks come back at once. */
  clear(): void;
}

/** What a service tells of its calls by itself. */
export type CarrierNews = { call: string } & (
  | { is: 'rings'; from: string | null; to: string }
  | { is: 'answered' }
  /** The tone after which a machine takes a message. */
  | { is: 'tone' }
  /** `failed` is also the word for a line that was lost in the middle of a talk. */
  | { is: 'over'; how: 'done' | 'busy' | 'no_answer' | 'failed' }
);

export interface DialTo {
  to: string;
  /** Names the order: the same one a second time rings nobody. */
  command: string;
  mostSeconds: number;
  ringSeconds: number;
  /** Listens for the tone of a machine that takes messages. */
  hearsTone: boolean;
}
/** Where the service brings the sound of a call, and by which word it is known there. */
export interface Meets {
  sound: string;
  events: string;
}

export interface CarrierFacts {
  /** The numbers of the owner there from which can be called. */
  numbers: string[];
}

/** The service has closed the account, or its key. `message` is for the owner. */
export class AccountClosed extends Error {}
/** It is certain that it took no order. */
export class Refused extends Error {}

/** The account and the way to it, as they are lent for one piece of work. */
export interface Lent {
  c: Credentials;
  signal: AbortSignal;
}
/** The one key of the account. The owner typed it in, so it is an entry, and no token of a sign-in. */
export function keyOf({ c }: Lent): string {
  const key = c.entry('token');
  if (key === undefined || key === '') throw new ConnectionError('key_missing');
  return key;
}

/**
 * All that this program needs of a phone service, and nothing of how a call is led. A second service is one more file with
 * this in it, one row of prices and one connection.
 */
export interface Carrier {
  id: string;
  name: string;
  /** Under which its prices stand. */
  model: string;
  /** What its rules want of a call that the owner has to know, in one plain sentence (R-697). */
  rules: string | null;
  /** That it ends a call which it has dialled at the time that was given with the order, whether or not we live. */
  keepsTime: boolean;
  /** The service enforces mostSeconds on answer, even if we disappear immediately. */
  keepsAnswerTime: boolean;
  facts(l: Lent): Promise<CarrierFacts>;
  lookUp(l: Lent, number: string): Promise<NumberFacts>;
  dial(l: Lent, o: DialTo & { from: string; meets: Meets }): Promise<{ id: string }>;
  /** False: whoever called has gone. */
  answer(l: Lent, id: string, o: { command: string; meets: Meets; mostSeconds: number }): Promise<boolean>;
  hangUp(l: Lent, id: string): Promise<void>;
  press(l: Lent, id: string, o: { command: string; keys: string }): Promise<void>;
  isAlive(l: Lent, id: string): Promise<boolean>;
  /** The call that runs now for this order of ours, when its answer was lost. Null: none does. */
  find(l: Lent, command: string): Promise<string | null>;
  /** Null: it is not from the service, or nothing that matters here. `heads`: with small letters. */
  news(o: { key: string; heads: Heads; body: string; now: number }): CarrierNews | null;
  /** Whether it is the service that opens this connection for sound. */
  isTheirs(o: { key: string; heads: Heads; url: string; now: number }): boolean;
  /** The messages on it. */
  sound: Speaks;
}
export type Heads = Readonly<Record<string, string | string[] | undefined>>;

/** How one message on the connection for sound is read and written. */
export interface Speaks {
  /** `call`: whose sound it is, as the first message says it. */
  read(text: string):
    | { is: 'begin'; call: string }
    | { is: 'sound'; pcm: Uint8Array }
    | { is: 'mark'; name: string }
    /** Somebody has pressed a key there. */
    | { is: 'key' }
    | { is: 'end' }
    | null;
  /** One of these for each call, as sound is brought to the rate of the line piece by piece. */
  sound(): (pcm: Uint8Array) => string;
  hears(): (piece: Uint8Array) => Uint8Array;
  mark(name: string): string;
  clear: string;
}
