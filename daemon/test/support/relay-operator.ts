import { randomBytes } from 'node:crypto';
import { type AddressInfo, type Server, type Socket, connect, createServer } from 'node:net';
import type { TestContext } from 'node:test';
import { onEnd } from './on-end.ts';

/** `FrameType` in `iroh-relay/src/protos/common.rs` of the release that `relay/Dockerfile` pins. */
const PROOF_OF_KEY = 1;
const TO_RELAY = [4, 5];
const FROM_RELAY = [6, 7];
const KEY = 32;
const BINARY = 2;
const CONTROL = 8;
const FINAL = 0x80;
const MASKED = 0x80;

/** `up` goes to the relay. */
export type Side = 'up' | 'down';

/** One message between the relay and one of its callers, with the masking of the WebSocket undone. */
export interface Passing {
  side: Side;
  /** The link key that this caller has proved. */
  caller: string;
  bytes: Buffer;
}

/** The sealed packets in a message, each with its place, and the key of the other end. Null when it carries none. */
export function carried(bytes: Buffer): { other: string; packets: Buffer[] } | null {
  const kind = bytes[0] ?? -1;
  const isMany = kind === TO_RELAY[1] || kind === FROM_RELAY[1];
  if (!isMany && kind !== TO_RELAY[0] && kind !== FROM_RELAY[0]) return null;
  // The kind, the key, a byte about the state of the line and, for many, the size of each.
  const head = 1 + KEY + 1;
  const start = isMany ? head + 2 : head;
  const size = isMany ? bytes.readUInt16BE(head) : bytes.length - start;
  const packets: Buffer[] = [];
  for (let at = start; at < bytes.length; at += size) packets.push(bytes.subarray(at, at + size));
  return { other: bytes.subarray(1, 1 + KEY).toString('hex'), packets };
}

/** The same message with another key for the other end. */
export function readdressed(bytes: Buffer, to: string): Buffer {
  const copy = Buffer.from(bytes);
  Buffer.from(to, 'hex').copy(copy, 1);
  return copy;
}

