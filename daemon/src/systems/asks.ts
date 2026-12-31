import { isUtf8 } from 'node:buffer';
import type { Json } from '@xinu/proto';
import type { Redactor } from '../ports.ts';
import type { Got, Http } from '../web/http.ts';
import { KeyWanted, StepFailed } from './failed.ts';
import { ANSWERS, type Asking, keyOf } from './kit.ts';
import type { Use } from './manifest.ts';
import type { Beside } from './runner.ts';

/** Of one run together, however many rounds it takes (rule 18). */
const MOST_ASKED = 2000;
const MOST_BYTES = 200 * 1024 * 1024;
const ANSWER_BYTES = 20 * 1024 * 1024;
/** A step that asks for more after each answer comes to an end. */
export const MOST_ROUNDS = 20;
/** A question, and never something that a file could go out by. */
const BODY_BYTES = 16 * 1024;
const PATH_CHARS = 4000;
const TYPES: ReadonlySet<string> = new Set([
  ...['application/json', 'application/x-www-form-urlencoded', 'text/plain'],
]);
const AT_ONCE = 4;
const ANSWER_MS = 30_000;
const MOST_SENT_ON = 5;
export const KEY_HIDDEN = '[key hidden]';

export interface AskParts {
  /** Null: nothing is asked now, as when the web is switched off. */
  http: () => Pick<Http, 'ask'> | null;
  redactor: () => Pick<Redactor, 'redact' | 'redactJson'>;
  /** The key of this line. It throws `no_key` while the owner has given none. */
  key: (use: Use) => Promise<string>;
}
/** What a site said. */
export interface Answered {
  status: number;
  type: string;
  bytes: Buffer;
}
/** Whatever answers the questions of a step: the sites, or in a trial what its bot wrote down of them. */
export interface Answers {
  /** What a start of the step finds in `in/`. */
  beside(): Beside;
  answer(asks: readonly Asking[], signal: AbortSignal): Promise<void>;
}
function laid(got: ReadonlyMap<string, Answered>): Beside {
  const all = [...got].sort(([a], [b]) => (a < b ? -1 : 1));
  const fileOf = (i: number): string => `in/answers/${i + 1}`;
  const known = Object.fromEntries(
    all.map(([key, { status, type }], i) => [key, { status, type, file: fileOf(i) }]),
  );
  return {
    [ANSWERS]: JSON.stringify(known),
    ...Object.fromEntries(all.map(([, { bytes }], i) => [fileOf(i), bytes])),
  };
}
const refused = (why: string): StepFailed => new StepFailed(why, 'refused_ask');

/** What a step wrote into `out/asks.json`. */
export function readAsks(text: string): Asking[] {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw refused('out/asks.json is no JSON: ask with kit/ask.mjs');
  }
  const isText = (x: unknown): boolean => x === undefined || typeof x === 'string';
  const isAsking = (x: unknown): x is Asking => {
    if (typeof x !== 'object' || x === null) return false;
    const { use, path, body, type } = x as Record<string, unknown>;
    return typeof use === 'string' && typeof path === 'string' && isText(body) && isText(type);
  };
  if (!Array.isArray(v) || v.length === 0 || !v.every(isAsking))
    throw refused('a question is {use, path, query?, body?, type?}: ask with kit/ask.mjs');
  return v;
}

