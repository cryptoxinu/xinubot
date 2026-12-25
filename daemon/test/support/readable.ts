import { createCipheriv, createDecipheriv, createHmac } from 'node:crypto';
import {
  brotliDecompressSync,
  constants,
  gunzipSync,
  inflateRawSync,
  inflateSync,
  zstdDecompressSync,
} from 'node:zlib';

/** What somebody looks for who has recorded every byte, by what it is. */
export type Sought = Record<string, string | Uint8Array>;

const swapped = (text: Buffer): Buffer => Buffer.from(text).swap16();

/** The characters of Base64 that these bytes give for sure, whatever stands before and behind them. */
function base64At(bytes: Buffer, before: number): string {
  const all = Buffer.concat([Buffer.alloc(before), bytes]);
  return all.toString('base64').slice(Math.ceil((before * 8) / 6), Math.floor((all.length * 8) / 6));
}

/** The same thing in each form in which it could be written down. */
function formsOf(sought: string | Uint8Array): [string, Buffer][] {
  const bytes = Buffer.from(sought as string);
  const wide = typeof sought === 'string' ? Buffer.from(sought, 'utf16le') : null;
  const base64 = [0, 1, 2].map((n): [string, string] => [`base64+${n}`, base64At(bytes, n)]);
  const inText: [string, string][] = [
    ['hex', bytes.toString('hex')],
    ['HEX', bytes.toString('hex').toUpperCase()],
    ...base64,
    ...base64.map(([name, text]): [string, string] => [
      `${name}url`,
      text.replaceAll('+', '-').replaceAll('/', '_'),
    ]),
  ];
  return [
    ['as it is', bytes],
    ...(wide === null
      ? []
      : ([
          ['utf16le', wide],
          ['utf16be', swapped(wide)],
        ] as [string, Buffer][])),
    ...inText.map(([name, text]): [string, Buffer] => [name, Buffer.from(text)]),
  ];
}

const MOST = { maxOutputLength: 4_000_000 };
const PARTLY = { ...MOST, finishFlush: constants.Z_SYNC_FLUSH };
const OPENERS: readonly ((b: Buffer) => Buffer)[] = [
  (b) => gunzipSync(b, PARTLY),
  (b) => inflateSync(b, PARTLY),
  (b) => inflateRawSync(b, PARTLY),
  (b) => brotliDecompressSync(b, { ...MOST, finishFlush: constants.BROTLI_OPERATION_FLUSH }),
  (b) => zstdDecompressSync(b, { ...MOST, finishFlush: constants.ZSTD_e_flush }),
];
/** Behind the head of a packet something compressed would begin within so many bytes. */
const HEADS = 48;

/** What comes out when each piece is taken for something compressed, also when only its beginning is there. */
export function* unpacked(pieces: Iterable<Buffer>): Generator<Buffer> {
  for (const piece of pieces) {
    for (let at = 0; at < Math.min(HEADS, piece.length); at++) {
      for (const open of OPENERS) {
        let out: Buffer;
        try {
          out = open(piece.subarray(at));
        } catch {
          // It is not of this kind.
          continue;
        }
        if (out.length >= 8) yield out;
      }
    }
  }
}

/** The names of what is found in these bytes, each with the form in which it stands there. */
export function found(where: readonly Buffer[], sought: Sought): string[] {
  const forms = Object.entries(sought).flatMap(([name, what]) =>
    formsOf(what).map(([form, bytes]) => ({ name: `${name}, ${form}`, bytes })),
  );
  const hits = forms.filter(({ bytes }) => where.some((w) => w.includes(bytes)));
  return hits.map(({ name }) => name);
}

/** How small these bytes get when they are compressed, as a part of their size. What is sealed stays as large as it is. */
export { deflateRawSync as packed } from 'node:zlib';

// The first packets of QUIC (RFC 9001, section 5.2). Their key follows from what stands in them in the clear, so whoever
// carries them can read them.

const SALT = Buffer.from('38762cf7f55934b34d179ae6a4c80cadccbb7f0a', 'hex');
const TAG = 16;

function expand(secret: Buffer, label: string, length: number): Buffer {
  const name = Buffer.from(`tls13 ${label}`);
  const info = Buffer.concat([Buffer.from([0, length, name.length]), name, Buffer.from([0, 1])]);
  return createHmac('sha256', secret).update(info).digest().subarray(0, length);
}

export interface FirstKeys {
  key: Buffer;
  iv: Buffer;
  hp: Buffer;
}

export function firstKeys(connection: Buffer, side: 'client' | 'server'): FirstKeys {
  const secret = expand(createHmac('sha256', SALT).update(connection).digest(), `${side} in`, 32);
  return {
    key: expand(secret, 'quic key', 16),
    iv: expand(secret, 'quic iv', 12),
    hp: expand(secret, 'quic hp', 16),
  };
}

