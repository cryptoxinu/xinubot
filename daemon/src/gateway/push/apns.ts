import { type ClientHttp2Session, type ClientHttp2Stream, connect, constants } from 'node:http2';
import { type KeyObject, createPrivateKey, sign } from 'node:crypto';
import type { JsonObject } from '@xinu/proto';
import { withDeadline } from '../../clock.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';

/** The one setting between the real service and a stand-in: which of its two addresses a build of the app belongs to. */
export const APPLE: Readonly<Record<string, string>> = {
  production: 'https://api.push.apple.com',
  development: 'https://api.sandbox.push.apple.com',
};
/** Apple takes a token for an hour and wants a new one at most every 20 minutes. */
const TOKEN_MS = 45 * 60_000;
const RENEW_MS = 20 * 60_000;
const ANSWER_MS = 20_000;
/**
 * A connection that nothing used for so long is closed. Its other end can be gone without a word, and what goes into such
 * a one is lost, as an unclear end counts as sent.
 */
const IDLE_MS = 60_000;
const MAX_ANSWER = 4096;
/** A push is at most this large, whole. */
export const MAX_PAYLOAD = 4096;

/** What the owner gives once: the key of the developer account, with its two names. */
export interface ApnsKey {
  keyId: string;
  teamId: string;
  key: KeyObject;
}

/** Reads the secret `push.apns`: `{ keyId, teamId, key }`, the key as the text of the `.p8` file. */
export function readApnsKey(secret: string): ApnsKey {
  const wrong = (): never => {
    throw new XinuError('invalid_argument', 'the push key is not in the form { keyId, teamId, key }');
  };
  let v: Partial<Record<string, unknown>>;
  try {
    v = JSON.parse(secret) as Partial<Record<string, unknown>>;
  } catch {
    return wrong();
  }
  const { keyId, teamId, key } = v;
  const isId = (x: unknown): x is string => typeof x === 'string' && /^[A-Z0-9]{10}$/.test(x);
  if (!isId(keyId) || !isId(teamId) || typeof key !== 'string') return wrong();
  let made: KeyObject;
  try {
    made = createPrivateKey(key);
  } catch {
    return wrong();
  }
  return made.asymmetricKeyDetails?.namedCurve === 'prime256v1' ? { keyId, teamId, key: made } : wrong();
}

export interface ApnsRequest {
  environment: string;
  token: string;
  topic: string;
  id: string;
  type: 'alert' | 'background' | 'liveactivity';
  /** It can wait until the phone is awake anyway. One of the type `background` always can. */
  isQuiet?: boolean;
  collapse?: string;
  /** Milliseconds. Apple tries until then. */
  expiresAt: number;
  payload: JsonObject;
}
/**
 * `gone`: this address is no device any more. `again`: not now, and not before `after` milliseconds. `refused`: never
 * in this form. `unknown`: the connection broke off after the request went out. `about`: it is not this push that Apple
 * minds, but the key of the account, or the build of the app.
 */
export type ApnsAnswer =
  | { was: 'taken' }
  | { was: 'cancelled' }
  | { was: 'gone'; since?: number }
  | { was: 'again'; after?: number; reason: string; about?: 'key' }
  | { was: 'refused'; reason: string; about?: 'app' }
  | { was: 'unknown' };

export type ApnsRetry = { payload: JsonObject } | Extract<ApnsAnswer, { was: 'cancelled' | 'again' }>;

interface Held {
  s: ClientHttp2Session;
  idle: { cancel(): void } | null;
  /** When it was last used, by the time of day: a timer stands still while the Mac sleeps. */
  used: number;
}
interface Token {
  text: string;
  at: number;
  /** The key it was made with. */
  by: string;
}
const b64 = (v: JsonObject): string => Buffer.from(JSON.stringify(v)).toString('base64url');

/** Speaks to Apple's push service, and to nothing else. It keeps the key in memory and says it to nobody. */
export class Apns {
  readonly #clock: Clock;
  readonly #key: () => Promise<ApnsKey>;
  readonly #origins: Readonly<Record<string, string>>;
  readonly #ca: string | undefined;
  readonly #sessions = new Map<string, Held>();
  #token: Token | null = null;
  /** The new token that is being made. All who need one wait for the same. */
  #making: Promise<string> | null = null;
  #renewed = Number.NEGATIVE_INFINITY;
  #isClosed = false;

