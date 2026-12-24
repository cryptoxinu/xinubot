import type { Kind } from './kinds.ts';
import { distance, wordSet } from './text.ts';

/** What the value after a word looks like. */
export type Want = 'word' | 'number' | 'id' | 'key' | 'phrase';
export interface Cue {
  kind: Kind;
  field: string;
  want: Want;
}

const PASSWORD_WORDS = wordSet(
  'password passwd pass pw pwd passwort kennwort contraseña contrasena senha wachtwoord passe paswd',
);
/** "password" in six languages and in every slip of fast typing. */
export function isPasswordWord(word: string): boolean {
  const w = word.replace(/0/g, 'o');
  if (PASSWORD_WORDS.has(w)) return true;
  return (
    w.length >= 6 && w.length <= 10 && w.startsWith('p') && w.endsWith('d') && distance(w, 'password') <= 2
  );
}

const cue = (kind: Kind, field: string, want: Want): Cue => ({ kind, field, want });
const PASSWORD = cue('login', 'password', 'word');
const CODE = cue('code', 'code', 'number');
const IDENTITY = cue('identity', 'number', 'number');
const PASSPORT = cue('identity', 'number', 'id');

/** The words that name a secret (R-312, step 2). */
const CUES: readonly [RegExp, Cue][] = [
  [/^(?:passcodes?|pincode|pin|puk|unlock)$/, CODE],
  [/^(?:cvv2?|cvc2?|cid)$/, cue('card', 'code', 'number')],
  [/^(?:alarm|door|gate|garage|lockbox|locker|mailbox|safe|combo|combination|entry|disarm|voicemail)$/, CODE],
  [/^(?:code|codes|opens)$/, CODE],
  [/^(?:ssn|social)$/, IDENTITY],
  [/^(?:passport|pasport|licen[cs]e|steuer-id|traveler|traveller)$/, PASSPORT],
  [/^(?:iban)$/, cue('bank', 'number', 'id')],
  [/^(?:routing|sort)$/, cue('bank', 'routing', 'number')],
  [/^(?:acct|account)$/, cue('bank', 'number', 'number')],
  [/^(?:customer)$/, cue('membership', 'number', 'number')],
  [/^(?:insurance|tax|id)$/, IDENTITY],
  [/^(?:key|keys|token|tokens|secret)$/, cue('key', 'key', 'key')],
  [/^(?:serial)$/, cue('licence', 'key', 'key')],
  [/^passphrase$/, cue('login', 'password', 'phrase')],
  [/^phrase$/, cue('recovery', 'codes', 'phrase')],
  [/^(?:wifi|wi-fi|wify|wlan|hotspot)$/, cue('wifi', 'password', 'key')],
  [/^(?:login|loggin|log-in|logon)$/, cue('login', 'password', 'key')],
  [/^(?:question|maiden)$/, cue('note', 'text', 'word')],
];
const FUZZY: readonly [string, Cue][] = [
  ['alarm', CODE],
  ['garage', CODE],
  ['passport', PASSPORT],
  ['social', IDENTITY],
];

export function cueOf(word: string): Cue | undefined {
  if (isPasswordWord(word)) return PASSWORD;
  for (const [name, found] of CUES) if (name.test(word)) return found;
  for (const [name, found] of FUZZY) if (word.length >= 5 && distance(word, name) === 1) return found;
  return undefined;
}

/** Words between the name of a secret and its value. */
export const LINK =
  /^(?:is|are|was|to|its|it's|it’s|ist|es|est|sind|=|:|->|-|–|—|now|reads|with|no|nr|number|num|#)$/;
/** The word after makes it another thing: a licence plate, a code review. */
export const OTHER_AFTER = wordSet('plate review sale renewal reset manager page field base drop');
/** The word before makes the number a reference: an employee ID, an error code. */
export const OTHER_BEFORE = wordSet(
  'employee meeting order ticket case user tracking booking student transaction reference product model device session',
  'call event invoice area zip post postal error exit status country promo discount coupon voucher dress qr bar source',
  'flight confirmation part po',
);
/** Where the value ends when it was spoken. */
export const ENDS = wordSet(
  "all no and then please don't dont for that's thats yesterday expires security in if so she he they we i never now which",
  'when routing password code',
);
/** What makes the number a size, a sum or a time. */
export const UNIT =
  /^(?:mm|cm|m|km|kg|g|grams?|dollars?|euros?|eur|usd|gbp|percent|%|minutes?|mins?|hours?|days?|weeks?|people|items?|units?|by|x|am|pm|o'clock)$/;
export const BEFORE_A_TIME = /^(?:for|at|by|in|around|until|till|before|after)$/;
