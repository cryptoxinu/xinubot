// The smallest zip reader and writer that E20 needs. The checker (`check.py`) shares nothing with it.
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';

export interface Entry {
  name: string;
  method: number;
  crc: number;
  packed: number;
  size: number;
  /** Where the local header begins, and where the member ends with its data descriptor. */
  start: number;
  end: number;
  data: number;
  /** Its record in the central directory. */
  record: Buffer;
}

export interface Zip {
  bytes: Buffer;
  entries: Entry[];
  tail: Buffer;
}

export class Refused extends Error {}

const refuse = (why: string): never => {
  throw new Refused(why);
};

export const LIMITS = { parts: 2_000, unpacked: 400 * 1024 * 1024, ratio: 200, file: 100 * 1024 * 1024 };

export function readZip(bytes: Buffer): Zip {
  if (bytes.length > LIMITS.file) refuse('too_large: file');
  let eocd = bytes.length - 22;
  while (eocd >= 0 && bytes.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) return refuse('invalid_file: no directory');
  const count = bytes.readUInt16LE(eocd + 10);
  if (count === 0xffff) refuse('unsupported: zip64');
  if (count > LIMITS.parts) refuse('too_large: parts');
  const first = bytes.readUInt32LE(eocd + 16);
  const entries: Entry[] = [];
  const names = new Set<string>();
  let total = 0;
  for (let at = first, i = 0; i < count; i++) {
    if (bytes.readUInt32LE(at) !== 0x02014b50) refuse('invalid_file: directory');
    const flags = bytes.readUInt16LE(at + 8);
    const method = bytes.readUInt16LE(at + 10);
    const nameLength = bytes.readUInt16LE(at + 28);
    const length = 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
    const name = bytes.toString('utf8', at + 46, at + 46 + nameLength);
    const start = bytes.readUInt32LE(at + 42);
    const packed = bytes.readUInt32LE(at + 20);
    const size = bytes.readUInt32LE(at + 24);
    if (flags & 1) refuse('unsupported: password');
    if (method !== 0 && method !== 8) refuse('unsupported: compression');
    if (start === 0xffffffff || packed === 0xffffffff || size === 0xffffffff) refuse('unsupported: zip64');
    if (bytes.readUInt32LE(start) !== 0x04034b50) refuse('invalid_file: header');
    const key = name.normalize('NFC').toLowerCase();
    if (names.has(key)) refuse('invalid_file: two parts of one name');
    names.add(key);
    total += size;
    if (total > LIMITS.unpacked) refuse('too_large: unpacked');
    // A ratio counts from 1 MB up: a short part of blanks is no bomb.
    if (size > 1024 * 1024 && size / Math.max(1, packed) > LIMITS.ratio) refuse('too_large: ratio');
    const data = start + 30 + bytes.readUInt16LE(start + 26) + bytes.readUInt16LE(start + 28);
    entries.push({
      name,
      method,
      crc: bytes.readUInt32LE(at + 16),
      packed,
      size,
      start,
      end: 0,
      data,
      record: bytes.subarray(at, at + length),
    });
    at += length;
  }
  // A member reaches to the next one, so that a data descriptor stays with it.
  const order = [...entries].sort((a, b) => a.start - b.start);
  if (order.length > 0 && order[0]!.start !== 0) refuse('invalid_file: bytes before the first part');
  for (const [i, e] of order.entries()) {
    e.end = order[i + 1]?.start ?? first;
    if (e.data + e.packed > e.end) refuse('invalid_file: overlapping parts');
  }
  return { bytes, entries, tail: bytes.subarray(eocd) };
}

export function unpack(zip: Zip, entry: Entry): Buffer {
  const raw = zip.bytes.subarray(entry.data, entry.data + entry.packed);
  // The stated size is a claim; the limit is on what comes out.
  // One chunk of the stated size: the default gathers small ones and holds the part twice.
  const room = Math.max(1, entry.size);
  const out = entry.method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: room, chunkSize: Math.max(64, room + 1) });
  if (out.length !== entry.size || crc32(out) !== entry.crc) refuse(`invalid_file: ${entry.name}`);
  return out;
}

/** The same package with some parts replaced. Every other member is copied as it lies, compressed bytes included. */
export function replaceParts(zip: Zip, parts: ReadonlyMap<string, Buffer>): Buffer {
  const out: Buffer[] = [];
  const starts = new Map<string, { at: number; crc: number; packed: number; size: number }>();
  let at = 0;
  for (const e of [...zip.entries].sort((a, b) => a.start - b.start)) {
    const next = parts.get(e.name);
    if (next === undefined) {
      starts.set(e.name, { at, crc: e.crc, packed: e.packed, size: e.size });
      out.push(zip.bytes.subarray(e.start, e.end));
      at += e.end - e.start;
      continue;
    }
    const body = e.method === 0 ? next : deflateRawSync(next, { level: 6 });
    const nameLength = zip.bytes.readUInt16LE(e.start + 26);
    const head = Buffer.from(zip.bytes.subarray(e.start, e.start + 30 + nameLength));
    head.writeUInt16LE(head.readUInt16LE(6) & ~8, 6); // no data descriptor: the sizes stand in the header
    head.writeUInt32LE(crc32(next), 14);
    head.writeUInt32LE(body.length, 18);
    head.writeUInt32LE(next.length, 22);
    head.writeUInt16LE(0, 28);
    starts.set(e.name, { at, crc: crc32(next), packed: body.length, size: next.length });
    out.push(head, body);
    at += head.length + body.length;
  }
  const directory = at;
  for (const e of zip.entries) {
    const now = starts.get(e.name)!;
    const record = Buffer.from(e.record);
    if (parts.has(e.name)) record.writeUInt16LE(record.readUInt16LE(8) & ~8, 8);
    record.writeUInt32LE(now.crc, 16);
    record.writeUInt32LE(now.packed, 20);
    record.writeUInt32LE(now.size, 24);
    record.writeUInt32LE(now.at, 42);
    out.push(record);
    at += record.length;
  }
  const tail = Buffer.from(zip.tail);
  tail.writeUInt32LE(at - directory, 12);
  tail.writeUInt32LE(directory, 16);
  out.push(tail);
  return Buffer.concat(out);
}

/** A new package. The time of every member is fixed, so that the same parts give the same bytes. */
export function writeZip(parts: readonly (readonly [string, string | Buffer])[], level = 6): Buffer {
  const out: Buffer[] = [];
  const records: Buffer[] = [];
  let at = 0;
  for (const [name, content] of parts) {
    const data = typeof content === 'string' ? Buffer.from(content) : content;
    const body = deflateRawSync(data, { level });
    const label = Buffer.from(name);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(8, 8);
    head.writeUInt16LE(0x21, 12); // 1980-01-01
    head.writeUInt32LE(crc32(data), 14);
    head.writeUInt32LE(body.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(label.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    head.copy(record, 6, 4, 30);
    record.writeUInt32LE(at, 42);
    records.push(record, label);
    out.push(head, label, body);
    at += head.length + label.length + body.length;
  }
  const directory = Buffer.concat(records);
  const tail = Buffer.alloc(22);
  tail.writeUInt32LE(0x06054b50, 0);
  tail.writeUInt16LE(parts.length, 8);
  tail.writeUInt16LE(parts.length, 10);
  tail.writeUInt32LE(directory.length, 12);
  tail.writeUInt32LE(at, 16);
  return Buffer.concat([...out, directory, tail]);
}
