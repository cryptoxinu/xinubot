import type { Json } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { GuardedDialer } from '../web/egress/dialer.ts';
import { Http } from '../web/http.ts';
import type { AskService } from './types.ts';

const ANSWER_MS = 30_000;
const MOST_BYTES = 512 * 1024;

/** Requests of Connections, through the guarded way out that everything else takes. `ca` is for tests alone. */
export function serviceAsker(o: { dialer: () => GuardedDialer; clock: Clock; ca?: string }): AskService {
  const http = new Http({ dialer: o.dialer, clock: o.clock, ...(o.ca === undefined ? {} : { ca: o.ca }) });
  return async ({ url, method, headers = {}, form, json, signal, maxBytes = MOST_BYTES }) => {
    const at = URL.parse(url);
    if (at === null) throw new XinuError('invalid_argument', 'this is no address');
    const body =
      form !== undefined
        ? new URLSearchParams(form).toString()
        : json === undefined
          ? undefined
          : JSON.stringify(json);
    const got = await http.ask({
      ...{ url: at, method: method ?? (body === undefined ? 'GET' : 'POST') },
      headers: {
        accept: 'application/json',
        ...(form === undefined ? {} : { 'content-type': 'application/x-www-form-urlencoded' }),
        ...(json === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body }),
      ...{ signal: signal ?? new AbortController().signal, asker: { credentialId: 'connections' } },
      ...{ totalMs: ANSWER_MS, maxBytes: Math.min(maxBytes, MOST_BYTES) },
    });
    return { status: got.status, body: jsonOf(got.body) };
  };
}

function jsonOf(body: Buffer): Json {
  try {
    return JSON.parse(body.toString('utf8')) as Json;
  } catch {
    // A page of an error, most often. Nobody reads it, and it is not kept.
    return null;
  }
}
