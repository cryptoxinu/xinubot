import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { deflate, inflateSync } from 'node:zlib';
import { othersFirst } from '../../clock.ts';
import { XinuError } from '../../errors.ts';
import { type GitObject, MAX_OBJECT_BYTES, damaged } from './objects.ts';
import { PACK_TYPES, entryHead } from './packs.ts';

const HEAD_BYTES = 12;
const SUM_BYTES = 20;
const VERSION = 2;
const packed = promisify<Uint8Array, Buffer>(deflate);

/**
 * A pack that git reads too. Every object is whole in it, so that reading one needs no other. A long history takes a
 * while, so each object is packed on another thread, and other work of the daemon has its turn meanwhile.
 */
export async function writePack(
  objects: AsyncIterable<GitObject> | Iterable<GitObject>,
): Promise<Uint8Array> {
  const head = Buffer.alloc(HEAD_BYTES);
  head.write('PACK', 'latin1');
  head.writeUInt32BE(VERSION, 4);
  const parts: Buffer[] = [head];
  let count = 0;
  for await (const { type, body } of objects) {
    count += 1;
    parts.push(sizeOf(type, body.length), await packed(body));
  }
  head.writeUInt32BE(count, 8);
  const sum = createHash('sha1');
  for (const part of parts) sum.update(part);
  return Buffer.concat([...parts, sum.digest()]);
}

function sizeOf(type: GitObject['type'], size: number): Buffer {
  const number = Object.entries(PACK_TYPES).find(([, t]) => t === type)?.[0];
  const bytes: number[] = [];
  let byte = (Number(number) << 4) | (size & 15);
  for (let rest = Math.floor(size / 16); rest > 0; rest = Math.floor(rest / 128)) {
    bytes.push(byte | 0x80);
    byte = rest & 0x7f;
  }
  return Buffer.from([...bytes, byte]);
}

/** The objects of a pack that `writePack` made. */
export async function* readPack(pack: Uint8Array): AsyncGenerator<GitObject> {
  const all = Buffer.from(pack.buffer, pack.byteOffset, pack.byteLength);
  const end = all.length - SUM_BYTES;
  const isWhole =
    end >= HEAD_BYTES &&
    all.toString('latin1', 0, 4) === 'PACK' &&
    all.readUInt32BE(4) === VERSION &&
    createHash('sha1').update(all.subarray(0, end)).digest().equals(all.subarray(end));
  if (!isWhole) throw damaged('the pack');
  let at = HEAD_BYTES;
  const turn = givesWay();
  for (let left = all.readUInt32BE(8); left > 0; left--) {
    const head = entryHead(all.subarray(at, end));
    const type = PACK_TYPES[head.type];
    if (type === undefined) throw new XinuError('unsupported', 'the pack was not made by Xinu Bot');
    at += head.end;
    const { body, used } = inflated(all.subarray(at, end), head.size);
    at += used;
    await turn(used + body.length);
    yield { type, body };
  }
  if (at !== end) throw damaged('the pack');
}

/**
 * What so many bytes can take at most once they are packed, by far: whatever does not shrink grows by an eighth where it is
 * packed worst, and a head, a sum and some empty blocks come on top.
 */
const mostPacked = (size: number): number => size + Math.ceil(size / 4) + 1024;

/**
 * Unpacks what starts here and says how many bytes that took: a pack does not name the packed size. No more than such an
 * object can need is looked at, for a stranger can put millions of blocks without a byte before the one that is stated.
 */
export function inflated(data: Buffer, size: number): { body: Buffer; used: number } {
  if (size > MAX_OBJECT_BYTES) throw damaged('the pack');
  const own = data.subarray(0, mostPacked(size));
  // One buffer, with room for one byte too many, so that a larger one is seen and nothing is put together from pieces.
  const how = { info: true, chunkSize: Math.max(size + 1, LEAST_CHUNK), maxOutputLength: Math.max(size, 1) };
  try {
    const { buffer, engine } = inflateSync(own, how) as unknown as Unpacked;
    if (buffer.length === size) return { body: buffer, used: engine.bytesWritten };
  } catch {
    // Falls through: whatever went wrong, the pack cannot be used.
  }
  throw damaged('the pack');
}
/** What zlib gives back when it is asked for `info`. */
interface Unpacked {
  buffer: Buffer;
  engine: { bytesWritten: number };
}
/** Zlib takes no smaller one. */
const LEAST_CHUNK = 64;

const [TURN_BYTES, EACH_BYTES] = [5_000_000, 10_000];
/**
 * For work on many objects in memory: call it after each with the bytes that it took. Whatever else the daemon has to do
 * gets its turn after so many bytes, and after some hundreds of objects however small they are.
 */
export function givesWay(): (bytes: number) => Promise<void> {
  let since = 0;
  return async (bytes) => {
    since += bytes + EACH_BYTES;
    if (since < TURN_BYTES) return;
    since = 0;
    await othersFirst();
  };
}
