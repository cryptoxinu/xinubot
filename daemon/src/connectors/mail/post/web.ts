import type { Credentials } from '../../../connections/types.ts';
import { EffectNotApplied } from '../../../engine/types.ts';
import type { Http } from '../../../web/http.ts';
import { textIn } from '../client.ts';
import { writtenOut } from '../letter.ts';
import { askOnce } from './once.ts';
import { type Poster, type Submission, type Taken, beforeIt } from './types.ts';

// Google and Microsoft take a mail as a whole over HTTPS. Beside `smtp.ts` this is the only way out of here.

const GMAIL_SEND = 'https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=multipart';
const GMAIL_MOST = 35 * 1024 * 1024;
/** Google reads the hidden readers out of the mail and leaves that line out of what it delivers. */
export class GmailPoster implements Poster {
  readonly #http: Pick<Http, 'ask'>;
  constructor(http: Pick<Http, 'ask'>) {
    this.#http = http;
  }
  takes(bytes: number): boolean {
    return bytes <= GMAIL_MOST;
  }
  async post(c: Credentials, { letter, threadId, mayGo }: Submission, signal: AbortSignal): Promise<Taken> {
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
    const said = await askOnce(this.#http, c, { url: GMAIL_SEND, type, body, mayGo }, signal);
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
  /** It goes in letters of Base64, four for three bytes, so of the files themselves a little more than two megabytes fit. */
  takes(bytes: number): boolean {
    return 4 * Math.ceil(bytes / 3) <= GRAPH_MOST;
  }
  async post(c: Credentials, { letter, mayGo }: Submission, signal: AbortSignal): Promise<Taken> {
    const body = await beforeIt(() => writtenOut(letter, { isMarked: true }).toString('base64'));
    if (body.length > GRAPH_MOST) throw new EffectNotApplied('this mail is too large for Microsoft');
    await askOnce(this.#http, c, { url: GRAPH_SEND, type: 'text/plain', body, mayGo }, signal);
    return {};
  }
}