  constructor(o: {
    clock: Clock;
    key: () => Promise<ApnsKey>;
    /** For a test: the addresses of its stand-in, and who signed its certificate. */
    apple?: { origins: Readonly<Record<string, string>>; ca: string };
  }) {
    this.#clock = o.clock;
    this.#key = o.key;
    this.#origins = o.apple?.origins ?? APPLE;
    this.#ca = o.apple?.ca;
  }

  /** Whether there is a key that can sign. Throws a sentence for the owner when there is none. Nothing goes out. */
  async ready(): Promise<void> {
    await this.#bearer();
  }

  /** After a provider refresh the sender can replace the payload, or cancel a notice that has ended. */
  async send(q: ApnsRequest, retry: () => ApnsRetry = () => q): Promise<ApnsAnswer> {
    const token = await this.#bearer();
    const first = await this.#once(q, token);
    if (first.status !== 403) return this.#read(first);
    // A token can be out of date though we think it is not. It is made anew once, for all that were refused with it.
    const newer = await this.#bearer(token).catch(() => token);
    if (newer === token) return this.#read(first);
    const next = retry();
    if ('was' in next) return next;
    return this.#read(await this.#once({ ...q, payload: next.payload }, newer));
  }

  /** After `close`, when the module begins again. */
  open(): void {
    this.#isClosed = false;
  }

  /** What still wants to go out is told that there is no connection, until `open`. */
  close(): void {
    this.#isClosed = true;
    for (const { s, idle } of this.#sessions.values()) {
      idle?.cancel();
      s.destroy();
    }
    this.#sessions.clear();
    this.#token = null;
  }

