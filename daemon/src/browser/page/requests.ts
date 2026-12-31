import { createHash } from 'node:crypto';
import type { Request } from 'playwright-core';
import { type Named, fieldsIn, isCaseName, stepsIn } from '../case-names.ts';
import type { Sent } from '../types.ts';
import type { Going } from './guard.ts';

/** The form that a press is to send. */
export interface Sending {
  isReal: boolean;
  method: string;
  action: string;
  /** What stands in its fields, as one line each. No secret is among them. */
  values: string[];
  /** The same with those that are too short to say anything where they stand by chance. */
  all: string[];
}
/** One request and its answer. A redirect makes a further one. */
export interface Hop {
  request: Request;
  status: number | null;
}
/** One request of a press, however often it was led on. */
export interface PressRequest {
  request: Request;
  /** Each address that it was led to, the first one first. */
  hops: Hop[];
  /** `page`: a document. `form`: a page that sends its form by itself. `other`: something is only asked for. */
  kind: 'page' | 'form' | 'other';
  /** To the site of the page. Whatever counts its visitors goes elsewhere, and so do some forms. */
  isOwn: boolean;
  status: number | null;
  /** No other answer comes to it. */
  isOver: boolean;
}

/** Statuses that lead on to another address. */
export const LED_ON: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
/** The next request asks for a page and carries nothing: whoever answered so has dealt with what it got. */
const SEES_OTHER: ReadonlySet<number> = new Set([301, 302, 303]);
/** They say nothing for good: the site may have it, or may get it still. */
const OPEN: ReadonlySet<number> = new Set([408, 409, 425, 429]);
const isFine = (status: number | null | undefined): boolean =>
  status != null && status >= 200 && status < 300;
const isNo = (status: number | null): boolean => status !== null && status >= 400;
export const ONLY_ASKS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * What became of a request that took the form along. The answer to the form itself counts: a page of thanks that is not
 * there after it does not make a refusal of a form that was taken.
 */
function fateOf({ hops }: PressRequest): 'taken' | 'refused' | 'unsure' {
  // An address that has moved gets the same form once more, and its answer is the one.
  const at = hops.find((h) => h.status !== 307 && h.status !== 308);
  if (at === undefined || at.status === null) return 'unsure';
  const { status } = at;
  if (isFine(status)) return 'taken';
  if (SEES_OTHER.has(status)) return isFine(hops.at(-1)?.status) ? 'taken' : 'unsure';
  return status >= 400 && status < 500 && !OPEN.has(status) ? 'refused' : 'unsure';
}

export const addressIn = (address: string): string => {
  const url = URL.parse(address);
  return url === null ? address : `${url.origin}${url.pathname}`;
};
/**
 * One answer to a form from everything that the press has sent. Null: nobody can say what it is, also where the form went
 * to one address more than once with something else in it each time, for then nobody knows how often the site has it.
 */
export function answerTo(
  form: Sending,
  sent: readonly PressRequest[],
): { status: number; method: string } | null {
  const all = sent.filter((s) => s.isOwn);
  const mine = all.filter((s) => s.kind !== 'other' && isOfForm(s.request, form));
  const last = mine.at(-1);
  if (last === undefined || !mine.every((s) => s.isOver) || isRepeated(form, sent)) return null;
  const fates = new Set(mine.map(fateOf));
  const [fate] = fates;
  if (fates.size > 1 || fate === 'unsure') return null;
  // Taken, and then something that belongs to it failed: nobody can say what that was.
  const beside = all.filter((s) => s.kind === 'form' && !mine.includes(s));
  if (fate === 'taken' && beside.some((s) => s.status === null || isNo(s.status))) return null;
  const at = fate === 'taken' ? last.hops.at(-1) : last.hops.find((h) => isNo(h.status));
  return { status: at?.status ?? 0, method: last.request.method() };
}

/** The form has left more than once for one and the same address. */
export function isRepeated(form: Sending, sent: readonly PressRequest[]): boolean {
  const to = sent
    .filter((s) => s.isOwn && s.kind !== 'other' && isOfForm(s.request, form))
    .map((s) => addressIn(s.request.url()));
  return new Set(to).size < to.length;
}

type Asked = Pick<Going, 'url' | 'method' | 'body'>;
/** The names and values of a form that is sent in parts. Whoever sends it makes up the line between them each time. */
function partsOf(body: string): [string, string][] | null {
  const line = /^--([^\r\n]+)\r\n/.exec(body)?.[1];
  if (line === undefined) return null;
  return body.split(`--${line}`).flatMap((part): [string, string][] => {
    const end = part.indexOf('\r\n\r\n');
    const name = end < 0 ? undefined : /name="([^"]*)"/.exec(part.slice(0, end))?.[1];
    return name === undefined ? [] : [[name, part.slice(end + 4).replace(/\r\n$/, '')]];
  });
}
/**
 * A digest of what a request says, so that the same is known again in another of the two ways in which a page sends a form.
 * What was typed is not kept by it.
 */
