import {
  Agent as HttpAgent,
  type ClientRequest,
  type IncomingMessage,
  request as httpRequest,
} from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';
import { type Socket, connect } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import {
  type ErrorBody,
  type HelloAnswer,
  type Json,
  type JsonObject,
  ROUTES,
  type Snapshot,
} from '@xinu/proto';
import { type SigningKey, keyHashOf } from '@xinu/proto/keys';
import { sha256Hex, verifySignature } from '@xinu/proto/signing';
import { ADDITIONS } from '@xinu/proto/additions';
import { type Addition, NotYetThere, asOf, routeOf } from '@xinu/proto/since';
import { BASE, HEADERS, PROTOCOL, answerText, helloText, requestText } from '@xinu/proto/wire';
import { EXIT, Failure, failed, isUnreachable, unreachable } from './failure.ts';
import type { Pairing } from './keys.ts';

const ANSWER_MS = 30_000;
const AGAIN_MS = [500, 1000, 2000];
/** The system takes no longer name for a socket, in bytes, on a Mac. */
const MAX_SOCKET_PATH = 103;
const LOOPBACK = /^(127\.0\.0\.1|localhost)(:\d+)?$/;

export interface Answer {
  status: number;
  body: JsonObject;
}
interface Received extends Answer {
  signature: string;
  digest: string;
}

/** The name of the daemon of this Mac, which its programs reach over its socket (R-351). No code can name it. */
export const HERE = 'xinu';

/** A development daemon has its data where it was told, and so is the command line that talks to it. */
export const dataHere = (): string =>
  process.env['XINU_DATA'] ?? join(homedir(), 'Library', 'Application Support', 'XinuBot');
export const socketHere = (): string => join(dataHere(), 'run', 'gateway.sock');

/** Where the daemon is. In the clear only on this computer. */
export function addressOf(host: string): URL {
  if (!/^[a-z0-9.-]+(:\d{1,5})?$/i.test(host)) throw failed('the code holds no address');
  return new URL(`${host === HERE || LOOPBACK.test(host) ? 'http' : 'https'}://${host}`);
}

export const newNonce = (): string => randomBytes(16).toString('base64url');
const notOurs = (): Failure =>
  failed('what answers there is not your Xinu Bot: its signature is wrong. Nothing was sent');

/** The connection to one daemon. On each new one the daemon proves its key before anything else is sent. */
export class Connection {
  readonly url: URL;
  /** Null for a daemon that is reached through a port. */
  readonly socketPath: string | null;
  readonly #isTheDaemon: (publicKey: string) => boolean;
  readonly #agent: HttpAgent;
  #greeted: Socket | null = null;
  #daemonPub = '';
  #max: number = PROTOCOL.max;

  constructor(host: string, isTheDaemon: (publicKey: string) => boolean) {
    this.url = addressOf(host);
    this.socketPath = host === HERE ? socketHere() : null;
    this.#isTheDaemon = isTheDaemon;
    const o = { keepAlive: true, maxSockets: 1 };
    this.#agent = this.url.protocol === 'https:' ? new HttpsAgent(o) : new HttpAgent(o);
  }

  get daemonPub(): string {
    return this.#daemonPub;
  }

