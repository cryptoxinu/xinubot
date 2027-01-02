import type { Json } from '@xinu/proto';
import { ConnectionError } from '../../connections/oauth.ts';
import type { Credentials } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import { type Ask, type Got, type Http, retryAfter } from '../../web/http.ts';
import { isObject, jsonOf } from '../shared/api-reader.ts';

export type Transport = Pick<Http, 'ask'>;
export class Unavailable extends ConnectionError {
  readonly headers: Got['headers'];
  readonly until: number | undefined;
  constructor(headers: Got['headers'] = {}, until?: number) {
    super('server_unreachable');
    this.headers = headers;
    this.until = until;
  }
  resumeAt(now: number): number {
    if (this.until !== undefined) return this.until;
    const reset = Number(this.headers['x-ratelimit-requests-reset']);
    return Math.max(
      now + Math.max(1000, retryAfter(this.headers, now) ?? 300_000),
      Number.isSafeInteger(reset) ? reset : 0,
    );
  }
}
export function key(c: Credentials, name = 'token'): string {
  const s = c.entry(name)?.trim();
  if (!s || !/^[-a-zA-Z0-9_.~+/=]{1,2048}$/.test(s)) throw new ConnectionError('key_missing');
  return s;
}
export function unreadable(): never {
  throw new XinuError('provider_error', 'The service did not return the requested information.');
}
const origins = {
  linear: 'https://api.linear.app',
  sentry: 'https://sentry.io',
  trello: 'https://api.trello.com',
};
/** Credentials stay in a header and a redirect is never followed. One try, including on writes. */
export async function request(
  http: Transport,
  service: keyof typeof origins,
  c: Credentials,
  path: string,
  method: Ask['method'] = 'GET',
  body?: string | Uint8Array,
  options: { headers?: (headers: Got['headers']) => void; type?: string; missing?: boolean } = {},
): Promise<Json> {
  const token = key(c);
  const url = new URL(path, origins[service]);
  if (url.origin !== origins[service]) return unreadable();
  const authorization =
    service === 'linear'
      ? token
      : service === 'sentry'
        ? 'Bearer ' + token
        : `OAuth oauth_consumer_key="${key(c, 'key')}", oauth_token="${token}"`;
  const signal = c.signal ?? new AbortController().signal;
  signal.throwIfAborted();
  const got = await http
    .ask({
      url,
      method,
      signal,
      asker: { credentialId: service },
      totalMs: service === 'trello' ? 12000 : 4500,
      maxBytes: 2 * 1024 * 1024,
      headers: {
        authorization,
        accept: 'application/json',
        'content-type': options.type ?? 'application/json',
      },
      ...(body === undefined ? {} : { body }),
    })
    .catch((error: unknown) => {
      if (signal.aborted || service === 'trello' || error instanceof ConnectionError) throw error;
      throw new Unavailable();
    });
  if (got.status === 408 || got.status === 429 || got.status >= 500) throw new Unavailable(got.headers);
  if (got.status === 404 && options.missing) return null;
  const data = jsonOf(got.body);
  if (service === 'linear' && isObject(data) && Array.isArray(data['errors'])) {
    for (const error of data['errors']) {
      const ext = isObject(error) ? error['extensions'] : null;
      if (isObject(ext) && (ext['code'] === 'RATELIMITED' || ext['code'] === 'INTERNAL_SERVER_ERROR'))
        throw new Unavailable(got.headers);
      if (isObject(ext) && ext['code'] === 'UNAUTHENTICATED') throw new ConnectionError('key_rejected');
    }
  }
  if (got.status === 401 || got.status === 403) throw new ConnectionError('key_rejected');
  if (got.status < 200 || got.status >= 300) return unreadable();
  if (options.missing && data === null) return unreadable();
  options.headers?.(got.headers);
  return data;
}
