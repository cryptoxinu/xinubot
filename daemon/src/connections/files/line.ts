import type { IncomingHttpHeaders } from 'node:http';
import type { Json, JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import { type Http, retryAfter } from '../../web/http.ts';
import { ConnectionError, reasonOf } from '../oauth.ts';
import { tooBusy } from '../turns.ts';
import type { Credentials } from '../types.ts';
import { notSwitchedOn } from './google-sheets.ts';
import type { Meaning, Taking } from './types.ts';

const ANSWER_MS = 30_000;
const FILE_MS = 10 * 60_000;
/** A batch of two thousand cells takes its time. */
const SEND_MS = 60_000;
const ANSWER_BYTES = 1024 * 1024;
const ERROR_BYTES = 64 * 1024;
/** After a "later" that says no time. */
const LATER_MS = 2_000;

/** What the service itself answered, or that it did not. Only this says something of the connection (rule 19). */
export class Met extends ConnectionError {}
export const noSuchFile = (): XinuError =>
  new XinuError('not_found', 'the service has no such file for this account');
/** It went out, or part of it, and nobody has heard what became of it. It is never sent again: whoever asked looks. */
export class Lost extends XinuError {
  constructor() {
    super('outcome_unknown', 'it was sent, and the answer of the service was lost');
    this.name = 'Lost';
  }
}
/** A no to one batch: the whole of it is wrong for the service, and nothing of it was done. */
const notTaken = (): XinuError =>
  new XinuError(
    'unsupported',
    'the service did not take this change, and nothing was changed. Something in the sheet stands against it, such as a protected cell, a filter or a merged cell',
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
  /** What is written, as JSON. `mayGo` is asked right before it goes out and throws when it must not. */
  sends?: { body: string; mayGo: () => void };
}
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

  async json(url: URL, about: About): Promise<JsonObject> {
    const said = await this.#ask(url, { about });
    const body = jsonOf(said.body);
    if (said.status !== 200 || typeof body !== 'object' || body === null || Array.isArray(body))
      throw unreadable();
    return body;
  }

  /**
   * Writes, once. A "later" of the service says that nothing was done, so after one of those it goes out a second time,
   * and that is the last. Throws `Lost` when it may have been carried out; any other error says that it was not.
   */
  async send(url: URL, body: JsonObject, o: { about: About; mayGo: () => void }): Promise<void> {
    const { about, mayGo } = o;
    const { status } = await this.#ask(url, { about, sends: { body: JSON.stringify(body), mayGo } });
    if (status !== 200) throw new Lost();
  }

  /** Where the service sends whoever asks here. */
  async leadsTo(url: URL): Promise<URL> {
    const { status, headers } = await this.#ask(url, { about: 'file' });
    const to = URL.parse(headers.location ?? '');
    if (status !== 302 || to === null) throw unreadable();
    return to;
  }

  async bytes(url: URL, taking: Taking, way: Partial<Pick<Way, 'about' | 'bare'>> = {}): Promise<void> {
    if ((await this.#ask(url, { about: 'file', taking, ...way })).status !== 200) throw unreadable();
  }

  async #ask(url: URL, way: Way): Promise<Said> {
    for (let n = 0; ; n += 1) {
      const said = await this.#once(url, way);
      if (said.status < 400) return said;
      const what = this.#whatIs(said, way);
      if (what instanceof Error) throw what;
      this.#p.quiet(what);
      // Once more, when it is time; the queue refuses a wait that is too long.
      if (n > 0) throw tooBusy();
    }
  }

  async #once(url: URL, { bare, taking, sends }: Way): Promise<Said> {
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
    sends?.mayGo();
    try {
      const got = await http.ask({
        ...{ url, signal, asker },
        totalMs: sends !== undefined ? SEND_MS : taking === undefined ? ANSWER_MS : FILE_MS,
        ...(sends === undefined ? {} : { method: 'POST', body: sends.body }),
        onLine: () => (line.stood = true),
        headers: {
          ...(sends === undefined ? {} : { 'content-type': 'application/json; charset=utf-8' }),
          ...(token === null ? {} : { authorization: `Bearer ${token}` }),
          ...(taking === undefined ? { accept: 'application/json' } : { 'accept-encoding': 'identity' }),
        },
        maxBytes: taking?.maxBytes ?? ANSWER_BYTES,
        wants(s) {
          status = s;
          return true;
        },
        ...(taking === undefined ? {} : { read }),
      });
      return taking === undefined ? got : { ...got, body: Buffer.concat(wrong) };
    } catch (e) {
      // From here on the service may have it, whatever has ended the wait for its answer.
      if (sends !== undefined && line.stood) throw new Lost();
      // What was stopped here says nothing of the service.
      if (signal.aborted || reasonOf(e) === null) throw e;
      if (e instanceof XinuError && e.code === 'paused') throw e;
      throw new Met('server_unreachable');
    }
  }

  /** An error, or for how long the service wants to be left alone. */
  #whatIs({ status, headers, body }: Said, { about, bare, sends }: Way): Error | number {
    const later = (): number => retryAfter(headers, this.#p.clock.now()) ?? LATER_MS;
    if (status === 429) return later();
    if (status >= 500) return sends === undefined ? new Met('server_unreachable') : new Lost();
    if (bare === true) return noSuchFile();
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

function jsonOf(body: Buffer): Json {
  try {
    return JSON.parse(body.toString('utf8')) as Json;
  } catch {
    // A page of an error, most often. The status has said enough.
    return null;
  }
}
