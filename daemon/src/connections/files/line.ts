import type { IncomingHttpHeaders } from 'node:http';
import type { Json, JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import { type Http, retryAfter } from '../../web/http.ts';
import { ConnectionError, reasonOf } from '../oauth.ts';
import { tooBusy } from '../turns.ts';
import type { Credentials } from '../types.ts';
import { notSwitchedOn } from './google-sheets.ts';
import type { RowHolds } from './steps.ts';
import type { Meaning, Taking } from './types.ts';

const ANSWER_MS = 30_000;
const FILE_MS = 10 * 60_000;
/** A batch of two thousand cells takes its time. */
const SEND_MS = 60_000;
const ANSWER_BYTES = 1024 * 1024;
const ERROR_BYTES = 64 * 1024;
/** After a "later" that says no time. */
const LATER_MS = 2_000;
/**
 * No change goes out later than this after the question on whose answer it stands. The answer is of any moment since then,
 * so a slow one is an old one. Many cells take the service longer.
 */
const FRESH_MS = 4_000;
const MS_FOR_A_CELL = 0.5;
const MOST_FRESH_MS = 15_000;

/** What the service itself answered, or that it did not. Only this says something of the connection (rule 19). */
export class Met extends ConnectionError {}
export const noSuchFile = (): XinuError =>
  new XinuError('not_found', 'the service has no such file for this account');
/** It went out, or part of it, and nobody has heard what became of it. It is never sent again: whoever asked looks. */
export class Lost extends XinuError {
  /** The service said that a part of it was done, so nobody says later that nothing was. */
  readonly isPart: boolean;
  constructor(isPart = false) {
    super('outcome_unknown', 'it was sent, and the answer of the service was lost');
    this.name = 'Lost';
    this.isPart = isPart;
  }
}
/**
 * The service is busy, and nothing was done. What was to go out is thrown away, for when it is time the sheet may be
 * another one: whoever asked plans it anew (rule 34).
 */
export class Later extends XinuError {
  constructor() {
    super('timeout', `${tooBusy().message}. Nothing was changed`);
    this.name = 'Later';
  }
}
/** The sheet is not what the change was planned on, or what it is came too late. Nothing was sent. */
export class Stale extends XinuError {
  constructor() {
    super(
      'conflict',
      'right before the change could go out the file was another one again and again, or its service took too long to say what it holds. Nothing was changed; try again a little later',
    );
    this.name = 'Stale';
  }
}
/** A no to one batch: the whole of it is wrong for the service, and nothing of it was done. */
export const notTaken = (): XinuError =>
  new XinuError(
    'unsupported',
    'the service did not take this change, and nothing was changed. Something in the sheet stands against it, such as a protected cell, a filter or a merged cell',
    { notYet: 'refused' },
  );
/** The upload has an address of its own, which the service has closed before the file was in. */
const notUploaded = (): XinuError =>
  new XinuError('tool_failed', 'the service did not take the new file, and no file was made. Try again');
export const nameTaken = (): XinuError =>
  new XinuError(
    'conflict',
    'a file with the name of the new one is there by now, and it stays as it is. Nothing was changed; try again',
  );
const notAllowed = (): XinuError =>
  new XinuError(
    'policy_blocked',
    'the service does not let this account change this file, or a part of it that the change is about. Nothing was changed',
  );
export const unreadable = (): XinuError =>
  new XinuError('tool_failed', 'the service answered in a way that nobody can read');

/**
 * `account`: about no single file, so a no is one to the whole account. `sheet`: by the program for sheets, which can be
 * switched off while the files are there.
 */
type About = 'file' | 'account' | 'sheet';
interface Way {
  about: About;
  /** An address that the service made for this one download. It gets no token: the address is the permission. */
  bare?: true;
  taking?: Taking;
  sends?: Sends;
  headers?: Record<string, string>;
  /** It is about a new file, so a conflict is one over its name. */
  isNew?: true;
  /** It is never sent a second time, also after a "later". */
  isOnce?: true;
  /** The longest answer, where that is not the usual one. */
  maxBytes?: number;
  /** A change goes out on its answer. */
  moment?: Moment;
}
/** From the last question before a change until that goes out. */
export interface Moment {
  readonly ms: number;
  begins(): void;
  /** What has to hold right before the change goes out: this one's time is not over, and `mayGo`. */
  within(mayGo: () => void): () => void;
}
interface Sends {
  method: 'POST' | 'PUT' | 'DELETE';
  type?: string;
  body?: string | Uint8Array;
  /** Asked right before it goes out, and throws when it must not. Without it nobody loses anything by a second time. */
  mayGo?: () => void;
}
/** Whether it changes something, so that nobody may send it twice. */
const isChange = (w: Way): boolean => w.sends?.mayGo !== undefined;
const JSON_TYPE = 'application/json; charset=utf-8';
interface Said {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

export interface LineParts {
  http: Http;
  clock: Clock;
  credentials: Credentials;
  signal: AbortSignal;
  asker: { credentialId: string; runId?: string };
  meaning: (body: Json) => Meaning;
  /** Waits for the turn of this account. */
  turn: () => Promise<void>;
  /** The service wants to be left alone for so long. */
  quiet: (ms: number) => void;
}

/** The requests of one piece of work at one service. All but `send` only read. */
export class Line {
  readonly #p: LineParts;

  constructor(p: LineParts) {
    this.#p = p;
  }

  /** The account was paused, or whoever asked has stopped. */
  get isOver(): boolean {
    return this.#p.signal.aborted;
  }
  goOn(): void {
    if (this.isOver) throw new XinuError('paused', 'what used this account was ended');
  }

  /** For a change that stands on these rows as they are read right before it: it goes out soon, or not at all. */
  moment(rows: readonly RowHolds[]): Moment {
    const { clock } = this.#p;
    const cells = rows.reduce((n, { holds }) => n + holds.length, 0);
    const ms = Math.min(FRESH_MS + cells * MS_FOR_A_CELL, MOST_FRESH_MS);
    let asked = clock.elapsed();
    return {
      ms,
      begins: () => {
        asked = clock.elapsed();
      },
      within: (mayGo) => () => {
        if (clock.elapsed() - asked > ms) throw new Stale();
        mayGo();
      },
    };
  }

  async json(url: URL, about: About, headers: Record<string, string> = {}): Promise<JsonObject> {
    const said = await this.#ask(url, { about, headers });
    const body = objectIn(said.body);
    if (said.status !== 200 || body === null) throw unreadable();
    return body;
  }

  /** A question that has no address of its own, so it is written into a request. Nothing changes by it. */
  async asks(
    url: URL,
    body: JsonObject,
    o: { about: About; maxBytes: number; moment: Moment },
  ): Promise<JsonObject> {
    const sends: Sends = { method: 'POST', type: JSON_TYPE, body: JSON.stringify(body) };
    const said = await this.#ask(url, { ...o, sends });
    const answer = objectIn(said.body);
    if (said.status !== 200 || answer === null) throw unreadable();
    return answer;
  }

  /** Says or prepares something at the service, by which nothing of the owner changes yet. */
  async tells(
    url: URL,
    body: JsonObject | null,
    o: Pick<Way, 'about' | 'headers' | 'isNew'> & { method?: 'POST' | 'DELETE' },
  ): Promise<{ headers: IncomingHttpHeaders; body: JsonObject }> {
    const { method = 'POST', ...way } = o;
    const sends: Sends = {
      method,
      ...(body === null ? {} : { type: JSON_TYPE, body: JSON.stringify(body) }),
    };
    const said = await this.#ask(url, { ...way, sends });
    if (said.status > 204) throw unreadable();
    return { headers: said.headers, body: objectIn(said.body) ?? {} };
  }

  /**
   * The bytes of a new file, to the address that the service gave for them. `bare`: that address is the permission. Once,
   * as `send`.
   */
  async puts(
    url: URL,
    bytes: Uint8Array,
    o: { type: string; mayGo: () => void; bare?: true; headers?: Record<string, string> },
  ): Promise<JsonObject> {
    const { type, mayGo, headers = {}, bare } = o;
    const said = await this.#ask(url, {
      ...{ about: 'file', isNew: true, headers, sends: { method: 'PUT', type, body: bytes, mayGo } },
      ...(bare === undefined ? {} : { bare }),
    });
    const body = objectIn(said.body);
    if ((said.status !== 200 && said.status !== 201) || body === null) throw new Lost();
    return body;
  }

  /**
   * Writes, once. Throws `Lost` when it may have been carried out; any other error says that it was not. After a "later"
   * it is `Later`, for this very request is never sent when it is time.
   */
  async send(url: URL, body: JsonObject, o: { about: About; mayGo: () => void }): Promise<JsonObject> {
    const { about, mayGo } = o;
    const sends: Sends = { method: 'POST', type: JSON_TYPE, body: JSON.stringify(body), mayGo };
    const said = await this.#ask(url, { about, sends, isOnce: true });
    if (said.status !== 200) throw new Lost();
    return objectIn(said.body) ?? {};
  }

  /** Where the service sends whoever asks here. */
  async leadsTo(url: URL): Promise<URL> {
    const { status, headers } = await this.#ask(url, { about: 'file' });
    const to = URL.parse(headers.location ?? '');
    if (status !== 302 || to === null) throw unreadable();
    return to;
  }

  async bytes(
    url: URL,
    taking: Taking,
    way: Partial<Pick<Way, 'about' | 'bare' | 'moment'>> = {},
  ): Promise<void> {
    if ((await this.#ask(url, { about: 'file', taking, ...way })).status !== 200) throw unreadable();
  }

  async #ask(url: URL, way: Way): Promise<Said> {
    for (let n = 0; ; n += 1) {
      const said = await this.#once(url, way);
      if (said.status < 400) return said;
      const what = this.#whatIs(said, way);
      if (what instanceof Error) throw what;
      if (way.isOnce === true) throw this.later(what);
      this.#p.quiet(what);
      // Once more, when it is time; the queue refuses a wait that is too long.
      if (n > 0) throw tooBusy();
    }
  }

  /** The service said so of one change, in its status or in the answer to a batch. */
  later(ms = LATER_MS): Later {
    this.#p.quiet(ms);
    return new Later();
  }

  async #once(url: URL, way: Way): Promise<Said> {
    const { bare, taking, sends, moment } = way;
    const { http, credentials, signal, asker, turn } = this.#p;
    await turn();
    const token = bare === true ? null : await credentials.token();
    let status = 0;
    const wrong: Buffer[] = [];
    let size = 0;
    const read = (part: Buffer): boolean => {
      if (status === 200) taking?.into(part);
      else {
        size += part.length;
        if (size > ERROR_BYTES) return false;
        wrong.push(part);
      }
      return true;
    };
    const line: { stood: boolean } = { stood: false };
    sends?.mayGo?.();
    moment?.begins();
    try {
      const got = await http.ask({
        ...{ url, signal, asker },
        totalMs: timeFor(way),
        ...(sends === undefined ? {} : { method: sends.method }),
        ...(sends?.body === undefined ? {} : { body: sends.body }),
        onLine: () => (line.stood = true),
        headers: {
          ...way.headers,
          ...(sends?.type === undefined ? {} : { 'content-type': sends.type }),
          ...(token === null ? {} : { authorization: `Bearer ${token}` }),
          ...(taking === undefined ? { accept: 'application/json' } : { 'accept-encoding': 'identity' }),
        },
        maxBytes: taking?.maxBytes ?? way.maxBytes ?? ANSWER_BYTES,
        wants(s) {
          status = s;
          return true;
        },
        ...(taking === undefined ? {} : { read }),
      });
      return taking === undefined ? got : { ...got, body: Buffer.concat(wrong) };
    } catch (e) {
      // From here on the service may have it, whatever has ended the wait for its answer.
      if (isChange(way) && line.stood) throw new Lost();
      // What was stopped here says nothing of the service.
      if (signal.aborted || reasonOf(e) === null) throw e;
      if (e instanceof XinuError && e.code === 'paused') throw e;
      if (moment !== undefined && e instanceof XinuError && e.code === 'timeout') throw new Stale();
      throw new Met('server_unreachable');
    }
  }

  /** An error, or for how long the service wants to be left alone. */
  #whatIs({ status, headers, body }: Said, way: Way): Error | number {
    const { about, bare, sends } = way;
    const later = (): number => retryAfter(headers, this.#p.clock.now()) ?? LATER_MS;
    if (status === 429) return later();
    if (status >= 500) return isChange(way) ? new Lost() : new Met('server_unreachable');
    if (status === 409 && way.isNew === true) return nameTaken();
    if (bare === true) return sends === undefined ? noSuchFile() : notUploaded();
    if (status === 401) return new Met('expired');
    // There may be an account and no place for files in it.
    if (status === 404 || status === 410)
      return about === 'account' ? new ConnectionError('not_supported') : noSuchFile();
    if (status !== 403) return sends === undefined ? unreadable() : notTaken();
    const means = this.#p.meaning(jsonOf(body));
    if (means === 'busy') return later();
    if (means === 'setup_incomplete' && about === 'sheet') return notSwitchedOn();
    if (means !== null) return new Met(means);
    if (sends !== undefined) return notAllowed();
    return about === 'account' ? new Met('more_access_needed') : noSuchFile();
  }
}

const timeFor = ({ sends, taking, moment }: Way): number => {
  if (moment !== undefined) return moment.ms;
  if (taking !== undefined || typeof sends?.body === 'object') return FILE_MS;
  return sends?.mayGo === undefined ? ANSWER_MS : SEND_MS;
};
function objectIn(bytes: Buffer): JsonObject | null {
  const body = jsonOf(bytes);
  return typeof body === 'object' && body !== null && !Array.isArray(body) ? body : null;
}
function jsonOf(body: Buffer): Json {
  try {
    return JSON.parse(body.toString('utf8')) as Json;
  } catch {
    // A page of an error, most often. The status has said enough.
    return null;
  }
}
