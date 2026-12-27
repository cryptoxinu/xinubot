import { closeSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import type { XinuError } from '../../errors.ts';
import { type GitObject, MAX_OBJECT_BYTES, type ObjectType, damaged } from './objects.ts';

/** The kinds of entry in a pack, by their number. The last two are differences to another object. */
export const PACK_TYPES: Readonly<Record<number, ObjectType>> = {
  ...{ 1: 'commit', 2: 'tree', 3: 'blob', 4: 'tag' },
};
const OFFSET_DELTA = 6;
const REF_DELTA = 7;
const MAX_CHAIN = 100;
const INDEX_MAGIC = 0xff744f63;
/** Behind the index: the sums of the pack and of the index itself. */
const TRAILER = 40;

interface Pack {
  path: string;
  index: Buffer;
  count: number;
  /** Where each entry starts, in order, with the end of the last. */
  starts: number[];
}

/** Reads the packs that git makes. We never write one here. */
export class Packs {
  readonly #dir: string;
  #seen = '';
  #packs: Pack[] = [];

  constructor(dir: string) {
    this.#dir = dir;
  }

  has(oid: string): boolean {
    return this.#find(oid) !== null;
  }

  read(oid: string): GitObject | null {
    const at = this.#find(oid);
    return at === null ? null : this.#entry(at.pack, at.offset, 0);
  }

  #find(oid: string): { pack: Pack; offset: number } | null {
    this.#look();
    const name = Buffer.from(oid, 'hex');
    for (const pack of this.#packs) {
      const offset = offsetIn(pack, name);
      if (offset !== null) return { pack, offset };
    }
    return null;
  }

  /** Takes up packs that came or went since the last look. */
  #look(): void {
    let names: string[];
    try {
      names = readdirSync(this.#dir).filter((n) => /^pack-[0-9a-f]+\.idx$/.test(n));
    } catch {
      names = [];
    }
    const seen = names.sort().join(' ');
    if (seen === this.#seen) return;
    this.#packs = names.map((n) => openPack(join(this.#dir, n)));
    this.#seen = seen;
  }

  #entry(pack: Pack, offset: number, depth: number): GitObject {
    if (depth > MAX_CHAIN) throw damaged('a pack of the history');
    const raw = readEntry(pack, offset);
    const head = entryHead(raw);
    const type = PACK_TYPES[head.type];
    if (type !== undefined) return { type, body: unpacked(raw.subarray(head.end), head.size) };
    let base: GitObject | null = null;
    let end = head.end;
    if (head.type === OFFSET_DELTA) {
      let byte = raw[end++] ?? 0;
      let back = byte & 0x7f;
      while (byte & 0x80) {
        byte = raw[end++] ?? 0;
        back = (back + 1) * 128 + (byte & 0x7f);
      }
      if (back <= 0 || back > offset) throw damaged('a pack of the history');
      base = this.#entry(pack, offset - back, depth + 1);
    } else if (head.type === REF_DELTA) {
      const at = this.#find(raw.toString('hex', end, end + 20));
      end += 20;
      if (at !== null) base = this.#entry(at.pack, at.offset, depth + 1);
    }
    if (base === null) throw damaged('a pack of the history');
    return { type: base.type, body: patched(base.body, unpacked(raw.subarray(end), head.size)) };
  }
}

function openPack(indexPath: string): Pack {
  const index = readFileSync(indexPath);
  if (index.readUInt32BE(0) !== INDEX_MAGIC || index.readUInt32BE(4) !== 2)
    throw damaged('the index of a pack');
  const count = index.readUInt32BE(8 + 255 * 4);
  const pack: Pack = { path: indexPath.replace(/\.idx$/, '.pack'), index, count, starts: [] };
  const starts = Array.from({ length: count }, (_, i) => offsetAt(pack, i));
  pack.starts = [...starts, statSync(pack.path).size - TRAILER / 2].sort((a, b) => a - b);
  return pack;
}