  #read({ status, reason, after, since }: Raw): ApnsAnswer {
    if (status === 200) return { was: 'taken' };
    if (
      status === 410 ||
      (status === 400 && reason === 'BadDeviceToken') ||
      reason === 'DeviceTokenNotForTopic'
    )
      return { was: 'gone', ...(since === undefined ? {} : { since }) };
    if (status === null) return { was: 'unknown' };
    if (status === 403) return { was: 'again', reason, about: 'key' };
    if (status === 0 || status === 429 || status >= 500)
      return { was: 'again', reason, ...(after === undefined ? {} : { after }) };
    return { was: 'refused', reason, ...(reason.includes('Topic') ? { about: 'app' as const } : {}) };
  }

  /** The token to go out with; `refused` is one that Apple has just not taken. */
  #bearer(refused?: string): Promise<string> {
    const now = this.#clock.now();
    const t = this.#token;
    if (t !== null && t.text !== refused && now - t.at < TOKEN_MS && now >= t.at)
      return Promise.resolve(t.text);
    this.#making ??= this.#make(refused !== undefined).finally(() => (this.#making = null));
    return this.#making;
  }

  async #make(isRefused: boolean): Promise<string> {
    const { keyId, teamId, key } = await this.#key();
    const [now, by, old] = [this.#clock.now(), `${teamId}.${keyId}`, this.#token];
    // A new one of the same key too soon after the last would be refused for that alone.
    if (isRefused && old?.by === by && now - this.#renewed < RENEW_MS) return old.text;
    if (isRefused) this.#renewed = now;
    const said = `${b64({ alg: 'ES256', kid: keyId })}.${b64({ iss: teamId, iat: Math.floor(now / 1000) })}`;
    const signature = sign('sha256', Buffer.from(said), { key, dsaEncoding: 'ieee-p1363' });
    const text = `${said}.${signature.toString('base64url')}`;
    this.#token = { text, at: now, by };
    return text;
  }

  #session(origin: string): ClientHttp2Session {
    const there = this.#sessions.get(origin);
    const now = this.#clock.now();
    if (there !== undefined && !there.s.closed && !there.s.destroyed) {
      if (Math.abs(now - there.used) < IDLE_MS) return there.s;
      there.idle?.cancel();
      there.s.close();
    }
    const s = connect(origin, this.#ca === undefined ? {} : { ca: this.#ca });
    const held: Held = { s, idle: null, used: now };
    const drop = (): void => {
      held.idle?.cancel();
      if (this.#sessions.get(origin) === held) this.#sessions.delete(origin);
    };
    s.on('error', drop);
    s.on('goaway', drop);
    s.on('close', drop);
    // It keeps no process alive by itself.
    s.unref();
    this.#sessions.set(origin, held);
    return s;
  }

  #rest(origin: string): void {
    const held = this.#sessions.get(origin);
    if (held === undefined) return;
    held.idle?.cancel();
    held.used = this.#clock.now();
    held.idle = this.#clock.setTimer(IDLE_MS, () => held.s.close());
  }

  async #once(q: ApnsRequest, token: string): Promise<Raw> {
    const origin = Object.hasOwn(this.#origins, q.environment) ? this.#origins[q.environment] : undefined;
    if (origin === undefined) return { status: 400, reason: 'no such environment' };
    // It may have waited for its token meanwhile. A connection made now would be closed by nobody.
    if (this.#isClosed) return { status: 0, reason: 'no connection' };
    const authorization = `bearer ${token}`;
    const session = this.#session(origin);
    let isSent = false;
    const work = new Promise<Raw>((resolve) => {
      const headers = {
        ...{ ':method': 'POST', ':path': `/3/device/${encodeURIComponent(q.token)}`, authorization },
        ...{ 'apns-id': q.id, 'apns-topic': q.topic, 'apns-push-type': q.type },
        'apns-priority': q.type === 'background' || q.isQuiet === true ? '5' : '10',
        'apns-expiration': String(Math.floor(q.expiresAt / 1000)),
        ...(q.collapse === undefined ? {} : { 'apns-collapse-id': q.collapse }),
      };
      let stream: ClientHttp2Stream;
      try {
        stream = session.request(headers);
      } catch {
        // The connection closed in this very moment, before anything was said.
        return resolve({ status: 0, reason: 'no connection' });
      }
      let status: number | null = null;
      let after: number | undefined;
      const parts: Buffer[] = [];
      let size = 0;
      stream.on('response', (h) => {
        status = Number(h[':status']);
        const wait = Number(h['retry-after']);
        if (Number.isFinite(wait) && wait > 0) after = wait * 1000;
      });
      stream.on('data', (d: Buffer) => {
        size += d.length;
        if (size <= MAX_ANSWER) parts.push(d);
      });
      const broke = (): void => {
        // Refused before it was looked at, or never sent: it is certain that nothing arrived.
        const isCertain = !isSent || stream.rstCode === constants.NGHTTP2_REFUSED_STREAM;
        resolve(isCertain ? { status: 0, reason: 'no connection' } : { status: null, reason: 'broke off' });
      };
      stream.on('error', broke);
      stream.on('close', () => {
        if (status === null) return broke();
        const said = answerOf(Buffer.concat(parts).toString());
        resolve({ status, ...said, ...(after === undefined ? {} : { after }) });
      });
      session.once('connect', () => (isSent = true));
      if (!session.connecting) isSent = true;
      stream.end(JSON.stringify(q.payload));
    });
    const late = (): Error => new XinuError('timeout', 'the push service did not answer in time');
    try {
      return await withDeadline(this.#clock, ANSWER_MS, work, late);
    } catch {
      this.#sessions.get(origin)?.s.destroy();
      return isSent ? { status: null, reason: 'no answer' } : { status: 0, reason: 'no connection' };
    } finally {
      this.#rest(origin);
    }
  }
}

/** `status`: 0 when nothing went out, null when nobody knows whether it did. */
type Raw = { status: number | null; reason: string; after?: number; since?: number };

function answerOf(text: string): { reason: string; since?: number } {
  try {
    const { reason, timestamp } = JSON.parse(text) as { reason?: unknown; timestamp?: unknown };
    // Of a service outside: only a word of the form Apple uses goes into a row or a log.
    const word = typeof reason === 'string' && /^[A-Za-z]{1,64}$/.test(reason) ? reason : 'refused';
    return { reason: word, ...(typeof timestamp === 'number' ? { since: timestamp } : {}) };
  } catch {
    return { reason: 'refused' };
  }
}
