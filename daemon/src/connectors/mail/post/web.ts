import type { Json, JsonObject } from '@xinu/proto';
import { ConnectionError } from '../../../connections/oauth.ts';
import type { Credentials } from '../../../connections/types.ts';
import { EffectNotApplied } from '../../../engine/types.ts';
import { XinuError } from '../../../errors.ts';
import type { Http } from '../../../web/http.ts';
import { isObject, textIn } from '../client.ts';
import { writtenOut } from '../letter.ts';
import { type Poster, type Submission, type Taken, beforeIt } from './types.ts';

// Google and Microsoft take a mail as a whole over HTTPS. This file and `smtp.ts` hold the only ways out of here.

const ANSWER_MS = 50_000;
const MOST_ANSWER = 1024 * 1024;

interface Question {
  url: string;
  type: string;
  body: string;
}
/** Asks once. A refusal is one that the service gave; a line that never stood carried nothing. */
async function askOnce(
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
      ...{ url: new URL(q.url), method: 'POST', body: q.body, totalMs: ANSWER_MS, maxBytes: MOST_ANSWER },
      signal: c.signal === undefined ? signal : AbortSignal.any([signal, c.signal]),
      asker: { credentialId: 'mail' },
      headers: { accept: 'application/json', 'content-type': q.type, authorization: `Bearer ${token}` },
      onLine: () => (isThere = true),
    });
  } catch (e) {
    if (!isThere) throw new EffectNotApplied('the mail service could not be reached');
    throw e;
  }
  const { status } = got;
  if (status >= 200 && status < 300) return objectOf(got.body);
  // The service had no time for it, or broke while it worked: it may have taken the mail all the same.
  if (status >= 500 || status === 408)
    throw new XinuError('outcome_unknown', `the mail service answered with ${status}`);
  if (status === 401) throw refused(new ConnectionError('expired'));
  if (status === 403) throw refused(new ConnectionError('more_access_needed'));
  throw new EffectNotApplied(`the mail service refused it with ${status}`);
}
/** With its cause, so that Connections hears of a sign-in that has ended. */
const refused = (cause: ConnectionError): EffectNotApplied =>
  Object.assign(new EffectNotApplied('the account does not let it send'), { cause });
function objectOf(body: Buffer): JsonObject {
  try {
    const v = JSON.parse(body.toString('utf8')) as Json;
    return isObject(v) ? v : {};
  } catch {
    return {};
  }
}

const GMAIL_SEND = 'https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=multipart';
const GMAIL_MOST = 35 * 1024 * 1024;
/** Google reads the hidden readers out of the mail and leaves that line out of what it delivers. */
export class GmailPoster implements Poster {
  readonly #http: Pick<Http, 'ask'>;
  constructor(http: Pick<Http, 'ask'>) {
    this.#http = http;
  }
  async post(c: Credentials, { letter, threadId }: Submission, signal: AbortSignal): Promise<Taken> {
    const raw = await beforeIt(() => writtenOut(letter, { isMarked: true }).toString('latin1'));
    if (raw.length > GMAIL_MOST) throw new EffectNotApplied('this mail is too large for Google');
    const border = `=_up_${letter.at}`;
    const about = JSON.stringify(threadId === undefined ? {} : { threadId });
    const body = [
      `--${border}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${about}`,
      `--${border}\r\nContent-Type: message/rfc822\r\n\r\n${raw}`,
      `--${border}--\r\n`,
    ].join('\r\n');
    const type = `multipart/related; boundary="${border}"`;
    const said = await askOnce(this.#http, c, { url: GMAIL_SEND, type, body }, signal);
    const [id, thread] = [textIn(said, 'id'), textIn(said, 'threadId')];
    return { ...(id === '' ? {} : { messageId: id }), ...(thread === '' ? {} : { threadId: thread }) };
  }
}

const GRAPH_SEND = 'https://graph.microsoft.com/v1.0/me/sendMail';
/** Of one question to Microsoft, in the letters in which the mail is sent. */
const GRAPH_MOST = 4 * 1024 * 1024;
/** Microsoft says that it has taken the mail, and not under which name. The thread follows from its lines. */
export class GraphPoster implements Poster {
  readonly #http: Pick<Http, 'ask'>;
  constructor(http: Pick<Http, 'ask'>) {
    this.#http = http;
  }
  async post(c: Credentials, { letter }: Submission, signal: AbortSignal): Promise<Taken> {
    const body = await beforeIt(() => writtenOut(letter, { isMarked: true }).toString('base64'));
    if (body.length > GRAPH_MOST) throw new EffectNotApplied('this mail is too large for Microsoft');
    await askOnce(this.#http, c, { url: GRAPH_SEND, type: 'text/plain', body }, signal);
    return {};
  }
}
