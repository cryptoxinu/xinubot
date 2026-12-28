import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import { request } from 'node:https';
import type { Socket } from 'node:net';
import { connect as secure } from 'node:tls';
import { Duplex, type Transform, pipeline } from 'node:stream';
import { createBrotliDecompress, createInflate, createUnzip, createZstdDecompress } from 'node:zlib';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { GuardedDialer } from './egress/dialer.ts';
import type { Asker } from './egress/log.ts';

/** Who we are, and nothing about whose computer it is. */
export const USER_AGENT = 'Mozilla/5.0 (compatible; XinuBot/1.0)';
const HTTPS = 443;

export interface Ask {
  url: URL;
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE' | 'PROPFIND' | 'REPORT';
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  signal: AbortSignal;
  asker: Omit<Asker, 'client'>;
  /** From the start to the last byte. */
  totalMs: number;
  /**
   * A silence timeout: the longest the site may go with no byte arriving, reset on every chunk. For a large, slow but
   * steady transfer (the runtime tarball, LN-25) this guards a stalled connection without a whole-fetch cap that would
   * cut an honest long download. Absent: only {@link totalMs} bounds the transfer.
   */
  idleMs?: number;
  /** Of the answer when it is unpacked. More than this is an error, and nothing of it is kept. */
  maxBytes: number;
  /** Takes the answer as it comes, and then nothing of it is kept here. */
  into?: (part: Buffer) => Promise<void>;
  /** The owner has just signed for it, so a pause does not stand in its way. */
  whilePaused?: true;
  /** Called with the status and the headers before the body is read: false leaves the body. */
  wants?: (status: number, headers: IncomingHttpHeaders) => boolean;
  /**
   * Takes the body piece by piece as it comes, and `Got.body` stays empty. False when it has what it needs: a stream
   * may stay open behind it, and is closed (L28a).
   */
  read?: (part: Buffer) => boolean;
  /**
   * Called when the line to the site stands. Before that, nothing of the question has gone out, and when it throws, nothing
   * ever does.
   */
  onLine?: () => void;
}
export interface Got {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

export const tooLarge = (): XinuError =>
  new XinuError('unsupported', 'the answer is larger than what is read');
const late = (): XinuError => new XinuError('timeout', 'the site did not answer in time');
const broken = (): XinuError => new XinuError('tool_failed', 'the connection to the site broke off');

const UNPACK: Readonly<Record<string, () => Transform>> = {
  ...{ gzip: createUnzip, 'x-gzip': createUnzip, deflate: createInflate },
  ...{ br: createBrotliDecompress, zstd: createZstdDecompress },
};
/** More than one packing on top of the other is what a bomb uses, and no page. */
function unpacked(res: IncomingMessage): NodeJS.ReadableStream {
  const how = (res.headers['content-encoding'] ?? '').trim().toLowerCase();
  if (how === '' || how === 'identity') return res;
  const make = UNPACK[how];
  if (make === undefined) throw new XinuError('unsupported', 'the answer is packed in an unknown way');
  return pipeline(res, make(), () => undefined);
}

/** One request, on a connection of its own that the guarded dialer made. It follows no redirect and keeps no cookie. */
export class Http {
  readonly #dialer: () => GuardedDialer;
  readonly #clock: Clock;
  readonly #ca: string | undefined;

  /** `ca`: for tests, whose sites have certificates that nobody else knows. */
  constructor(o: { dialer: () => GuardedDialer; clock: Clock; ca?: string }) {
    this.#dialer = o.dialer;
    this.#clock = o.clock;
    this.#ca = o.ca;
  }

