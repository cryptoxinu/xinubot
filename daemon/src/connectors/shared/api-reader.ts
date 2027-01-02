import type { Json, JsonObject } from '@xinu/proto';
import { ConnectionError } from '../../connections/oauth.ts';
import type { ConnectionReason, Credentials } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import { type Got, type Http, retryAfter } from '../../web/http.ts';
import { RecentLook } from './recent-look.ts';

const ANSWER_MS = 30_000;
/** Of one answer: a file of 20 MB in the letters that Gmail writes it with, and what stands around it. */
const MOST_BYTES = 30 * 1024 * 1024;
/** How long to wait before each of the three further tries (rule 20). */
const AGAIN_MS = [1000, 3000, 8000];
/** A provider that wants to be left alone for longer than this gets no further try. */
const LONGEST_WAIT_MS = 20_000;

/** What a provider said no with, in the words that code compares, and none of its sentences. */
export interface Refusal {
  status: number;
  /** Its own names for the reason, in small letters. */
  codes: readonly string[];
}
export type Meaning = { again: true } | { reason: ConnectionReason } | { code: 'not_found' } | null;
export interface Provider {
  /** The only origin that may ever see a token of this provider. */
  origin: string;
  headers: Readonly<Record<string, string>>;
  codesIn(body: Json): string[];
  /** What a refusal of this provider means. Null: the general rules hold. */
  meaning(r: Refusal): Meaning;
}

/** What a service holds, for the words of a refusal: "the mail service", "there is no such mail". */
export interface Holds {
  service: string;
  thing: string;
  /** Under which name its requests stand in the log of what went out. */
  asker: string;
}

/** A provider refused a question as such. `status` and the names of the reason are all that is kept of its answer. */
export class ProviderRefused extends XinuError {
  readonly status: number;
  readonly codes: readonly string[];
  constructor({ status, codes }: Refusal, service: string) {
    super('provider_error', `${service} refused this with ${status}`, { status });
    [this.status, this.codes] = [status, codes];
  }
}

export interface ApiParts {
  http: Pick<Http, 'ask'>;
  clock: Clock;
  provider: Provider;
}
/**
 * Reads from the service of an account, and does nothing else: it has no way to say another method than GET, so that no
 * code above it can change anything there. Every request goes through the guarded way out, on a connection of its own.
 * What may change something is an `ApiWriter`, and only a connector that says so has one.
 */
export class ApiReader {
  protected readonly http: Pick<Http, 'ask'>;
  protected readonly clock: Clock;
  protected readonly provider: Provider;
  protected readonly holds: Holds;

  constructor(o: ApiParts, holds: Holds) {
    [this.http, this.clock, this.provider, this.holds] = [o.http, o.clock, o.provider, holds];
  }

  /** `path`: below the origin, or a whole address that this provider gave for the next page. */
  async json(c: Credentials, path: string, query: Query = {}): Promise<JsonObject> {
    const { body } = await this.#get(c, path, query, MOST_BYTES);
    const v = jsonOf(body);
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw this.unreadable();
    return v;
  }
  async bytes(c: Credentials, path: string, maxBytes: number): Promise<Buffer> {
    return (await this.#get(c, path, {}, maxBytes)).body;
  }

  protected unreadable(): XinuError {
    return new XinuError('provider_error', `${this.holds.service} gave an answer that nobody can read`);
  }

  async #get(c: Credentials, path: string, query: Query, maxBytes: number): Promise<Got> {
    const url = this.address(path, query);
    const signal = c.signal ?? new AbortController().signal;
    for (let n = 0; ; n += 1) {
      const wait = c instanceof RecentLook ? undefined : AGAIN_MS[n];
      let got: Got;
      try {
        got = await this.#once(c, url, signal, maxBytes);
      } catch (e) {
        // The line broke off, or nothing came in time. A read may be asked again.
        const mayPass = e instanceof XinuError && (e.code === 'timeout' || e.code === 'tool_failed');
        if (!mayPass || signal.aborted) throw e;
        if (wait === undefined) throw new ConnectionError('server_unreachable');
        await this.pause(wait, signal);
        continue;
      }
      if (got.status >= 200 && got.status < 300) return got;
      const refusal = this.refusalIn(got);
      if (this.isFinal(refusal)) throw this.refused(refusal);
      const asked = retryAfter(got.headers, this.clock.now()) ?? 0;
      if (wait === undefined || asked > LONGEST_WAIT_MS) throw this.refused(refusal);
      await this.pause(Math.max(wait, asked), signal);
    }
  }
  protected refusalIn(got: Got): Refusal {
    return { status: got.status, codes: this.provider.codesIn(jsonOf(got.body)) };
  }
  /** Whether asking the same once more is of no use. */
  protected isFinal(refusal: Refusal): boolean {
    const met = this.provider.meaning(refusal) ?? usual(refusal.status);
    return met === null || !('again' in met);
  }
  protected refused(refusal: Refusal): Error {
    const met = this.provider.meaning(refusal) ?? usual(refusal.status);
    if (met !== null && 'reason' in met) return new ConnectionError(met.reason);
    if (met !== null && 'code' in met)
      return new XinuError(met.code, `there is no such ${this.holds.thing} in this account`);
    return new ProviderRefused(refusal, this.holds.service);
  }
  async #once(c: Credentials, url: URL, signal: AbortSignal, maxBytes: number): Promise<Got> {
    const token = await c.token();
    return this.http.ask({
      ...{ url, signal, asker: { credentialId: this.holds.asker }, totalMs: ANSWER_MS, maxBytes },
      headers: { accept: 'application/json', ...this.provider.headers, authorization: `Bearer ${token}` },
    });
  }

  protected address(path: string, query: Query): URL {
    const url = URL.parse(path, this.provider.origin);
    // The next page is an address that came in an answer. No token goes to any other place, whatever stands there.
    if (url === null || url.origin !== this.provider.origin || url.username !== '' || url.password !== '')
      throw new XinuError('provider_error', `${this.holds.service} led to another place`);
    for (const [k, v] of Object.entries(query))
      for (const one of Array.isArray(v) ? v : v === undefined ? [] : [v])
        url.searchParams.append(k, String(one));
    return url;
  }

  protected pause(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const end = (): void => {
        timer.cancel();
        reject(new XinuError('tool_failed', 'it was stopped'));
      };
      const timer = this.clock.setTimer(ms, () => {
        signal.removeEventListener('abort', end);
        resolve();
      });
      if (signal.aborted) end();
      else signal.addEventListener('abort', end, { once: true });
    });
  }
}
export type Query = Readonly<Record<string, string | number | readonly string[] | undefined>>;