const NAMES_AT = 8 + 256 * 4;
function offsetIn(pack: Pack, name: Buffer): number | null {
  const first = name[0] ?? 0;
  let low = first === 0 ? 0 : pack.index.readUInt32BE(8 + (first - 1) * 4);
  let high = pack.index.readUInt32BE(8 + first * 4);
  while (low < high) {
    const middle = (low + high) >> 1;
    const at = NAMES_AT + middle * 20;
    const order = name.compare(pack.index, at, at + 20);
    if (order === 0) return offsetAt(pack, middle);
    if (order < 0) high = middle;
    else low = middle + 1;
  }
  return null;
}
function offsetAt(pack: Pack, n: number): number {
  // Names of 20 bytes, then a check sum of 4 and an offset of 4 for each.
  const small = pack.index.readUInt32BE(NAMES_AT + pack.count * 24 + n * 4);
  if (small < 0x80000000) return small;
  const at = NAMES_AT + pack.count * 28 + (small - 0x80000000) * 8;
  return Number(pack.index.readBigUInt64BE(at));
}

function readEntry(pack: Pack, offset: number): Buffer {
  const next = pack.starts[pack.starts.indexOf(offset) + 1];
  if (next === undefined) throw damaged('a pack of the history');
  const file = openSync(pack.path, 'r');
  try {
    const raw = Buffer.alloc(next - offset);
    if (readSync(file, raw, 0, raw.length, offset) !== raw.length) throw damaged('a pack of the history');
    return raw;
  } finally {
    closeSync(file);
  }
}

export function entryHead(raw: Buffer): { type: number; size: number; end: number } {
  let end = 0;
  let byte = raw[end++] ?? 0;
  const type = (byte >> 4) & 7;
  let size = byte & 15;
  for (let unit = 16; byte & 0x80; unit *= 128) {
    byte = raw[end++] ?? 0;
    size += (byte & 0x7f) * unit;
  }
  return { type, size, end };
}

function unpacked(data: Buffer, size: number): Buffer {
  if (size > MAX_OBJECT_BYTES) throw damaged('a pack of the history');
  try {
    const body = inflateSync(data, { maxOutputLength: Math.max(size, 1) });
    if (body.length === size) return body;
  } catch {
    // Falls through: whatever went wrong, the pack cannot be used.
  }
  throw damaged('a pack of the history');
}

/** Below this many bytes a loop is quicker than a call for each piece. */
const SHORT = 64;
/**
 * Applies a difference: pieces copied from `base`, and pieces that it brings itself. All of it goes into one buffer of the
 * size that the difference says, which is never larger than `most`. As in git, a step brings at least one byte, and none
 * reaches beyond its source or beyond that size, so the work is no more than what comes out.
 */
export function patched(base: Buffer, delta: Buffer, most = MAX_OBJECT_BYTES): Buffer {
  const wrong = (): XinuError => damaged('a pack of the history');
  let at = 0;
  const next = (): number => {
    const byte = delta[at++];
    if (byte === undefined) throw wrong();
    return byte;
  };
  const size = (): number => {
    let [byte, n, unit] = [next(), 0, 1];
    for (; ; byte = next(), unit *= 128) {
      n += (byte & 0x7f) * unit;
      if (!(byte & 0x80)) return n;
    }
  };
  if (size() !== base.length) throw wrong();
  const length = size();
  if (length > most) throw wrong();
  const body = Buffer.allocUnsafeSlow(length);
  let to = 0;
  const put = (source: Buffer, from: number, count: number): void => {
    if (count === 0 || from + count > source.length) throw wrong();
    if (count > length - to) throw wrong();
    if (count > SHORT) source.copy(body, to, from, from + count);
    else for (let i = 0; i < count; i++) body[to + i] = source[from + i] ?? 0;
    to += count;
  };
  while (at < delta.length) {
    const code = next();
    if (code & 0x80) {
      let [from, count] = [0, 0];
      for (let i = 0; i < 4; i++) if (code & (1 << i)) from += next() * 256 ** i;
      for (let i = 0; i < 3; i++) if (code & (16 << i)) count += next() * 256 ** i;
      put(base, from, count === 0 ? 0x10000 : count);
    } else {
      put(delta, at, code);
      at += code;
    }
  }
  if (to < length) throw wrong();
  return body;
}