function frame(bytes: Buffer, first: number, isMasked: boolean): Buffer {
  const n = bytes.length;
  const mark = isMasked ? MASKED : 0;
  let head: Buffer;
  if (n < 126) head = Buffer.from([first, mark | n]);
  else if (n < 65_536) {
    head = Buffer.from([first, mark | 126, 0, 0]);
    head.writeUInt16BE(n, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = first;
    head[1] = mark | 127;
    head.writeBigUInt64BE(BigInt(n), 2);
  }
  if (!isMasked) return Buffer.concat([head, bytes]);
  const mask = randomBytes(4);
  return Buffer.concat([head, mask, unmasked(bytes, mask)]);
}

const unmasked = (bytes: Buffer, mask: Buffer): Buffer =>
  Buffer.from(bytes.map((b, i) => b ^ (mask[i & 3] ?? 0)));

interface Heard {
  isSocket: (head: string) => boolean;
  head: (bytes: Buffer) => void;
  plain: (bytes: Buffer) => void;
  message: (bytes: Buffer, first: number) => void;
}

/** Cuts a stream into its head and the frames behind it. Without a WebSocket all of it goes on as it comes. */
class Reader {
  #rest: Buffer = Buffer.alloc(0);
  #state: 'head' | 'frames' | 'plain' = 'head';
  readonly #o: Heard;

  constructor(o: Heard) {
    this.#o = o;
  }

  read(piece: Buffer): void {
    this.#rest = Buffer.concat([this.#rest, piece]);
    if (this.#state === 'head') {
      const end = this.#rest.indexOf('\r\n\r\n');
      if (end < 0) return;
      const head = this.#rest.subarray(0, end + 4);
      this.#rest = this.#rest.subarray(end + 4);
      this.#state = this.#o.isSocket(head.toString('latin1')) ? 'frames' : 'plain';
      this.#o.head(head);
    }
    if (this.#state === 'plain') {
      if (this.#rest.length > 0) this.#o.plain(this.#rest);
      this.#rest = Buffer.alloc(0);
    } else this.#frames();
  }

  #frames(): void {
    for (;;) {
      const b = this.#rest;
      if (b.length < 2) return;
      const [first = 0, second = 0] = b;
      let [size, at] = [second & 0x7f, 2];
      if (size === 126) {
        if (b.length < 4) return;
        [size, at] = [b.readUInt16BE(2), 4];
      } else if (size === 127) {
        if (b.length < 10) return;
        [size, at] = [Number(b.readBigUInt64BE(2)), 10];
      }
      const isMasked = (second & MASKED) !== 0;
      const start = isMasked ? at + 4 : at;
      if (b.length < start + size) return;
      const bytes = b.subarray(start, start + size);
      this.#o.message(isMasked ? unmasked(bytes, b.subarray(at, at + 4)) : Buffer.from(bytes), first);
      this.#rest = b.subarray(start + size);
    }
  }
}

/**
 * Whoever runs the platform on which our relay runs. All that goes to the relay and comes from it passes here, after the
 * encryption of the web has ended, so this one sees and can do what they can: it records every byte, and `lie` says what
 * goes on in the place of a message.
 */
export class RelayOperator {
  /** Every byte as it came, in the order of its arrival. */
  readonly wire: Buffer[] = [];
  /** What is no message: the heads and bodies of requests and answers. */
  readonly requests: Buffer[] = [];
  readonly messages: Passing[] = [];
  /** Frames that are no whole binary message. What is said about the messages is right only without them. */
  readonly unread: number[] = [];
  lie: (m: Passing) => Buffer[] = (m) => [m.bytes];
  port = 0;
  readonly #relay: () => number;
  readonly #callers = new Map<string, (bytes: Buffer) => void>();
  #server: Server | null = null;
  #lines = 0;

  constructor(relay: () => number) {
    this.#relay = relay;
  }

  async open(t: TestContext): Promise<this> {
    const open = new Set<Socket>();
    const server = createServer((outside) => {
      const inside = connect(this.#relay(), '127.0.0.1');
      for (const s of [outside, inside]) {
        open.add(s);
        s.setNoDelay(true);
        s.on('error', () => s.destroy());
        s.on('close', () => {
          open.delete(s);
          outside.destroy();
          inside.destroy();
        });
      }
      this.#join(outside, inside);
    });
    this.#server = server;
    await new Promise<void>((resolve) => server.listen({ port: 0, host: '127.0.0.1' }, resolve));
    this.port = (server.address() as AddressInfo).port;
    onEnd(t, () => {
      for (const s of open) s.destroy();
      this.#server?.close();
    });
    return this;
  }

  #join(outside: Socket, inside: Socket): void {
    // The platform's edge names each caller to the relay, which counts strangers by it.
    const line = ++this.#lines;
    const address = `x-real-ip: 10.0.${line >> 8}.${line & 255}\r\n`;
    let caller = '';
    const reader = (side: Side, to: Socket): Reader =>
      new Reader({
        isSocket: (head) =>
          side === 'up' ? /^upgrade: *websocket/im.test(head) : head.startsWith('HTTP/1.1 101'),
        head: (bytes) => {
          this.requests.push(bytes);
          if (side === 'down') return void to.write(bytes);
          const end = bytes.indexOf('\r\n') + 2;
          to.write(Buffer.concat([bytes.subarray(0, end), Buffer.from(address), bytes.subarray(end)]));
        },
        plain: (bytes) => {
          this.requests.push(bytes);
          to.write(bytes);
        },
        message: (bytes, first) => {
          if (first !== (FINAL | BINARY)) {
            // Words of the WebSocket itself, as its end.
            if ((first & CONTROL) !== 0) this.requests.push(bytes);
            else this.unread.push(first);
            to.write(frame(bytes, first, side === 'up'));
            return;
          }
          if (side === 'up' && bytes[0] === PROOF_OF_KEY) {
            caller = bytes.subarray(1, 1 + KEY).toString('hex');
            this.#callers.set(caller, (b) => outside.write(frame(b, FINAL | BINARY, false)));
          }
          const passing: Passing = { side, caller, bytes };
          this.messages.push(passing);
          for (const b of this.lie(passing)) to.write(frame(b, FINAL | BINARY, side === 'up'));
        },
      });
    const [up, down] = [reader('up', inside), reader('down', outside)];
    outside.on('data', (piece: Buffer) => {
      this.wire.push(piece);
      up.read(piece);
    });
    inside.on('data', (piece: Buffer) => {
      this.wire.push(piece);
      down.read(piece);
    });
  }

  /** Says something to a caller as if the relay had passed it on. */
  say(caller: string, bytes: Buffer): void {
    const to = this.#callers.get(caller);
    if (to === undefined) throw new Error('this caller is not here');
    to(bytes);
  }

  /** Every sealed packet that passed. */
  packets(): Buffer[] {
    return this.messages.flatMap((m) => carried(m.bytes)?.packets ?? []);
  }
}
