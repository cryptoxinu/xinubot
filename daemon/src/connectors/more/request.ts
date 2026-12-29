import type { Json } from '@xinu/proto';
import { ConnectionError } from '../../connections/oauth.ts';
import type { Credentials } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { Ask, Http } from '../../web/http.ts';
import { jsonOf } from '../shared/api-reader.ts';

export type Transport = Pick<Http, 'ask'>;
export function key(c: Credentials, name = 'token'): string {
  const s = c.entry(name)?.trim();
  if (!s || !/^[-a-zA-Z0-9_.~+\/=]{1,2048}$/.test(s)) throw new ConnectionError('key_missing');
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
  body?: string,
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
  const got = await http.ask({
    url,
    method,
    signal,
    asker: { credentialId: service },
    totalMs: 12000,
    maxBytes: 2 * 1024 * 1024,
    headers: { authorization, accept: 'application/json', 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body }),
  });
  if (got.status === 401 || got.status === 403) throw new ConnectionError('key_rejected');
  if (got.status < 200 || got.status >= 300) return unreadable();
  return jsonOf(got.body);
}
