import { posix } from 'node:path';
import { crc32, createInflateRaw } from 'node:zlib';
import { DocFault, LIMITS, broken, tooLarge } from './limits.ts';
import { type XmlReader, readXml } from './xml.ts';

interface Entry {
  name: string;
  method: number;
  crc: number;
  packed: number;
  size: number;
  start: number;
  data: number;
}

export interface Relation {
  id: string;
  /** The last word of its type: `worksheet`, `comments`. */
  type: string;
  /** The part it leads to; for one outside the package, null. It is never followed. */
  part: string | null;
}

const [LOCAL, RECORD, END, END64, LOCATOR] = [0x04034b50, 0x02014b50, 0x06054b50, 0x06064b50, 0x07064b50];
const FULL = 0xffffffff;
const MB = 1024 * 1024;

const locked = (): DocFault =>
  new DocFault('unsupported', 'the file is protected with a password. Ask for a copy saved without one');

/** The name under which two parts are the same one. */
const keyOf = (name: string): string =>
  name.replaceAll('\\', '/').replace(/^\/+/, '').normalize('NFC').toLowerCase();

/** The place of the last record, whose comment ends with the file. */
function endOf(bytes: Buffer): number {
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at--)
    if (bytes.readUInt32LE(at) === END && at + 22 + bytes.readUInt16LE(at + 20) === bytes.length) return at;
  throw broken('it is no whole package');
}

/** What did not fit in 32 bits stands in a field of its own, in this order: size, packed size, place. */
function wide(extra: Buffer, values: number[]): number[] {
  if (!values.includes(FULL)) return values;
  for (let at = 0; at + 4 <= extra.length;) {
    const [id, length] = [extra.readUInt16LE(at), extra.readUInt16LE(at + 2)];
    if (id === 1) {
      let next = at + 4;
      return values.map((v) => {
        if (v !== FULL) return v;
        next += 8;
        if (next > at + 4 + length || next > extra.length) throw broken('its directory is cut off');
        return Number(extra.readBigUInt64LE(next - 8));
      });
    }
    at += 4 + length;
  }
  throw broken('its directory is cut off');
}

function directory(bytes: Buffer): { first: number; count: number; end: number } {
  const end = endOf(bytes);
  const [count, first] = [bytes.readUInt16LE(end + 10), bytes.readUInt32LE(end + 16)];
  if (count !== 0xffff && first !== FULL) return { count, first, end };
  if (end < 20 || bytes.readUInt32LE(end - 20) !== LOCATOR) throw broken('its directory is cut off');
  const at = Number(bytes.readBigUInt64LE(end - 12));
  if (at + 56 > end || bytes.readUInt32LE(at) !== END64) throw broken('its directory is cut off');
  return {
    count: Number(bytes.readBigUInt64LE(at + 32)),
    first: Number(bytes.readBigUInt64LE(at + 48)),
    end: at,
  };
}

/** Reads the list of parts. Every limit is checked here, before a part is unpacked. */
function entriesOf(bytes: Buffer): Entry[] {
  const { first, count, end } = directory(bytes);
  if (count > LIMITS.parts) throw tooLarge(`the file has ${count} parts, more than ${LIMITS.parts}`);
  const entries: Entry[] = [];
  let total = 0;
  for (let at = first, i = 0; i < count; i++) {
    if (at + 46 > end || bytes.readUInt32LE(at) !== RECORD) throw broken('its directory is cut off');
    const [flags, method] = [bytes.readUInt16LE(at + 8), bytes.readUInt16LE(at + 10)];
    const [n, x, c] = [28, 30, 32].map((o) => bytes.readUInt16LE(at + o)) as [number, number, number];
    const name = bytes.toString('utf8', at + 46, at + 46 + n);
    const [size = 0, packed = 0, start = 0] = wide(
      bytes.subarray(at + 46 + n, at + 46 + n + x),
      [24, 20, 42].map((o) => bytes.readUInt32LE(at + o)),
    );
    if ((flags & 1) !== 0) throw locked();
    if (method !== 0 && method !== 8) throw broken('a part is packed in an unknown way');
    if (start + 30 > first || bytes.readUInt32LE(start) !== LOCAL)
      throw broken('a part is not where it should be');
    const label = bytes.readUInt16LE(start + 26);
    if (!bytes.subarray(start + 30, start + 30 + label).equals(bytes.subarray(at + 46, at + 46 + n)))
      throw broken('a part has two names');
    total += size;
    if (total > LIMITS.unpackedBytes)
      throw tooLarge(`the file unpacks to more than ${LIMITS.unpackedBytes / MB} MB`);
    // From 1 MB up: a short part of blanks is no bomb.
    if (size > MB && size > packed * LIMITS.ratio)
      throw tooLarge(`a part unpacks to more than ${LIMITS.ratio} times its size`);
    const data = start + 30 + label + bytes.readUInt16LE(start + 28);
    entries.push({ name, method, crc: bytes.readUInt32LE(at + 16), packed, size, start, data });
    at += 46 + n + x + c;
  }
  const order = [...entries].sort((a, b) => a.start - b.start);
  order.forEach((e, i) => {
    if (e.data + e.packed > (order[i + 1]?.start ?? first)) throw broken('two parts overlap');
  });
  return entries;
}