function usual(status: number): Meaning {
  if (status === 401) return { reason: 'expired' };
  if (status === 403) return { reason: 'more_access_needed' };
  if (status === 404) return { code: 'not_found' };
  return status === 429 || status >= 500 ? { again: true } : null;
}
export function jsonOf(body: Buffer): Json {
  try {
    return JSON.parse(body.toString('utf8')) as Json;
  } catch {
    return null;
  }
}

// -- Reading what came

export const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
export const textIn = (o: JsonObject | undefined, k: string): string => {
  const v = o?.[k];
  return typeof v === 'string' ? v : '';
};
export const objectIn = (o: JsonObject | undefined, k: string): JsonObject | undefined => {
  const v = o?.[k];
  return isObject(v) ? v : undefined;
};
export const listIn = (o: JsonObject | undefined, k: string): JsonObject[] => {
  const v = o?.[k];
  return Array.isArray(v) ? v.filter(isObject) : [];
};

/**
 * One page of a list, as far as it is one. `isWhole`: false where the list is none, or one of its records: then nobody may
 * take what is here for all there is. `mayLack`: this service leaves an empty list out. `next`: where the service says how the
 * next page is asked for. Something there that is no text is a next page that nobody can ask for, and no last one.
 */
export function pageIn(
  o: JsonObject,
  k: string,
  { mayLack = false, next }: { mayLack?: boolean; next?: string } = {},
): { items: JsonObject[]; isWhole: boolean; next: string } {
  const [v, more] = [o[k], next === undefined ? undefined : o[next]];
  const items = listIn(o, k);
  const isWhole = Array.isArray(v) ? items.length === v.length : v === undefined && mayLack;
  return {
    ...{ items, next: typeof more === 'string' ? more : '' },
    isWhole: isWhole && (more === undefined || more === null || typeof more === 'string'),
  };
}
/** The list of one record. Null: it has one that nobody can read. A service may leave an empty one out, or say `null`. */
export function recordsIn(o: JsonObject, k: string): JsonObject[] | null {
  const v = o[k];
  if (v === undefined || v === null) return [];
  const { items, isWhole } = pageIn(o, k);
  return isWhole ? items : null;
}

/** An id as it goes into a path. One that a model made up cannot lead to another place of the service. */
export function idIn(id: string, thing = 'mail'): string {
  if (!/^[\w=.+-]{1,512}$/.test(id) || /^\.+$/.test(id))
    throw new XinuError('not_found', `there is no such ${thing} in this account`);
  return encodeURIComponent(id);
}
/** At most so many at once, in the order of the list. */
export async function eachOf<T, R>(
  list: readonly T[],
  atOnce: number,
  fn: (x: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = [];
  for (let at = 0; at < list.length; at += atOnce)
    out.push(...(await Promise.all(list.slice(at, at + atOnce).map(fn))));
  return out;
}
