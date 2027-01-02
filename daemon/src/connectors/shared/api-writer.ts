import type { JsonObject } from '@xinu/proto';
import { ConnectionError } from '../../connections/oauth.ts';
import type { Credentials } from '../../connections/types.ts';
import { EffectNotApplied } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import type { Got } from '../../web/http.ts';
import { ApiReader, type Query, isObject, jsonOf } from './api-reader.ts';

const ANSWER_MS = 30_000;
const MOST_BYTES = 4 * 1024 * 1024;

export type WriteMethod = 'POST' | 'PATCH' | 'PUT' | 'DELETE';
export interface Written {
  status: number;
  /** Null when the service said nothing, as it does of what is gone. */
  body: JsonObject | null;
}

/** The thing at the service is not the one that was looked at any more. Nothing was written. */
export class ChangedMeanwhile extends XinuError {
  constructor(thing: string) {
    super('conflict', `this ${thing} was changed since it was read. Read it again`);
  }
}

/** Nothing is written over a thing that is another one by now, or of which the service does not say whether it is. */
export function sameVersion(thing: string, now: string, looked: string): void {
  if (now === '')
    throw new XinuError(
      'conflict',
      `the service does not say whether this ${thing} was changed meanwhile, so nothing is written over it`,
    );
  if (now !== looked) throw new ChangedMeanwhile(thing);
}

/** The service took the change, and what it made of it was not to be read after that. */
export class NotShown extends XinuError {
  constructor(thing: string) {
    super('provider_error', `the ${thing} was written, and could not be read after that`);
  }
}
/** A look after a change that the service took. Whatever it says, nothing about it means that nothing was changed. */
export async function lookAfter<T>(thing: string, look: () => Promise<T>): Promise<T> {
  try {
    return await look();
  } catch (e) {
    throw changedNothing(e) ? new NotShown(thing) : e;
  }
}

/**
 * The same service with a way to change something there. A change is asked for exactly once: what comes of one without an
 * answer is for a look at the service to say, never for another try. Whatever is thrown as `EffectNotApplied`,
 * `ChangedMeanwhile` or a reason of Connections has changed nothing.
 */
export class ApiWriter extends ApiReader {
  async send(
    c: Credentials,
    method: WriteMethod,
    path: string,
    o: { query?: Query; body?: JsonObject; version?: string } = {},
  ): Promise<Written> {
    const url = this.address(path, o.query ?? {});
    // A token that cannot be had, or a line that never stood: nothing was asked.
    const token = await c.token();
    const sent = { any: false };
    let got: Got;
    try {
      got = await this.http.ask({
        ...{ url, method, asker: { credentialId: this.holds.asker }, totalMs: ANSWER_MS },
        ...{ maxBytes: MOST_BYTES, signal: c.signal ?? new AbortController().signal },
        onLine: () => (sent.any = true),
        headers: {
          ...{ accept: 'application/json', ...this.provider.headers, authorization: `Bearer ${token}` },
          ...(o.body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(o.version === undefined ? {} : { 'if-match': o.version }),
        },
        ...(o.body === undefined ? {} : { body: JSON.stringify(o.body) }),
      });
    } catch (e) {
      if (!sent.any) throw new EffectNotApplied();
      throw e;
    }
    const { status } = got;
    if (status >= 200 && status < 300) {
      const body = jsonOf(got.body);
      return { status, body: isObject(body) ? body : null };
    }
    if (status === 412) throw new ChangedMeanwhile(this.holds.thing);
    // Its own trouble may have come after the change.
    if (status >= 500 || status === 408)
      throw new XinuError('provider_error', `${this.holds.service} broke off`, { status });
    throw this.refused(this.refusalIn(got));
  }
}

/** Whether what was thrown proves that the service has changed nothing. */
export const changedNothing = (e: unknown): boolean =>
  e instanceof EffectNotApplied ||
  e instanceof ChangedMeanwhile ||
  e instanceof ConnectionError ||
  (e instanceof XinuError && (['not_found', 'conflict'].includes(e.code) || isRefusal(e)));
const isRefusal = (e: XinuError): boolean => {
  const status = Number(e.details?.['status']);
  return e.code === 'provider_error' && status >= 400 && status < 500 && status !== 408;
};