/** Where a relation leads, seen from the part that holds it. Null for a place inside the same part. */
function resolve(from: string, target: string): string | null {
  let path: string;
  try {
    path = decodeURIComponent(target.replaceAll('\\', '/').split('#')[0] ?? '');
  } catch {
    throw broken('a relation has no sound address');
  }
  if (path === '') return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith('//'))
    throw broken('a relation leaves the package');
  const joined = path.startsWith('/') ? path.slice(1) : posix.join(posix.dirname(from), path);
  const place = posix.normalize(joined);
  // LibreOffice writes `../customXml/item1.xml` in the package's own list, which has nothing above it.
  const isOwnList = !path.startsWith('/') && posix.dirname(from) === '.';
  const whole = isOwnList ? place.replace(/^\.\.\/(?!\.\.(?:\/|$))/, '') : place;
  if (whole === '..' || whole.startsWith('../') || whole.startsWith('/'))
    throw broken('a relation leaves the package');
  return whole;
}

/** An Office file: parts in a package, and the relations between them. */
export class Package {
  readonly #bytes: Buffer;
  readonly #entries = new Map<string, Entry>();
  readonly #relations = new Map<string, Relation[]>();
  #unpacked = 0;

  private constructor(bytes: Buffer) {
    this.#bytes = bytes;
    for (const e of entriesOf(bytes)) {
      const key = keyOf(e.name);
      if (key.split('/').includes('..')) throw broken('a part has a name outside the package');
      if (this.#entries.has(key)) throw broken('two parts have one name');
      this.#entries.set(key, e);
    }
  }

  /** All relations are checked at once, also of parts that nobody will read. */
  static async open(bytes: Buffer): Promise<Package> {
    const p = new Package(bytes);
    for (const [key, e] of p.#entries)
      if (key.endsWith('.rels')) p.#relations.set(key, await p.#readRelations(e.name));
    return p;
  }

  get names(): string[] {
    return [...this.#entries.values()].map((e) => e.name.replace(/^\/+/, ''));
  }
  has(name: string): boolean {
    return this.#entries.has(keyOf(name));
  }

  async #readRelations(name: string): Promise<Relation[]> {
    const from = posix.join(posix.dirname(posix.dirname(name)), posix.basename(name, '.rels'));
    const all: Relation[] = [];
    await this.xml(name, {
      open: (tag, a) => {
        if (tag !== 'Relationship') return;
        const type = (a['Type'] ?? '').split('/').at(-1) ?? '';
        const part = a['TargetMode'] === 'External' ? null : resolve(from, a['Target'] ?? '');
        all.push({ id: a['Id'] ?? '', type, part });
      },
    });
    return all;
  }

  /** The relations of a part; of the package itself without a name. */
  relations(part = ''): readonly Relation[] {
    const name = posix.join(posix.dirname(part), '_rels', `${posix.basename(part)}.rels`);
    return this.#relations.get(keyOf(name)) ?? [];
  }
  /** The first part of this kind that a part leads to. */
  related(part: string, type: string): string | null {
    return this.relations(part).find((r) => r.type === type && r.part !== null)?.part ?? null;
  }

  xml(name: string, reader: XmlReader): Promise<void> {
    return readXml(name, this.stream(name), reader);
  }

  /** The bytes as they unpack. What comes out is counted: the size in the directory is only a claim. */
  async *stream(name: string): AsyncGenerator<Buffer> {
    const e = this.#entries.get(keyOf(name));
    if (e === undefined) throw broken(`the part ${name} is missing`);
    const raw = this.#bytes.subarray(e.data, e.data + e.packed);
    let [size, crc] = [0, 0];
    const count = (chunk: Buffer): Buffer => {
      size += chunk.length;
      this.#unpacked += chunk.length;
      if (size > e.size) throw broken(`${e.name} is longer than it says`);
      if (this.#unpacked > LIMITS.unpackedBytes)
        throw tooLarge(`the file unpacks to more than ${LIMITS.unpackedBytes / MB} MB`);
      crc = crc32(chunk, crc);
      return chunk;
    };
    if (e.method === 0) yield count(raw);
    else {
      const unpack = createInflateRaw({ chunkSize: 256 * 1024 });
      unpack.end(raw);
      try {
        for await (const chunk of unpack) yield count(chunk as Buffer);
      } catch (x) {
        throw x instanceof DocFault ? x : broken(`${e.name} cannot be unpacked`);
      } finally {
        unpack.destroy();
      }
    }
    if (size !== e.size || crc !== e.crc) throw broken(`${e.name} is not whole`);
  }
}
