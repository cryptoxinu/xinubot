import { randomBytes } from 'node:crypto';
import { type IncomingMessage, request } from 'node:http';
import { type Socket, connect } from 'node:net';
import { type JsonObject, type ProtocolRange, ROUTES, type RouteId } from '@xinu/proto';
import type { SigningKey } from '@xinu/proto/keys';
import { sha256Hex } from '@xinu/proto/signing';
import { BASE, HEADERS, requestText, streamText } from '@xinu/proto/wire';
import { WebSocket } from 'ws';
import { XinuError } from '../errors.ts';
import { LINK_NAME } from '../gateway/link.ts';
import { CLOSE, textOf } from '../gateway/stream.ts';
import type { Clock } from '../ports.ts';

/** The largest file that goes into a try-out or comes out of it. It is held in memory. */
export const MAX_FILE = 32 * 1024 * 1024;
const MAX_ANSWER = 64 * 1024 * 1024;
const ANSWER_MS = 60_000;
const TOO_SLOW = 4 * 1024 * 1024;

/**
 * What a try-out has no part in: who may speak to Xinu Bot, other programs too, what is secret, and the real installation. A value that the
 * owner types must not reach it, and an answer about a device could end the real pairing of an app.
 */
const NOT_THERE =
  /^\w+ \/(?:accounts|backup|computer|devices|folders|hooks|house|link|node|notices|pair|push|restore|runtime|secrets|sync\/ledger|try|update|vault|automations\/\{bot\}\/\{slug\}\/hooks)(?:\/|$)/;
export const isInTry = (id: RouteId): boolean => ROUTES[id].auth === 'device' && !NOT_THERE.test(id);
/** What the try-out says of the device that asks is said of the key that is made for it, and never of the app. */
const OF_THE_KEY: readonly unknown[] = ['device_revoked', 'unauthenticated', 'bad_signature'];

export interface TryAsk {
  deviceId: string;
  method: string;
  /** With its query, as the try-out has it. */
  path: string;
  epoch: string;
  body: Uint8Array;
  type?: string | undefined;
}
export interface TryAnswer {
  status: number;
  type: string;
  body: Buffer;
}
export interface TryHello {
  deviceId: string;
  epoch: number;
  after: number;
  protocol: ProtocolRange;
}

/**
 * Nobody approves anything in a try-out: a signature of the owner is for the real bots, and what they signed before is in
 * the copy. So none goes in, whatever the app does.
 */
export function refuseSigned(body: JsonObject): void {
  const isSigned = (v: unknown): boolean =>
    typeof v === 'object' && v !== null && ('signature' in v || Object.values(v).some(isSigned));
  if (isSigned(body))
    throw new XinuError('policy_blocked', 'nothing is approved in a try-out', { reason: 'in_try' });
}

export const noTry = (): XinuError => new XinuError('not_found', 'there is no try-out', { reason: 'no_try' });

/**
 * The way from the real gateway into a try-out. An app speaks to the real daemon alone, as always, and that has checked who
 * it is. What goes on is signed anew with the key made for this one try-out, so nothing that an app signed can be used twice.
 */
export class Way {
  readonly #socket: string;
  readonly #key: SigningKey;
  readonly #clock: Clock;
  readonly #open = new Set<WebSocket>();

  constructor(o: { socket: string; key: SigningKey; clock: Clock }) {
    this.#socket = o.socket;
    this.#key = o.key;
    this.#clock = o.clock;
  }

  #headers(o: Pick<TryAsk, 'deviceId' | 'method' | 'path' | 'epoch'>, body: Uint8Array | string) {
    const time = this.#clock.now();
    const nonce = randomBytes(16).toString('base64url');
    const digest = sha256Hex(body);
    const text = requestText({ ...o, body: digest, time, nonce });
    return {
      ...{ host: LINK_NAME, [HEADERS.device]: o.deviceId, [HEADERS.time]: String(time) },
      ...{ [HEADERS.nonce]: nonce, [HEADERS.body]: digest, [HEADERS.epoch]: o.epoch },
      [HEADERS.signature]: this.#key.sign(text),
    };
  }

  async ask(o: TryAsk): Promise<TryAnswer> {
    const { method, path, body, type } = o;
    const res = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = request(
        {
          ...{ socketPath: this.#socket, agent: false, method, path, timeout: ANSWER_MS },
          headers: {
            ...this.#headers(o, body),
            ...(type === undefined ? {} : { 'content-type': type }),
            ...(body.length === 0 ? {} : { 'content-length': String(body.length) }),
          },
        },
        resolve,
      );
      req.on('timeout', () => req.destroy(new XinuError('timeout', 'the try-out does not answer')));
      req.on('error', (e) => reject(e instanceof XinuError ? e : noTry()));
      req.end(body);
    });
    const parts: Buffer[] = [];
    let size = 0;
    for await (const part of res as AsyncIterable<Buffer>) {
      size += part.length;
      if (size > MAX_ANSWER) {
        res.destroy();
        throw new XinuError('invalid_argument', 'this file is too large for a try-out');
      }
      parts.push(part);
    }
    const answer = {
      ...{ status: res.statusCode ?? 502, type: res.headers['content-type'] ?? 'application/json' },
      body: Buffer.concat(parts),
    };
    if (answer.status >= 400) notOfTheDevice(answer.body);
    return answer;
  }

  /** Joins the stream of an app with the one of the try-out, frame by frame, until either ends. */
  join(app: WebSocket, hello: TryHello): void {
    const path = `${BASE}/stream`;
    const { epoch, after, protocol, deviceId } = hello;
    const there = new WebSocket(`ws://${LINK_NAME}${path}`, {
      ...{ perMessageDeflate: false, handshakeTimeout: ANSWER_MS },
      headers: this.#headers({ deviceId, method: 'GET', path, epoch: '' }, ''),
      createConnection: (): Socket => connect(this.#socket),
    });
    this.#open.add(there);
    const end = (code: number): void => {
      this.#open.delete(there);
      app.close(code);
    };
    let greeted = false;
    there.on('message', (data, isBinary) => {
      if (isBinary) return;
      const text = textOf(data);
      if (greeted) {
        if (app.bufferedAmount > TOO_SLOW) there.close();
        else app.send(text);
        return;
      }
      greeted = true;
      const { challenge } = JSON.parse(text) as { challenge: string };
      const signature = this.#key.sign(streamText({ challenge, epoch, after, protocol }));
      there.send(JSON.stringify({ epoch, after, protocol, signature }));
    });
    app.on('message', (data, isBinary) => {
      if (!isBinary && greeted && there.readyState === WebSocket.OPEN) there.send(textOf(data));
    });
    app.on('close', () => there.close());
    // Its end is told by `close`, which follows.
    there.on('error', () => undefined);
    // The app begins with a new snapshot for this one. Every other end is one that it tries again.
    there.on('close', (code) => end(code === CLOSE.snapshot ? CLOSE.snapshot : CLOSE.shutdown));
  }

  close(): void {
    for (const there of this.#open) there.terminate();
  }
}

function notOfTheDevice(body: Buffer): void {
  let code: unknown;
  try {
    code = (JSON.parse(body.toString()) as { code?: unknown }).code;
  } catch {
    throw new XinuError('tool_failed', 'the try-out gave no answer that can be read');
  }
  if (OF_THE_KEY.includes(code))
    throw new XinuError('conflict', 'this device came after the try-out was made', { reason: 'not_in_try' });
}
