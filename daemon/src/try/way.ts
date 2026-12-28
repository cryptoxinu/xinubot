import { randomBytes } from 'node:crypto';
import { type IncomingMessage, request } from 'node:http';
import { lstatSync } from 'node:fs';
import { type Socket, connect } from 'node:net';
import { dirname } from 'node:path';
import type { JsonObject, ProtocolRange } from '@xinu/proto';
import type { SigningKey } from '@xinu/proto/keys';
import { sha256Hex } from '@xinu/proto/signing';
import { BASE, HEADERS, PROTOCOL, requestText, streamText } from '@xinu/proto/wire';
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
/** A new build that is busy with its first start has so long to answer once. */
const UNDERSTANDS_MS = 30_000;
/** The first frame of a stream is this small, whatever build sends it. */
const MAX_CHALLENGE = 1024;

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

/**
 * What runs there writes in the folder of this socket. It may open none but its own, and no link leads us to the one of
 * another program.
 */
function mustBeSocket(path: string): void {
  if (lstatSync(dirname(path), { throwIfNoEntry: false })?.isDirectory() !== true) throw noTry();
  if (lstatSync(path, { throwIfNoEntry: false })?.isSocket() !== true) throw noTry();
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
    mustBeSocket(this.#socket);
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

  #stream(deviceId: string, path: string): WebSocket {
    mustBeSocket(this.#socket);
    const there = new WebSocket(`ws://${LINK_NAME}${path}`, {
      ...{ perMessageDeflate: false, handshakeTimeout: ANSWER_MS },
      headers: this.#headers({ deviceId, method: 'GET', path, epoch: '' }, ''),
      createConnection: (): Socket => connect(this.#socket),
    });
    this.#open.add(there);
    return there;
  }
  /** The first word of the app on a stream, signed anew. Null: what the try-out has said first is not what we know. */
  #answerTo(first: string, o: Omit<TryHello, 'deviceId'>): string | null {
    if (first.length > MAX_CHALLENGE) return null;
    let said: unknown;
    try {
      said = JSON.parse(first);
    } catch {
      return null;
    }
    const challenge = (said as { challenge?: unknown } | null)?.challenge;
    if (typeof challenge !== 'string') return null;
    const { epoch, after, protocol } = o;
    const signature = this.#key.sign(streamText({ challenge, epoch, after, protocol }));
    return JSON.stringify({ epoch, after, protocol, signature });
  }

  /**
   * One question and one stream, as an app has them, before anybody is told that the try-out is there. It throws when the
   * build on the other side answers in a way that this one does not know.
   */
  async understands({ deviceId, epoch }: { deviceId: string; epoch: number }): Promise<void> {
    const no = (what: string): XinuError =>
      new XinuError('tool_failed', `the try-out speaks otherwise: ${what}`, { reason: 'not_up' });
    let head: { epoch?: unknown; seq?: unknown } | null = null;
    try {
      const path = `${BASE}/snapshot`;
      const { status, body } = await this.ask({
        ...{ deviceId, method: 'GET', path, epoch: String(epoch), body: new Uint8Array() },
      });
      head = status === 200 ? (JSON.parse(body.toString()) as typeof head) : null;
    } catch {
      throw no('a question has no answer');
    }
    const { epoch: its, seq } = head ?? { epoch: null, seq: null };
    if (!Number.isSafeInteger(its) || !Number.isSafeInteger(seq)) throw no('the answer has another form');
    const hello = { epoch: Number(its), after: Number(seq), protocol: { ...PROTOCOL } };
    const there = this.#stream(deviceId, `${BASE}/stream`);
    const end = new AbortController();
    try {
      await new Promise<void>((resolve, reject) => {
        const late = this.#clock.setTimer(UNDERSTANDS_MS, () => reject(no('the stream is silent')));
        end.signal.addEventListener('abort', () => late.cancel());
        let greeted = false;
        there.on('message', (data) => {
          if (greeted) return;
          const answer = this.#answerTo(textOf(data), hello);
          if (answer === null) return reject(no('the stream begins with another word'));
          greeted = true;
          there.send(answer);
          // It closes a stream whose first word it does not take, and answers a ping on one that it has taken.
          there.ping();
        });
        there.on('pong', () => (greeted ? resolve() : undefined));
        there.on('error', () => undefined);
        there.on('close', () => reject(no('the stream was closed')));
      });
    } finally {
      end.abort();
      this.#open.delete(there);
      there.terminate();
    }
  }

  /** Joins the stream of an app with the one of the try-out, frame by frame, until either ends. */
  join(app: WebSocket, hello: TryHello, open: () => boolean = () => true): void {
    const path = `${BASE}/stream`;
    const { epoch, after, protocol, deviceId } = hello;
    const there = this.#stream(deviceId, path);
    const end = (code: number): void => {
      this.#open.delete(there);
      app.close(code);
    };
    let greeted = false;
    there.on('message', (data, isBinary) => {
      if (!open()) return there.terminate();
      if (isBinary) return;
      const text = textOf(data);
      if (greeted) {
        if (app.bufferedAmount > TOO_SLOW) there.close();
        else app.send(text);
        return;
      }
      const answer = this.#answerTo(text, { epoch, after, protocol });
      // It may be a build that speaks otherwise. That ends this stream, and nothing else.
      if (answer === null) return there.terminate();
      greeted = true;
      there.send(answer);
    });
    app.on('message', (data, isBinary) => {
      if (!open()) return there.terminate();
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
