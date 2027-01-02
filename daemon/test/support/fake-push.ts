import { createECDH, generateKeyPairSync, webcrypto } from 'node:crypto';
import {
  type Http2SecureServer,
  type IncomingHttpHeaders,
  type ServerHttp2Session,
  type ServerHttp2Stream,
  createSecureServer,
} from 'node:http2';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';
import type { JsonObject, PushBody, PushSealed } from '@xinu/proto';
import type { PushOptions } from '../../src/gateway/push/module.ts';
import { certificate } from './fixture-web.ts';
import { onEnd } from './on-end.ts';

export interface Pushed {
  token: string;
  headers: IncomingHttpHeaders;
  payload: JsonObject;
}
interface Status {
  status: number;
  reason?: string;
  timestamp?: number;
  retryAfter?: number;
}
/** `drop` ends the connection after the request arrived; `later` answers when the test says so. */
export type Reply = Status | 'drop' | { later: Promise<void> };

/** The key of a developer account, as the owner gives it: nobody's, and made for this process. */
const account = generateKeyPairSync('ec', { namedCurve: 'P-256' });
export const PUSH_SECRET = JSON.stringify({
  ...{ keyId: 'TESTKEY123', teamId: 'TESTTEAM12' },
  key: account.privateKey.export({ format: 'pem', type: 'pkcs8' }),
});
export const ACCOUNT_KEY = account.publicKey;

/** Plays the push service of Apple on this Mac: HTTP/2, one path for each address, and the answers a test gives it. */
export class FakePush {
  readonly got: Pushed[] = [];
  /** The answers to the next requests; 200 after them. */
  readonly next: Reply[] = [];
  /** Requests without their answer yet. */
  busy = 0;
  options!: NonNullable<PushOptions>;
  readonly #server: Http2SecureServer;
  readonly #sessions = new Set<ServerHttp2Session>();

  constructor() {
    const { key, cert } = certificate();
    this.#server = createSecureServer({ key, cert });
    this.#server.on('session', (s) => {
      this.#sessions.add(s);
      s.on('error', () => undefined);
      s.on('close', () => this.#sessions.delete(s));
    });
    this.#server.on('stream', (stream: ServerHttp2Stream, headers: IncomingHttpHeaders) => {
      this.busy += 1;
      void this.#take(stream, headers)
        // The daemon let go in the middle.
        .catch(() => undefined)
        .finally(() => (this.busy -= 1));
    });
  }

  async open(t: TestContext): Promise<this> {
    await new Promise<void>((done) => this.#server.listen(0, '127.0.0.1', done));
    onEnd(t, () => this.close());
    const origin = `https://127.0.0.1:${String(this.port)}`;
    this.options = { origins: { production: origin }, ca: certificate().cert };
    return this;
  }

  get port(): number {
    return (this.#server.address() as AddressInfo).port;
  }

  close(): Promise<void> {
    for (const s of this.#sessions) s.destroy();
    return new Promise((done) => this.#server.close(() => done()));
  }

  /** Those that show something. */
  get alerts(): Pushed[] {
    return this.got.filter((p) => p.headers['apns-push-type'] === 'alert');
  }
  get quiet(): Pushed[] {
    return this.got.filter((p) => p.headers['apns-push-type'] === 'background');
  }

  async #take(stream: ServerHttp2Stream, headers: IncomingHttpHeaders): Promise<void> {
    stream.on('error', () => undefined);
    const parts: Buffer[] = [];
    for await (const part of stream) parts.push(part as Buffer);
    const token = decodeURIComponent(String(headers[':path']).replace('/3/device/', ''));
    const reply = this.next.shift() ?? { status: 200 };
    this.got.push({ token, headers, payload: JSON.parse(Buffer.concat(parts).toString()) as JsonObject });
    if (reply === 'drop') {
      stream.session?.destroy();
      return;
    }
    if ('later' in reply) await reply.later;
    if (stream.destroyed) return;
    const { status, reason, timestamp, retryAfter } = 'later' in reply ? ({ status: 200 } as Status) : reply;
    const wait = retryAfter === undefined ? {} : { 'retry-after': String(retryAfter) };
    stream.respond({ ':status': status, ...wait });
    stream.end(
      status === 200 ? '' : JSON.stringify({ reason, ...(timestamp === undefined ? {} : { timestamp }) }),
    );
  }
}

/** The key pair of a phone, and what opens a box for it, written after the description and not after the sender. */
export class PhoneBox {
  readonly #e = createECDH('prime256v1');
  readonly pushKey: string;

  constructor() {
    this.#e.generateKeys();
    this.pushKey = this.#e.getPublicKey('base64url');
  }

  async open(deviceId: string, payload: JsonObject): Promise<PushBody> {
    const x = payload['x'] as unknown as PushSealed;
    const { subtle } = webcrypto;
    const from = (text: string): Uint8Array<ArrayBuffer> => new Uint8Array(Buffer.from(text, 'base64url'));
    const point = Buffer.from(this.pushKey, 'base64url');
    const jwk = {
      ...{ kty: 'EC', crv: 'P-256', d: this.#e.getPrivateKey('base64url') },
      ...{ x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') },
    };
    const curve = { name: 'ECDH', namedCurve: 'P-256' };
    const own = await subtle.importKey('jwk', jwk, curve, false, ['deriveBits']);
    const theirs = await subtle.importKey('raw', from(x.epk), curve, false, []);
    const shared = await subtle.deriveBits({ name: 'ECDH', public: theirs }, own, 256);
    const material = await subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
    const utf8 = (text: string): Uint8Array<ArrayBuffer> => new Uint8Array(Buffer.from(text));
    const info = utf8(`xinu-push-v1|${deviceId}`);
    const key = await subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: from(x.epk), info },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt'],
    );
    const how = { name: 'AES-GCM', iv: from(x.nonce), additionalData: utf8(x.id) };
    return JSON.parse(Buffer.from(await subtle.decrypt(how, key, from(x.box))).toString()) as PushBody;
  }
}