  async ask(a: Ask): Promise<Got> {
    if (a.url.protocol !== 'https:') throw new XinuError('policy_blocked', 'only https is opened');
    const over = new AbortController();
    const timer = this.#clock.setTimer(a.totalMs, () => over.abort());
    // The silence timeout, reset on every chunk: a connection that goes quiet for idleMs is given up even while the
    // whole-fetch cap has room (LN-25). Shares `over`, so either cap ends the same way (a `late()` timeout).
    const idle: { handle: { cancel: () => void } | null } = { handle: null };
    const armIdle = (): void => {
      if (a.idleMs === undefined) return;
      idle.handle?.cancel();
      idle.handle = this.#clock.setTimer(a.idleMs, () => over.abort());
    };
    armIdle();
    const signal = AbortSignal.any([a.signal, over.signal]);
    let socket: Socket | null = null;
    const stop = (): void => void socket?.destroy();
    signal.addEventListener('abort', stop, { once: true });
    try {
      const host = a.url.hostname.replace(/^\[|\]$/g, '');
      const port = a.url.port === '' ? HTTPS : Number(a.url.port);
      socket = await this.#dialer().connect(host, port, {
        ...{ ...a.asker, client: 'fetch', signal },
        ...(a.whilePaused === true ? { whilePaused: true } : {}),
      });
      if (signal.aborted) throw broken();
      return await this.#exchange(a, socket, host, signal, armIdle);
    } catch (e) {
      if (over.signal.aborted) throw late();
      if (a.signal.aborted) throw new XinuError('tool_failed', 'it was stopped');
      throw e instanceof XinuError ? e : broken();
    } finally {
      timer.cancel();
      idle.handle?.cancel();
      signal.removeEventListener('abort', stop);
      stop();
    }
  }

  #exchange(a: Ask, socket: Socket, host: string, signal: AbortSignal, tick: () => void): Promise<Got> {
    const { promise, resolve, reject } = Promise.withResolvers<Got>();
    const tls = secure({
      ...{ socket, ALPNProtocols: ['http/1.1'] },
      ...(/^[\d.]+$|:/.test(host) ? {} : { servername: host }),
      ...(this.#ca === undefined ? {} : { ca: this.#ca }),
    });
    socket.on('error', reject);
    tls.on('error', reject);
    let answers = false;
    let askedAt = 0;
    // Of an answer that has begun, its own end says whether it is whole.
    socket.on('close', () => answers || reject(broken()));
    signal.addEventListener('abort', () => reject(broken()), { once: true });
    const body = typeof a.body === 'string' ? Buffer.from(a.body) : a.body;
    // Node takes a connection for a used one, and ends it, when something can be read before the request has begun: a
    // site that is quicker than this process would fail. It does not look behind a plain stream.
    const line = Duplex.from({ readable: tls, writable: tls } as unknown as Parameters<
      typeof Duplex.from
    >[0]);
    line.on('error', reject);
    // Without an `agent`: with one, `false` included, Node makes a connection of its own that nobody has checked.
    const req = request(a.url, {
      ...{ method: a.method ?? 'GET', createConnection: () => line },
      // With a connection of ours and no agent, Node takes port 80 for the usual one and writes it into `Host`, where some
      // sites then answer as another site, or name themselves with it.
      defaultPort: HTTPS,
      headers: {
        'user-agent': USER_AGENT,
        'accept-encoding': 'gzip, deflate, br, zstd',
        ...a.headers,
        ...(body === undefined ? {} : { 'content-length': String(body.length) }),
        connection: 'close',
      },
    });
    req.on('error', reject);
    req.on('socket', (used) => {
      if (used !== line) req.destroy(new XinuError('tool_failed', 'a request left the guarded way'));
    });
    req.on('response', (res) => {
      answers = true;
      const status = res.statusCode ?? 0;
      const { headers } = res;
      // One that lay in a cache on the way has the date of the day on which it was laid there.
      if ((headers.age ?? '0') === '0') this.#dialer().dated?.(host, headers.date, askedAt);
      res.on('error', reject);
      if (a.wants?.(status, headers) === false) return resolve({ status, headers, body: Buffer.alloc(0) });
      collect(res, a, reject, tick).then((all) => resolve({ status, headers, body: all }), reject);
    });
    tls.once('secureConnect', () => {
      try {
        a.onLine?.();
      } catch (e) {
        return reject(e);
      }
      askedAt = this.#clock.now();
      req.end(body);
    });
    return promise;
  }
}

/** `failed` hears of an answer that is too large before the end of the connection, which follows from it. */
async function collect(
  res: IncomingMessage,
  { maxBytes: most, into, read }: Pick<Ask, 'maxBytes' | 'into' | 'read'>,
  failed: (e: XinuError) => void,
  tick: () => void,
): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of unpacked(res)) {
    tick(); // a byte arrived: the connection is not silent, so reset the idle timeout (LN-25)
    const part = chunk as Buffer;
    size += part.length;
    if (size > most) {
      failed(tooLarge());
      throw tooLarge();
    }
    if (read !== undefined) {
      if (!read(part)) return Buffer.alloc(0);
    } else if (into === undefined) parts.push(part);
    else await into(part);
  }
  if (!res.complete) throw broken();
  return Buffer.concat(parts);
}

/** `Retry-After` in milliseconds: seconds or a date. */
export function retryAfter(h: IncomingHttpHeaders, now: number): number | undefined {
  const given = h['retry-after']?.trim();
  if (given === undefined || given === '') return undefined;
  if (/^\d{1,9}$/.test(given)) return Number(given) * 1000;
  const at = Date.parse(given);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}
