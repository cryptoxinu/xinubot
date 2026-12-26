import type { Json, JsonObject } from '@xinu/proto';
import { ConnectionError } from '../../../connections/oauth.ts';
import type { Credentials } from '../../../connections/types.ts';
import { EffectNotApplied } from '../../../engine/types.ts';
import { XinuError } from '../../../errors.ts';
import type { Http } from '../../../web/http.ts';
import { isObject } from '../client.ts';
import { beforeIt } from './types.ts';

const ANSWER_MS = 50_000;
const MOST_ANSWER = 1024 * 1024;

interface Question {
  url: string;
  method?: 'POST' | 'PATCH';
  type: string;
  body: string;
  headers?: Record<string, string>;
  /** Asked when the line stands and nothing has gone over it. What it throws keeps everything here. */
  mayGo?: () => void;
}
/** Asks once. A refusal is one that the service gave; a line that never stood carried nothing. */
export async function askOnce(
  http: Pick<Http, 'ask'>,
  c: Credentials,
  q: Question,
  signal: AbortSignal,
): Promise<JsonObject> {
  const token = await beforeIt(() => c.token());
  if (signal.aborted || c.signal?.aborted === true)
    throw new EffectNotApplied('it was stopped before it went out');
  let isThere = false;
  let got;
  try {
    got = await http.ask({
      ...{ url: new URL(q.url), method: q.method ?? 'POST', body: q.body },
      ...{ totalMs: ANSWER_MS, maxBytes: MOST_ANSWER },
      signal: c.signal === undefined ? signal : AbortSignal.any([signal, c.signal]),
      asker: { credentialId: 'mail' },
      headers: {
        ...{ accept: 'application/json', ...q.headers, 'content-type': q.type },
        authorization: `Bearer ${token}`,
      },
      onLine: () => {
        q.mayGo?.();
        isThere = true;
      },
    });
  } catch (e) {
    if (!isThere) throw new EffectNotApplied('nothing of it has gone out');
    throw e;
  }
  const { status } = got;
  if (status >= 200 && status < 300) return objectOf(got.body);
  // Only a no to the request itself says that nothing was done. The service had no time for it, broke while it worked, or
  // sends us on to where the result stands: by then all of it was there, and it may have been done.
  if (status < 400 || status >= 500 || status === 408)
    throw new XinuError('outcome_unknown', `the mail service answered with ${status}`);
  if (status === 401) throw refused(new ConnectionError('expired'));
  if (status === 403) throw refused(new ConnectionError('more_access_needed'));
  throw new EffectNotApplied(`the mail service refused it with ${status}`);
}
/** With its cause, so that Connections hears of a sign-in that has ended. */
const refused = (cause: ConnectionError): EffectNotApplied =>
  Object.assign(new EffectNotApplied('the account does not allow it'), { cause });
function objectOf(body: Buffer): JsonObject {
  try {
    const v = JSON.parse(body.toString('utf8')) as Json;
    return isObject(v) ? v : {};
  } catch {
    return {};
  }
}