const DOTS = /(?:^|[\\/])\.\.?(?:[\\/]|$)/;
/** Whether a site could read this path as one that lies elsewhere. */
function isPlainPath(url: URL, path: string): boolean {
  if (`${url.pathname}${url.search}` !== path) return false;
  try {
    return !DOTS.test(decodeURIComponent(url.pathname));
  } catch {
    return false;
  }
}
const isBelow = (path: string, prefix: string): boolean =>
  path === prefix || path.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`);

/** The address that this question goes to. It throws for everything that its line on the sheet does not hold (rule 18). */
export function coveredBy(uses: readonly Use[], a: Asking): { use: Use; url: URL } {
  const use = uses.find((u) => u.name === a.use);
  if (use === undefined) throw refused(`"uses" has no line ${a.use}`);
  const { origin, operation: op, credential } = use;
  const url = a.path.startsWith('/') && a.path.length <= PATH_CHARS ? URL.parse(a.path, origin) : null;
  if (url?.origin !== origin || url.hash !== '' || !isPlainPath(url, a.path))
    throw refused(`${a.use}: ${a.path.slice(0, 200)} is no plain path of ${origin}`);
  const place = credential?.place;
  if (place !== undefined && 'query' in place && url.searchParams.has(place.query))
    throw refused(`${a.use}: Xinu Bot adds ${place.query} itself`);
  if (op.method === 'GET') {
    if (a.body !== undefined || a.type !== undefined)
      throw refused(`${a.use} is a line of GET, which sends no body and no type of one`);
    if (!isBelow(url.pathname, op.pathPrefix))
      throw refused(`${a.use} covers ${op.pathPrefix} and not ${url.pathname}`);
    return { use, url };
  }
  if (a.path !== op.path) throw refused(`${a.use} covers ${op.path} alone, without a query`);
  if (a.body === undefined || !TYPES.has(a.type ?? ''))
    throw refused(`${a.use} is a line of POST: it sends a body of the type ${[...TYPES].join(', ')}`);
  if (Buffer.byteLength(a.body) > BODY_BYTES) throw refused(`${a.use}: a question has at most 16 KB`);
  return { use, url };
}

/** The ways in which a site can say a key back. */
const echoesOf = (key: string): string[] =>
  [
    ...new Set([
      ...[key, encodeURIComponent(key), JSON.stringify(key).slice(1, -1)],
      Buffer.from(key).toString('base64'),
      Buffer.from(key).toString('base64url'),
    ]),
  ].sort((a, b) => b.length - a.length);
/** `text/csv` and nothing that stands behind it: a header is no place for words of a site, or for a key that it says back. */
function mediaType(header = '', key: string | null): string {
  const [type = ''] =
    /^[a-z]{1,20}\/[a-z0-9][a-z0-9.+-]{0,99}(?=\s*(?:;|$))/.exec(header.trim().toLowerCase()) ?? [];
  const echoes = key === null || key === '' ? [] : echoesOf(key);
  return echoes.some((x) => type.includes(x.toLowerCase())) ? '' : type;
}
const parsed = (text: string): { v: Json } | null => {
  try {
    return { v: JSON.parse(text) as Json };
  } catch {
    return null;
  }
};
/** An answer as it may be kept: without the key, and without what the redactor takes out of every page. */
export function cleanAnswer(
  redactor: Pick<Redactor, 'redact' | 'redactJson'>,
  bytes: Buffer,
  key: string | null,
): Buffer {
  const echoes = key === null || key === '' ? [] : echoesOf(key);
  if (!isUtf8(bytes)) {
    if (echoes.some((x) => bytes.includes(x)))
      throw new StepFailed('a site said the key back in a file, so nothing of it is kept', 'site_answer');
    return bytes;
  }
  const text = echoes.reduce((s, x) => s.replaceAll(x, KEY_HIDDEN), bytes.toString('utf8'));
  const clean = redactor.redact(text, 'store', { thread: null }).text;
  if (clean === text) return Buffer.from(text);
  // A long number of a table can look like one of a card, and without its figures it would be no JSON any more.
  const was = parsed(text);
  const isBroken = was !== null && parsed(clean) === null;
  return Buffer.from(
    isBroken ? JSON.stringify(redactor.redactJson(was.v, 'store', { thread: null }).value) : clean,
  );
}

/**
 * Asks in the place of a step, whose code has no network (rules 18 to 21 and 46). It keeps the answers of one run, so that
 * each question goes out once, and gives them to every start of that step.
 */
export class Asker implements Answers {
  readonly #p: AskParts;
  readonly #uses: readonly Use[];
  /** Throws when the system is not in force any more, or may not do this any more. */
  readonly #may: () => void;
  readonly #got = new Map<string, Answered>();
  readonly #keys = new Map<string, Promise<string>>();
  #asked = 0;
  #bytes = 0;

  constructor(p: AskParts, o: { uses: readonly Use[]; may: () => void }) {
    this.#p = p;
    this.#uses = o.uses;
    this.#may = o.may;
  }

  beside(): Beside {
    return laid(this.#got);
  }

  async answer(asks: readonly Asking[], signal: AbortSignal): Promise<void> {
    // All of them are looked at before the first goes out.
    const fresh = asks
      .filter((a) => !this.#got.has(keyOf(a)))
      .map((a) => ({ a, ...coveredBy(this.#uses, a) }));
    this.#requireClean(fresh.map((x) => x.a));
    const waiting = [...fresh];
    const work = async (): Promise<void> => {
      for (let one = waiting.shift(); one !== undefined; one = waiting.shift())
        this.#got.set(keyOf(one.a), await this.#ask(one, signal));
    };
    const done = await Promise.allSettled(Array.from({ length: AT_ONCE }, work));
    const broken = done.find((x) => x.status === 'rejected');
    if (broken !== undefined) throw broken.reason;
  }

  /** Something of the owner's that is a secret goes to no site, whatever the sheet says. */
  #requireClean(asks: readonly Asking[]): void {
    for (const { use, path, body = '' } of asks) {
      const { hits } = this.#p.redactor().redact(`${path}\n${body}`, 'provider', { thread: null });
      if (hits.length > 0)
        throw refused(
          `${use}: this question holds something like a ${hits[0]?.kind ?? 'secret'}, so it stays`,
        );
    }
  }

  #keyOf(use: Use): Promise<string> {
    const known = this.#keys.get(use.name) ?? this.#p.key(use);
    this.#keys.set(use.name, known);
    return known;
  }

  async #ask({ a, use, url }: { a: Asking; use: Use; url: URL }, signal: AbortSignal): Promise<Answered> {
    const key = use.credential === undefined ? null : await this.#keyOf(use);
    let at = url;
    for (let sentOn = 0; ; sentOn += 1) {
      const got = await this.#once(use, a, at, key, signal);
      if (key !== null && got.status === 401)
        throw new KeyWanted(use.name, `${new URL(use.origin).hostname} does not take the key`, 'bad_key');
      const next = got.status >= 300 && got.status < 400 ? got.headers.location : undefined;
      if (next === undefined || a.body !== undefined)
        return {
          status: got.status,
          type: mediaType(got.headers['content-type'], key),
          bytes: cleanAnswer(this.#p.redactor(), got.body, key),
        };
      const to = URL.parse(next, at);
      if (to?.origin !== use.origin)
        throw refused(`${use.name} sends on to another site, which is not on the sheet. Nothing went there`);
      if (sentOn === MOST_SENT_ON) throw new StepFailed(`${use.name} sends on without an end`, 'site_answer');
      at = to;
    }
  }

  async #once(use: Use, a: Asking, at: URL, key: string | null, signal: AbortSignal): Promise<Got> {
    const http = this.#p.http();
    if (http === null) throw new StepFailed('no site is asked now', 'site_answer');
    // Between two questions the owner may have stopped it (rule 21).
    this.#may();
    if ((this.#asked += 1) > MOST_ASKED)
      throw new StepFailed(`it asked more than ${MOST_ASKED} times`, 'refused_ask');
    const url = new URL(at);
    const place = use.credential?.place;
    const headers: Record<string, string> = a.type === undefined ? {} : { 'content-type': a.type };
    if (place !== undefined && key !== null) {
      if ('header' in place) headers[place.header.toLowerCase()] = `${place.prefix ?? ''}${key}`;
      else url.searchParams.set(place.query, key);
    }
    let got: Got;
    try {
      got = await http.ask({
        ...{ url, method: use.operation.method, headers, signal, totalMs: ANSWER_MS, maxBytes: ANSWER_BYTES },
        ...(a.body === undefined ? {} : { body: a.body }),
        asker: { credentialId: key === null ? 'system' : `system:${use.name}` },
      });
    } catch (e) {
      if (signal.aborted) throw e;
      // The words of the error can hold the address, and with it the key.
      throw new StepFailed(`${new URL(use.origin).hostname} did not answer`, 'site_answer');
    }
    if ((this.#bytes += got.body.length) > MOST_BYTES)
      throw new StepFailed('it fetched more than 200 MB', 'site_answer');
    return got;
  }
}

/** A trial asks no site (rule 2). It is given what its bot recorded, and each question is held against its line all the same. */
export class Recorded implements Answers {
  readonly #uses: readonly Use[];
  readonly #from: string;
  readonly #known: ReadonlyMap<string, Answered>;
  readonly #got = new Map<string, Answered>();

  /** `from`: the file in which the bot wrote them down. */
  constructor(o: { uses: readonly Use[]; from: string; known: ReadonlyMap<string, Answered> }) {
    [this.#uses, this.#from, this.#known] = [o.uses, o.from, o.known];
  }
  beside(): Beside {
    return laid(this.#got);
  }
  answer(asks: readonly Asking[]): Promise<void> {
    return Promise.try(() => {
      for (const a of asks) {
        coveredBy(this.#uses, a);
        const key = keyOf(a);
        const said = this.#known.get(key);
        if (said === undefined)
          throw new StepFailed(
            `a trial asks no site, and ${this.#from} has no answer to ${key}. Write down there what the site says to it`,
            'no_answer',
          );
        this.#got.set(key, said);
      }
    });
  }
}
