import { type KeyObject, createPrivateKey, createPublicKey, randomBytes, sign } from 'node:crypto';
import { LIST_PREFIX } from '../../src/keys.ts';
import type { Used } from '../../src/meter.ts';
import { deriveKey } from './blake3.ts';

const VERSION = 'iroh-relay-v3';
const SIGNED = 'iroh-relay handshake v3 challenge signature';
/** `FrameType` of the pinned release. */
const [CHALLENGE, AUTH, CONFIRMED, SEND, RECEIVED, PING, PONG] = [0, 1, 2, 5, 7, 9, 10];
const SEGMENT = 1200;
const PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');

/** The answer to the challenge, `ClientAuth`: the key and the signature behind its length. */
export const authOf = (id: Buffer, signature: Buffer): Buffer =>
  Buffer.concat([Buffer.from([AUTH]), id, Buffer.from([64]), signature]);

export class Key {
  readonly secret: KeyObject;
  readonly id: Buffer;

  constructor(seed: Buffer = randomBytes(32)) {
    this.secret = createPrivateKey({ key: Buffer.concat([PKCS8, seed]), format: 'der', type: 'pkcs8' });
    this.id = createPublicKey(this.secret).export({ type: 'spki', format: 'der' }).subarray(-32);
  }

  get hex(): string {
    return this.id.toString('hex');
  }
}

/** One place on a relay, as the library of the apps takes it, with nothing of what goes on above it. */
export class Place {
  readonly #socket: WebSocket;
  received = 0;
  isOpen = true;

  private constructor(socket: WebSocket) {
    this.#socket = socket;
  }

  /** `called`: how the relay is named in public, which is what a caller signs. Null when it was not let in. */
  static take(url: string, called: string, key: Key, limitMs = 8000): Promise<Place | null> {
    return new Promise((resolve) => {
      const socket = new WebSocket(new URL('/relay', url.replace(/^http/, 'ws')), [VERSION]);
      socket.binaryType = 'arraybuffer';
      const place = new Place(socket);
      const no = (): void => {
        place.isOpen = false;
        clearTimeout(late);
        resolve(null);
        socket.close();
      };
      const late = setTimeout(no, limitMs);
      socket.onerror = no;
      // Also later, when the relay ends it.
      socket.onclose = no;
      socket.onmessage = (event) => {
        const frame = Buffer.from(event.data as ArrayBuffer);
        const kind = frame[0];
        if (kind === CHALLENGE) {
          const said = Buffer.concat([frame.subarray(1), Buffer.from(called)]);
          const signature = sign(null, deriveKey(SIGNED, said), key.secret);
          socket.send(authOf(key.id, signature));
        } else if (kind === CONFIRMED) {
          clearTimeout(late);
          resolve(place);
        } else if (kind === PING) socket.send(Buffer.concat([Buffer.from([PONG]), frame.subarray(1)]));
        else if (kind === RECEIVED) place.received += frame.length - 36;
        else if (kind === 3) no();
      };
    });
  }

  /** Sends so many bytes at a pace, and returns when they have left here. */
  async send(to: Key, bytes: number, perSecond: number): Promise<void> {
    const pieces = 25;
    const head = Buffer.alloc(36);
    head[0] = SEND;
    to.id.copy(head, 1);
    head.writeUInt16BE(SEGMENT, 34);
    const frame = Buffer.concat([head, randomBytes(SEGMENT * pieces)]);
    const start = performance.now();
    for (let sent = 0; sent < bytes && this.isOpen; sent += SEGMENT * pieces) {
      this.#socket.send(frame);
      const ahead = (sent / perSecond) * 1000 - (performance.now() - start);
      if (ahead > 5) await new Promise((r) => setTimeout(r, ahead));
    }
  }

  close(): void {
    this.#socket.close();
  }
}

/** Sends the list of a host. */
export async function list(
  url: string,
  called: string,
  host: Key,
  keys: readonly Key[],
  more: { used?: Used; removed?: readonly Key[] } = {},
): Promise<{ status: number; answer: string }> {
  const body = Buffer.from(
    JSON.stringify({
      v: 1,
      kind: 'relay_keys',
      relay: called,
      at: Date.now(),
      keys: keys.map((k) => k.hex),
      ...(more.used === undefined ? {} : { used: more.used }),
      ...(more.removed === undefined ? {} : { removed: more.removed.map((k) => k.hex) }),
    }),
  );
  const signature = sign(null, Buffer.concat([Buffer.from(LIST_PREFIX), body]), host.secret);
  const res = await fetch(new URL('/keys', url), {
    method: 'POST',
    headers: { 'x-xinu-host': host.hex, 'x-xinu-signature': signature.toString('base64') },
    body,
  });
  return { status: res.status, answer: await res.text() };
}
