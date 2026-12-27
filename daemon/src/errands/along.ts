import { sha256Hex } from '@xinu/proto/signing';
import type { FormFacts } from '../browser/types.ts';
import { secretsIn } from '../redact/pattern-redactor.ts';
import { digestOfWords } from './app-key.ts';
import type { KeptPage } from './types.ts';

type Along = FormFacts['along'][number];

/** What a site makes anew for each visit. It says nothing of the form, so another value of it is no change. */
const ONE_TIME =
  /csrf|xsrf|token|nonce|viewstate|eventvalidation|authenticity|captcha|honeypot|timestamp|signature|(?:^|[^a-z])(?:sid|sig|ts|uuid|guid|elapsed|session|session_?id|request_?id|form_?build_?id|form_?time|rendered_?at|started_?at|_ga|gclid|client_?id)(?:$|[^a-z])/i;
export const isOneTime = (name: string): boolean => ONE_TIME.test(name.replace(/([a-z])([A-Z])/g, '$1_$2'));

const EMPTY = sha256Hex('');
/** With digests that nobody can try guesses against: a value that a sheet cannot show may be somebody's secret. */
export const sealed = (key: string, all: readonly Along[]): Along[] =>
  all.map((a) => (a.digest === EMPTY ? a : { ...a, digest: digestOfWords(key, a.digest) }));

const IS = ' = ';
const LONGEST_SHOWN = 60;
/** The name of one entry of `names`. */
export const nameIn = (entry: string): string => entry.split(IS)[0] ?? entry;
/** How the sheet says it: the name, and the value where a person can read it. */
export function shownAlong({ name, text = '' }: Along): string {
  const plain = name.replaceAll(IS, '=').slice(0, 100);
  const isShort = text !== '' && text.length <= LONGEST_SHOWN && /^[\p{L}\p{N}\p{P}\p{S} ]+$/u.test(text);
  const whole = `${plain}${IS}${text}`;
  // Many a form has the key of its own mailbox in it, and no row takes a key in plain words.
  return isShort && !isOneTime(name) && secretsIn(whole).length === 0 ? whole : plain;
}
/** The digest stands first, so that nothing reads it as the key that such a name can speak of. */
const heldAs = (name: string, digest: string): string => `${digest} ${name}`;
/** What is kept of it for the sheet. A value that cannot be shown there is known by its digest. */
export function keptAlong(all: readonly Along[]): Pick<KeptPage, 'names' | 'held'> {
  const held = all
    .filter((a) => !isOneTime(a.name) && shownAlong(a) === nameIn(shownAlong(a)))
    .map((a) => heldAs(nameIn(shownAlong(a)), a.digest));
  return {
    names: [...new Set(all.map(shownAlong))].sort(),
    ...(held.length === 0 ? {} : { held: [...new Set(held)].sort() }),
  };
}

const plain = (s: string): string => s.normalize('NFC').replace(/\s+/gu, ' ').trim().toLowerCase();
const digits = (s: string): string => (/^[+\d\s().-]{6,}$/.test(s) ? s.replace(/\D/g, '') : '');
/** Many a page keeps a second copy of what somebody has typed. */
const isCopy = (text: string, values: readonly string[]): boolean =>
  values.some((v) => plain(v) === plain(text) || (digits(v) !== '' && digits(v) === digits(text)));

/**
 * Whether the owner has seen that this goes along, as it is now. `values`: what stands on the sheet for the fields, which
 * goes there anyway.
 */
export function isSeenAlong(a: Along, kept: readonly KeptPage[], values: readonly string[]): boolean {
  const shown = shownAlong(a);
  const name = nameIn(shown);
  // Of a page with something new on it, the last word counts.
  const last = kept.findLast((k) => k.names.some((n) => nameIn(n) === name));
  if (last === undefined) return false;
  if (isOneTime(a.name) || (shown !== name && last.names.includes(shown))) return true;
  return (
    last.held?.includes(heldAs(name, a.digest)) === true ||
    (a.text !== undefined && a.text !== '' && isCopy(a.text, values))
  );
}

/** For each page what it sends along by its last word, for the sheet. */
export function namesOn(pages: readonly KeptPage[]): string[] {
  const now = pages.flatMap((k, i) =>
    k.names.filter(
      (n) =>
        !pages.slice(i + 1).some((x) => x.page === k.page && x.names.some((y) => nameIn(y) === nameIn(n))),
    ),
  );
  return [...new Set(now)].sort();
}
/** Whether a page that nobody has seen sends along only what the sheet names already. One that is empty is nothing. */
export const isOnSheet = (page: KeptPage, names: readonly string[]): boolean =>
  page.names.every(
    (n) =>
      isOneTime(nameIn(n)) ||
      (n !== nameIn(n) && names.includes(n)) ||
      page.held?.filter((h) => h.endsWith(` ${n}`)).every((h) => h === heldAs(n, EMPTY)) === true,
  );