export function contentOf({ url, method, body = '' }: Asked): string {
  const isPairs = /^[^\s{}[\]"<>=&]+=[^\s{}[\]"<>]*$/.test(body);
  const pairs = partsOf(body) ?? (isPairs ? [...new URLSearchParams(body)] : null);
  return digest('sha256', JSON.stringify([method, url.replace(/#.*$/s, ''), pairs ?? body]), 'hex');
}
/** Whether it is this one. What it says is compared only where that is known. */
export const isRequest = (q: Request, { url, method, body }: Asked): boolean =>
  q.url() === url && q.method() === method && (body === undefined || q.postData() === body);
/** One that was held back. `isNew`: the one that has left was another one. */
export type Held = Asked & { isNew?: boolean };
/** Without those that were held back, of which the site has nothing: the last ones to that address. */
export function withoutHeld(sent: readonly PressRequest[], held: readonly Held[]): PressRequest[] {
  const left = [...sent];
  for (const h of held) {
    const isIt = (s: PressRequest): boolean => isRequest(s.request, h);
    const at = left.findLastIndex(isIt);
    // The first one has left.
    if (at > left.findIndex(isIt) || (h.isNew === true && at !== -1)) left.splice(at, 1);
  }
  return left;
}

/** What is known of the answers to a press. A page that comes is the answer to all that went before it. */
export function answersOf(sent: readonly PressRequest[], form: Sending | null): Sent {
  const page = sent.findLast((s) => s.kind === 'page');
  const forms = sent.filter((s) => s.kind === 'form');
  const own = forms.filter((s) => s.isOwn);
  const status = [...(page === undefined ? [] : [page]), ...own].find((s) => isNo(s.status))?.status;
  if (status != null) return { is: 'refused', status };
  const asked = page === undefined ? own : [page];
  if (asked.some((s) => !s.isOver)) return { is: 'waiting' };
  // A download that nobody asked for breaks off too, and so does a page that another one overtakes.
  const isLost = asked.some((s) => s.status === null || LED_ON.has(s.status));
  if (isLost) {
    // The site had taken the form before the page that came after it broke off.
    if (form !== null && answerTo(form, sent) !== null) return { is: 'taken' };
    return { is: page?.request.method() === 'GET' ? 'unseen' : 'lost' };
  }
  if (asked.length > 0) return { is: 'taken' };
  if (forms.length === 0) return { is: sent.length === 0 ? 'nothing' : 'asked' };
  const no = forms.find((s) => isNo(s.status))?.status;
  return { is: 'unseen', ...(no == null ? {} : { status: no }) };
}

export const flat = (s: string): string => s.normalize('NFC').replace(/\s+/gu, ' ').trim();
const decoded = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
/** Each piece that is said in a body, whichever of the usual ways it is written in. */
function saidIn(url: string, body: string | undefined): string[] {
  const said = [decoded(url)];
  const query = URL.parse(url)?.searchParams;
  if (query !== undefined) said.push(...query.values());
  if (body !== undefined) {
    said.push(body, ...new URLSearchParams(body).values());
    try {
      JSON.parse(body, (_, v: unknown) => {
        if (typeof v === 'string' || typeof v === 'number') said.push(String(v));
        return v;
      });
    } catch {
      // It is written in another way.
    }
  }
  return said;
}
const wordsIn = (url: string, body: string | undefined): string => flat(saidIn(url, body).join('\n'));

/** Whether this request took the form along: as Chrome sends it, or as a script does that sends what stands in it. */
export function isOfForm(q: Request, form: Sending): boolean {
  const [url, to] = [URL.parse(q.url()), URL.parse(form.action)];
  if (form.isReal && q.isNavigationRequest() && url !== null && to !== null) {
    const isThere = url.origin === to.origin && url.pathname === to.pathname;
    if (isThere && form.method === 'post' && q.method() === 'POST') return true;
    if (isThere && form.method === 'get' && q.method() === 'GET' && url.search !== '') return true;
  }
  // Whatever is only asked for is a question about the form, and not the form.
  if (ONLY_ASKS.has(q.method()) || form.values.length === 0) return false;
  const said = wordsIn(q.url(), q.postData() ?? undefined);
  const there = form.values.filter((v) => said.includes(v)).length;
  return form.values.length <= 2 ? there === form.values.length : there * 2 > form.values.length;
}

const digest = (kind: string, text: string, as: 'hex' | 'base64'): string =>
  createHash(kind).update(text).digest(as);
/** What stays the same of a text in base64, wherever in a longer one it stands. */
const inBase64 = (text: string): string[] =>
  [0, 1, 2].flatMap((before) => {
    const all = Buffer.from(`${'\0'.repeat(before)}${text}`)
      .toString('base64')
      .replace(/=+$/, '');
    const own = all.slice(before === 0 ? 0 : before + 1, -1);
    return own.length < 6 ? [] : [own];
  });
/** Of a value the usual ways in which a script writes it so that nobody reads it by the way. */
function codesOf(value: string): string[] {
  const small = value.toLowerCase();
  const digits = value.replace(/\D/g, '');
  const spelled = [value, small, ...(/^[+\d\s().-]{7,}$/.test(value) ? [digits, `+${digits}`] : [])];
  return [...new Set(spelled)].flatMap((v) => [
    ...inBase64(v),
    Buffer.from(v).toString('hex'),
    ...['sha256', 'sha1', 'md5'].flatMap((k) => [
      digest(k, v, 'hex'),
      digest(k, v, 'base64').replace(/=+$/, ''),
    ]),
  ]);
}
/** Looks for values in what leaves a page. */
export class Finder {
  readonly #values: readonly string[];
  readonly #codes: readonly string[];
  constructor(values: readonly string[]) {
    // What is shorter stands in every other address by chance.
    this.#values = values.filter((v) => v.length >= 4);
    this.#codes = this.#values.flatMap(codesOf);
  }
  isIn(url: string, body: string | undefined): boolean {
    const said = wordsIn(url, body);
    if (this.#values.some((v) => said.includes(v))) return true;
    const plain = said.replaceAll('-', '+').replaceAll('_', '/');
    const small = said.toLowerCase();
    return this.#codes.some((c) => (/^[0-9a-f]+$/.test(c) ? small.includes(c) : plain.includes(c)));
  }
}
/** What an address says, piece by piece: the parts of its path, and the values behind its question mark. */
const piecesOf = (url: string): string[] => {
  const at = URL.parse(url);
  if (at === null) return [];
  return [...at.pathname.split('/').map(decoded), ...at.searchParams.values()]
    .map(flat)
    .filter((v) => v !== '');
};
/** Whether one of these values stands in it as a whole: one that is too short to be looked for would be found by chance. */
export function saysWhole(url: string, body: string | undefined, values: ReadonlySet<string>): boolean {
  const parts = (partsOf(body ?? '') ?? []).map(([, value]) => value);
  return [...piecesOf(url), ...saidIn(url, body), ...parts].some((x) => values.has(flat(x)));
}
/**
 * Whether an address has one of these values in it, or the beginning of one: a page that goes on by itself does so with
 * each key that is typed. What stands in the address of the page already says nothing.
 */
export function tells(url: string, values: ReadonlySet<string>, from: string): boolean {
  const known = new Set(piecesOf(from));
  return piecesOf(url).some((x) => !known.has(x) && [...values].some((v) => v.startsWith(x)));
}

/** The same thing by its name alone: `{ conversation: { id } }` names a conversation. */
const BARE = /^(?:id|key|no|nr|number|uuid|ref|token)$/i;
/** The names and values that a body has, as a form or as a script writes them. */
function namedInBody(body: string): Named[] {
  const parts = partsOf(body);
  if (parts !== null) return parts;
  if (/^[^\s{}[\]"<>=&]+=[^\s{}[\]"<>]*$/.test(body)) return [...new URLSearchParams(body)];
  const found: Named[] = [];
  const open: [string, unknown][] = [];
  try {
    const said: unknown = JSON.parse(body);
    open.push(['', said]);
  } catch {
    // Plain words have no names in them.
    return [];
  }
  for (const [name, x] of open) {
    if (typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean')
      found.push([name, String(x)]);
    else if (Array.isArray(x)) for (const y of x as unknown[]) open.push([name, y]);
    else if (typeof x === 'object' && x !== null)
      for (const [k, y] of Object.entries(x)) open.push([BARE.test(k) ? `${name}-${k}` : k, y]);
  }
  return found;
}
/** The version of an interface, as in `/api/v2/desk`. */
const VERSION = /^v\d+(?:\.\d+)*$/i;
/**
 * Every case that a request names, by the one rule for what fits and for what does not. Whatever stands under the name of a
 * case counts, however short it is. Of a path each step with a number in it does as well, whatever stands before it, for
 * `/desk/20417` names a case too; a word there is none, as in `/chat/send`.
 */
function casesOf({ url, body = '' }: Pick<Asked, 'url' | 'body'>): string[] {
  const fields = [...fieldsIn(url), ...namedInBody(body)].filter(
    ([name, value]) => isCaseName(name) && value.trim() !== '',
  );
  const steps = stepsIn(url).filter(
    ([name, value]) => /\d/.test(value) && (isCaseName(name) || !VERSION.test(value)),
  );
  return [...fields, ...steps].map(([, value]) => value);
}
/** Whether a request names a case that is none of these. */
export const namesOther = (r: Pick<Asked, 'url' | 'body'>, cases: readonly string[]): boolean =>
  casesOf(r).some((x) => !cases.includes(x));
/**
 * Whether a message goes to one of these cases, and to no other: its address or its body says so. What the page shows proves
 * nothing of where it sends.
 */
export const goesToCase = (r: Pick<Asked, 'url' | 'body'>, cases: readonly string[]): boolean =>
  casesOf(r).length > 0 && !namesOther(r, cases);