/** A number of QUIC, whose first two bits say how long it is, and where the next thing begins. */
function numberAt(b: Buffer, at: number): [number, number] {
  const size = 1 << ((b[at] ?? 0) >> 6);
  let value = (b[at] ?? 0) & 0x3f;
  for (let i = 1; i < size; i++) value = value * 256 + (b[at + i] ?? 0);
  return [value, at + size];
}

interface First {
  packet: Buffer;
  /** Where the number of the packet begins, behind which all is sealed. */
  head: number;
  to: Buffer;
}

/** The first packets in one datagram, which can hold several packets. */
function* firstsIn(datagram: Buffer): Generator<First> {
  let rest = datagram;
  while (rest.length > 7 && ((rest[0] ?? 0) & 0x80) !== 0 && rest.readUInt32BE(1) === 1) {
    const isFirst = ((rest[0] ?? 0) & 0x30) === 0;
    let at = 5;
    const to = rest.subarray(at + 1, at + 1 + (rest[at] ?? 0));
    at += 1 + to.length;
    at += 1 + (rest[at] ?? 0);
    if (isFirst) {
      const [token, next] = numberAt(rest, at);
      at = next + token;
    }
    const [length, head] = numberAt(rest, at);
    if (head + length > rest.length) return;
    if (isFirst) yield { packet: rest.subarray(0, head + length), head, to };
    rest = rest.subarray(head + length);
  }
}

function opened({ packet, head }: First, k: FirstKeys): Buffer | null {
  const plain = Buffer.from(packet);
  const sample = plain.subarray(head + 4, head + 20);
  if (sample.length < 16) return null;
  const mask = createCipheriv('aes-128-ecb', k.hp, null).update(sample);
  plain[0] = (plain[0] ?? 0) ^ ((mask[0] ?? 0) & 0x0f);
  const size = ((plain[0] ?? 0) & 3) + 1;
  const nonce = Buffer.from(k.iv);
  for (let i = 0; i < size; i++) {
    const byte = (plain[head + i] ?? 0) ^ (mask[1 + i] ?? 0);
    plain[head + i] = byte;
    const at = nonce.length - size + i;
    nonce[at] = (nonce[at] ?? 0) ^ byte;
  }
  const open = createDecipheriv('aes-128-gcm', k.key, nonce);
  open.setAAD(plain.subarray(0, head + size));
  open.setAuthTag(plain.subarray(-TAG));
  try {
    return Buffer.concat([open.update(plain.subarray(head + size, -TAG)), open.final()]);
  } catch {
    // Another key.
    return null;
  }
}

/** The words of the handshake in one opened packet, with the place of each. */
function* words(frames: Buffer): Generator<{ at: number; bytes: Buffer }> {
  let at = 0;
  while (at < frames.length) {
    const kind = frames[at];
    if (kind === 0 || kind === 1) at += 1;
    else if (kind === 2 || kind === 3) {
      let count: number;
      [, at] = numberAt(frames, at + 1);
      [, at] = numberAt(frames, at);
      [count, at] = numberAt(frames, at);
      for (let i = 0; i < 1 + count * 2 + (kind === 3 ? 3 : 0); i++) [, at] = numberAt(frames, at);
    } else if (kind === 6) {
      let [offset, length] = [0, 0];
      [offset, at] = numberAt(frames, at + 1);
      [length, at] = numberAt(frames, at);
      yield { at: offset, bytes: frames.subarray(at, at + length) };
      at += length;
    } else return;
  }
}

/** What whoever carries these datagrams can read of the handshakes in them, put together in its order. */
export function readableHandshakes(datagrams: Iterable<Buffer>): Buffer[] {
  const known = new Map<string, { client: FirstKeys; server: FirstKeys }>();
  const said = new Map<string, Map<number, Buffer>>();
  for (const first of [...datagrams].flatMap((d) => [...firstsIn(d)])) {
    const id = first.to.toString('hex');
    if (!known.has(id))
      known.set(id, { client: firstKeys(first.to, 'client'), server: firstKeys(first.to, 'server') });
    for (const [connection, keys] of known) {
      const side = (['client', 'server'] as const).find((s) => opened(first, keys[s]) !== null);
      if (side === undefined) continue;
      const name = `${connection} ${side}`;
      const parts = said.get(name) ?? new Map<number, Buffer>();
      said.set(name, parts);
      for (const w of words(opened(first, keys[side]) ?? Buffer.alloc(0))) parts.set(w.at, w.bytes);
      break;
    }
  }
  return [...said.values()].map((parts) =>
    Buffer.concat([...parts].sort(([a], [b]) => a - b).map(([, bytes]) => bytes)),
  );
}

/** The runs of plain characters in these bytes. */
export const plainWords = (bytes: Buffer): string[] => bytes.toString('latin1').match(/[ -~]{6,}/g) ?? [];