  async hello(): Promise<void> {
    if (this.socketPath !== null && Buffer.byteLength(this.socketPath) > MAX_SOCKET_PATH)
      throw new Failure(
        EXIT.unreachable,
        'the path of the folder with the data of Xinu Bot is too long, so this command cannot reach it',
      );
    const nonce = newNonce();
    const body = JSON.stringify({ nonce, protocol: PROTOCOL });
    let socket: Socket | null = null;
    const answer = await this.#exchange('POST', `${BASE}/hello`, body, {}, (s) => {
      socket = s;
      return true;
    });
    if (answer === null) throw unreachable();
    const greeting = greetingOf(answer.body);
    if (greeting === null) throw notOurs();
    // When one side is too old, `refused` says which. The daemon then answers each request itself, and still pauses.
    const { daemonPub, signature, ...said } = greeting;
    if (
      !this.#isTheDaemon(daemonPub) ||
      !verifySignature(helloText({ nonce, ...said }), signature, daemonPub)
    )
      throw notOurs();
    this.#daemonPub = daemonPub;
    this.#max = said.protocol.max;
    this.#greeted = socket;
  }

  /** The newest protocol that the daemon speaks. It can be older than this program. */
  async speaks(): Promise<number> {
    if (!this.#isGreeted()) await this.hello();
    return this.#max;
  }

  #isGreeted(): boolean {
    return this.#greeted !== null && !this.#greeted.destroyed;
  }

  /**
   * `headers` carry a nonce; the answer to it must be signed by the daemon. A stranger, as a device is until it has
   * paired, gets its refusals without a signature.
   */
  async send(
    method: string,
    path: string,
    body: string,
    headers: Record<string, string>,
    stranger = false,
  ): Promise<Answer> {
    for (let i = 0; i < 3; i++) {
      if (!this.#isGreeted()) await this.hello();
      const got = await this.#exchange(method, path, body, headers, (s) => s === this.#greeted);
      if (got === null) {
        this.#greeted = null;
        continue;
      }
      const text = answerText({ nonce: headers[HEADERS.nonce] ?? '', status: got.status, body: got.digest });
      if (verifySignature(text, got.signature, this.#daemonPub)) return got;
      if (stranger && got.status >= 400) return got;
      throw unsigned(got);
    }
    throw unreachable();
  }

  /** Null, and nothing sent, when the request would go over a connection that `mayUse` refuses. */
  #exchange(
    method: string,
    path: string,
    body: string,
    headers: Record<string, string>,
    mayUse: (s: Socket) => boolean,
  ): Promise<Received | null> {
    const make = this.url.protocol === 'https:' ? httpsRequest : httpRequest;
    return new Promise((resolve, reject) => {
      const req: ClientRequest = make(new URL(path, this.url), {
        ...{ method, agent: this.#agent, timeout: ANSWER_MS },
        ...(this.socketPath === null ? {} : { socketPath: this.socketPath }),
        headers: {
          ...headers,
          ...(body === ''
            ? {}
            : { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) }),
        },
      });
      req.on('socket', (socket) => {
        if (mayUse(socket)) {
          req.end(body);
          return;
        }
        resolve(null);
        req.destroy();
      });
      req.on('timeout', () => req.destroy());
      req.on('error', () => reject(unreachable()));
      req.on('response', (res: IncomingMessage) => {
        const parts: Buffer[] = [];
        res.on('data', (part: Buffer) => parts.push(part));
        res.on('error', () => reject(unreachable()));
        res.on('end', () => {
          const whole = Buffer.concat(parts);
          const signature = String(res.headers[HEADERS.daemonSignature] ?? '');
          resolve({ status: res.statusCode ?? 0, body: jsonOf(whole), signature, digest: sha256Hex(whole) });
        });
      });
    });
  }

  /** A connection for a stream, where `ws` cannot make one from the address. */
  dial(): { createConnection?: () => Socket } {
    const path = this.socketPath;
    return path === null ? {} : { createConnection: () => connect({ path }) };
  }

  close(): void {
    this.#agent.destroy();
  }
}

/** Null for anything else. The checks of the schema are too large to load for one answer. */
function greetingOf({ daemonPub, protocol, refused, signature }: JsonObject): HelloAnswer | null {
  const { min, max } = (protocol ?? {}) as Record<string, unknown>;
  if (typeof daemonPub !== 'string' || typeof signature !== 'string') return null;
  if (typeof min !== 'number' || typeof max !== 'number') return null;
  if (refused === undefined) return { daemonPub, protocol: { min, max }, signature };
  if (refused !== 'client_too_old' && refused !== 'daemon_too_old') return null;
  return { daemonPub, protocol: { min, max }, refused, signature };
}

function jsonOf(bytes: Buffer): JsonObject {
  try {
    const value: unknown = JSON.parse(bytes.toString());
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as JsonObject;
  } catch {
    // An answer that is no JSON has no right signature either.
  }
  return {};
}

/** The daemon signs no answer to a device it does not know. Anybody could say so, so nothing is deleted for it. */
function unsigned({ status, body }: Answer): Failure {
  if (status !== 401) return notOurs();
  const time = (body['details'] as JsonObject | undefined)?.['now'];
  if (typeof time === 'number') {
    const off = Math.round(Math.abs(Date.now() - time) / 1000);
    if (off > 60) return failed(`the clocks of this computer and the Mac differ by ${off} seconds`);
    // A time from before its start is refused too, and our clock may be a little behind.
    return new Failure(EXIT.unreachable, 'Xinu Bot has only just started. Try again in a moment');
  }
  return failed('the daemon refused the signature of this command line. Pair again');
}

export function refusal({ status, body }: Answer): Failure {
  const { code = 'tool_failed', message = `status ${status}`, details = {} } = body as Partial<ErrorBody>;
  return new Failure(EXIT.failed, message, { code, details });
}

/** The headers of a signed request. */
export function signedHeaders(
  o: { key: SigningKey; deviceId: string; epoch: number | '' },
  method: string,
  path: string,
  body = '',
): Record<string, string> {
  const r = { method, path, body: sha256Hex(body), time: Date.now(), nonce: newNonce() };
  return {
    ...{ [HEADERS.device]: o.deviceId, [HEADERS.time]: String(r.time), [HEADERS.nonce]: r.nonce },
    ...{ [HEADERS.body]: r.body, [HEADERS.epoch]: String(o.epoch) },
    [HEADERS.signature]: o.key.sign(requestText({ ...r, deviceId: o.deviceId, epoch: o.epoch })),
  };
}

/** The requests of a command line that is paired. */
export class Client {
  readonly pairing: Pairing;
  readonly connection: Connection;
  readonly #keep: (p: Pairing | null) => void;
  /** What this program asks for was meant for the past that it began in. A newer one is for the next program. */
  readonly #epoch: number;
  readonly #additions: readonly Addition[];

  /**
   * `keep` stores a new epoch, or forgets the pairing when the daemon says that it was revoked. `additions`: what an older
   * daemon does not know.
   */
  constructor(pairing: Pairing, keep: (p: Pairing | null) => void, additions = ADDITIONS) {
    this.pairing = pairing;
    this.#epoch = pairing.epoch;
    const hash = keyHashOf(pairing.daemonPub);
    this.connection = new Connection(pairing.host, (pub) => keyHashOf(pub) === hash);
    this.#keep = keep;
    this.#additions = additions;
  }

  /** The parts of one snapshot, in their order. Whoever has enough of it can stop. */
  async *snapshot(): AsyncGenerator<Snapshot> {
    for (let path = '/snapshot'; ;) {
      const part = await this.get<Snapshot>(path);
      yield part;
      if (part.next === null) return;
      path = `/snapshot?part=${encodeURIComponent(part.next)}`;
    }
  }

  get<T = JsonObject>(path: string): Promise<T> {
    return this.#call('GET', path) as Promise<T>;
  }

  /** A POST without a body, for the few routes that take none and change nothing that a repeat would do twice. */
  post<T = JsonObject>(path: string): Promise<T> {
    return this.#call('POST', path) as Promise<T>;
  }

  /** Sent again with the same id while the connection fails, so it is done once whatever happens. */
  async change<T = JsonObject>(
    path: string,
    body: Record<string, Json> = {},
    id: string = randomUUID(),
  ): Promise<T> {
    const whole = { clientOpId: id, ...body };
    for (const ms of AGAIN_MS) {
      try {
        return (await this.#call('POST', path, whole)) as T;
      } catch (e) {
        if (!isUnreachable(e)) throw e;
        await wait(ms);
      }
    }
    return (await this.#call('POST', path, whole)) as T;
  }

  async #call(method: string, path: string, body?: JsonObject): Promise<JsonObject> {
    const full = `${BASE}${path}`;
    const known = body && (await this.#known(method, path, body));
    const text = known === undefined ? '' : JSON.stringify(known);
    const answer = await this.connection.send(
      method,
      full,
      text,
      signedHeaders({ ...this.pairing, epoch: this.#epoch }, method, full, text),
    );
    if (answer.status < 400) return answer.body;
    const e = refusal(answer);
    if (e.code === 'device_revoked') {
      this.#keep(null);
      throw failed('this command line was revoked, and its key is deleted. Pair again to go on');
    }
    // After a restore each device hands in its ledger first. A command line keeps none.
    if (e.code === 'conflict' && e.details['reason'] === 'ledger_pending' && path !== '/sync/ledger') {
      await this.#call('POST', '/sync/ledger', { entries: [] });
      return this.#call(method, path, body);
    }
    if (e.code === 'stale_epoch' && typeof e.details['epoch'] === 'number') {
      this.epochIs(e.details['epoch']);
    }
    throw e;
  }

  /** Without the fields that this daemon does not know yet. */
  async #known(method: string, path: string, body: JsonObject): Promise<JsonObject> {
    const route = routeOf(method, path, Object.keys(ROUTES)) ?? '';
    try {
      return asOf(await this.connection.speaks(), route, body, this.#additions);
    } catch (e) {
      if (e instanceof NotYetThere) throw failed('update Xinu Bot on your Mac first. Nothing was done');
      throw e;
    }
  }

  /**
   * Ends the program when the daemon was restored since the pairing was read. Nothing that was written before goes out
   * by itself; the next program knows the new epoch.
   */
  epochIs(epoch: number): void {
    if (epoch === this.#epoch) return;
    this.#keep({ ...this.pairing, epoch });
    const words = 'Xinu Bot was restored from a backup. Look at what is there, then try again';
    throw new Failure(EXIT.failed, words, { code: 'stale_epoch' });
  }

  close(): void {
    this.connection.close();
  }
}
