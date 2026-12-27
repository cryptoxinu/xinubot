import { XinuError } from '../errors.ts';
import { foldedName } from '../bots/home-paths.ts';

/**
 * The archive of an export: plain files in the format that every system reads (POSIX, with `pax` records for long names
 * and other letters). Nothing here knows of links, owners or devices, and the reader refuses an archive that has any.
 */
/** Of the inventory and of `data.json`. A reader refuses a later one. */
export const FORMAT = 1;
const BLOCK = 512;
const LONGEST_NAME = 100;
/** What eleven digits of base eight can say. */
const MOST = 0o77777777777;
const LONGEST_PATH = 1024;
const MOST_RECORDS = 64 * 1024;

export interface Part {
  path: string;
  size: number;
  data: Iterable<Uint8Array> | AsyncIterable<Uint8Array>;
}

const isPlain = (text: string): boolean => /^[\x20-\x7e]*$/.test(text);

function header(name: string, size: number, at: number, type: '0' | 'x'): Uint8Array {
  const block = Buffer.alloc(BLOCK);
  const octal = (n: number, width: number): string => `${n.toString(8).padStart(width - 1, '0')}\0`;
  block.write(name, 0, LONGEST_NAME, 'latin1');
  block.write(octal(0o600, 8), 100, 'latin1');
  block.write(octal(0, 8), 108, 'latin1');
  block.write(octal(0, 8), 116, 'latin1');
  block.write(octal(size, 12), 124, 'latin1');
  block.write(octal(Math.floor(at / 1000), 12), 136, 'latin1');
  block.write('        ', 148, 'latin1');
  block.write(type, 156, 'latin1');
  block.write('ustar\0' + '00', 257, 'latin1');
  block.write(`${sumOf(block).toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
  return block;
}
const sumOf = (block: Uint8Array): number => block.reduce((sum, byte) => sum + byte, 0);
const filler = (size: number): Uint8Array => new Uint8Array((BLOCK - (size % BLOCK)) % BLOCK);

/** `17 path=Chats/…\n`, where the number counts the whole line. */
function record(key: string, value: string): Buffer {
  const rest = Buffer.from(` ${key}=${value}\n`);
  let size = rest.length;
  while (String(size).length + rest.length !== size) size = String(size).length + rest.length;
  return Buffer.concat([Buffer.from(String(size)), rest]);
}

function recordsOf(path: string, size: number): { name: string; records: Buffer } {
  const isLong = !isPlain(path) || path.length > LONGEST_NAME;
  const records = Buffer.concat([
    ...(isLong ? [record('path', path)] : []),
    ...(size > MOST ? [record('size', String(size))] : []),
  ]);
  return { name: isLong ? 'file' : path, records };
}

/** The headers, padded records and files, and the two empty blocks at the end. Reads no file bodies. */
export function tarSize(parts: Iterable<Part>): number {
  const entry = (size: number): number => BLOCK + Math.ceil(size / BLOCK) * BLOCK;
  let bytes = 2 * BLOCK;
  for (const { path, size } of parts) {
    const { records } = recordsOf(path, size);
    if (records.length > 0) bytes += entry(records.length);
    bytes += entry(size);
  }
  return bytes;
}

/** Each part is asked for its bytes only when its turn comes. */
export async function* tarOf(
  parts: AsyncIterable<Part> | Iterable<Part>,
  at: number,
): AsyncGenerator<Uint8Array> {
  for await (const { path, size, data } of parts) {
    const { name, records } = recordsOf(path, size);
    if (records.length > 0) {
      yield header('records', records.length, at, 'x');
      yield records;
      yield filler(records.length);
    }
    yield header(name, Math.min(size, MOST), at, '0');
    let sent = 0;
    for await (const chunk of data) {
      sent += chunk.byteLength;
      if (sent > size) break;
      yield chunk;
    }
    // The place of everything behind it depends on it.
    if (sent !== size) throw new XinuError('tool_failed', 'a file changed while it was read');
    yield filler(size);
  }
  yield new Uint8Array(2 * BLOCK);
}

const notOurs = (): never => {
  throw new XinuError('tool_failed', 'this is no export, or it was changed', { reason: 'export_damaged' });
};

/** A path that stays below the folder, and is the same on every disk. */
function checkPath(path: string, seen: Map<string, 'file' | 'folder'>): void {
  if (path === '' || Buffer.byteLength(path) > LONGEST_PATH || /[\p{Cc}\\]/u.test(path)) notOurs();
  const names = path.split('/');
  if (names.some((n) => n === '' || n === '.' || n === '..')) notOurs();
  names.forEach((_, i) => {
    const key = foldedName(names.slice(0, i + 1).join('/'));
    const kind = i === names.length - 1 ? 'file' : 'folder';
    if (seen.get(key) !== undefined && (kind === 'file' || seen.get(key) === 'file')) notOurs();
    seen.set(key, kind);
  });
}

/** Reads an exact number of bytes out of a stream. */
class Source {
  readonly #from: AsyncIterator<Uint8Array, unknown>;
  #rest: Buffer = Buffer.alloc(0);
  constructor(from: AsyncIterable<Uint8Array>) {
    this.#from = from[Symbol.asyncIterator]();
  }
  /** At most so many bytes; none at the end. */
  async some(most: number): Promise<Buffer> {
    while (this.#rest.length === 0) {
      const { done, value } = await this.#from.next();
      if (done === true) return this.#rest;
      this.#rest = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    }
    const part = this.#rest.subarray(0, most);
    this.#rest = this.#rest.subarray(part.length);
    return part;
  }
  async exactly(size: number): Promise<Buffer> {
    const parts: Buffer[] = [];
    for (let left = size; left > 0;) {
      const part = await this.some(left);
      if (part.length === 0) notOurs();
      parts.push(part);
      left -= part.length;
    }
    return Buffer.concat(parts);
  }
}

const isZero = (block: Uint8Array): boolean => block.every((b) => b === 0);
const textAt = (block: Buffer, at: number, size: number): string => {
  const field = block.subarray(at, at + size);
  const end = field.indexOf(0);
  return field.toString('latin1', 0, end < 0 ? size : end);
};
function numberAt(block: Buffer, at: number, size: number): number {
  const text = textAt(block, at, size).trim();
  return /^[0-7]{1,12}$/.test(text) ? parseInt(text, 8) : notOurs();
}

function recordsIn(bytes: Buffer): Map<string, string> {
  const found = new Map<string, string>();
  for (let at = 0; at < bytes.length;) {
    const space = bytes.indexOf(0x20, at);
    const text = bytes.toString('latin1', at, space < 0 ? at : space);
    const size = /^[1-9][0-9]{0,5}$/.test(text) ? Number(text) : notOurs();
    const line = bytes.subarray(space + 1, at + size);
    const equals = line.indexOf(0x3d);
    if (at + size > bytes.length || line.at(-1) !== 0x0a || equals < 1) notOurs();
    const key = line.toString('utf8', 0, equals);
    if (key !== 'path' && key !== 'size') notOurs();
    found.set(key, line.toString('utf8', equals + 1, line.length - 1));
    at += size;
  }
  return found;
}

/**
 * The files of an archive in their order. The bytes of each must be read before the next is asked for. Everything but
 * plain files with a path below the folder is refused.
 */
export async function* partsIn(from: AsyncIterable<Uint8Array>): AsyncGenerator<Part> {
  const source = new Source(from);
  const seen = new Map<string, 'file' | 'folder'>();
  let told = new Map<string, string>();
  for (;;) {
    const block = await source.exactly(BLOCK);
    if (isZero(block)) {
      if (told.size > 0 || !isZero(await source.exactly(BLOCK))) notOurs();
      // To the very end, for only there the seal says that nothing was cut off.
      for (let rest = await source.some(BLOCK); rest.length > 0; rest = await source.some(BLOCK))
        if (!isZero(rest)) notOurs();
      return;
    }
    const sum = numberAt(block, 148, 8);
    if (sumOf(block) - sumOf(block.subarray(148, 156)) + 8 * 0x20 !== sum) notOurs();
    if (textAt(block, 257, 6) !== 'ustar') notOurs();
    const type = block.toString('latin1', 156, 157);
    const size = told.has('size') ? sizeIn(told.get('size') ?? '') : numberAt(block, 124, 12);
    if (type === 'x') {
      if (told.size > 0 || size > MOST_RECORDS) notOurs();
      told = recordsIn(await source.exactly(size));
      await source.exactly(filler(size).length);
      continue;
    }
    if (type !== '0' || textAt(block, 345, 155) !== '') notOurs();
    const path = told.get('path') ?? textAt(block, 0, LONGEST_NAME);
    told = new Map();
    checkPath(path, seen);
    let left = size;
    async function* data(): AsyncGenerator<Uint8Array> {
      while (left > 0) {
        const part = await source.some(left);
        if (part.length === 0) notOurs();
        left -= part.length;
        yield part;
      }
    }
    yield { path, size, data: data() };
    if (left > 0) throw new Error('a file of the archive was not read');
    if (!isZero(await source.exactly(filler(size).length))) notOurs();
  }
}
const sizeIn = (text: string): number => (/^[0-9]{1,15}$/.test(text) ? Number(text) : notOurs());
