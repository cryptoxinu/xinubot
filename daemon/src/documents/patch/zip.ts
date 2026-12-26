import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';
import { DocFault, LIMITS, broken, tooLarge } from '../limits.ts';

/** The writer's own look at a package. The verifier unpacks with `Package` and shares nothing with this file. */
export interface Member {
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
  members: Member[];
  tail: Buffer;
}

const MB = 1024 * 1024;
const [LOCAL, RECORD, END] = [0x04034b50, 0x02014b50, 0x06054b50];
const HAS_DESCRIPTOR = 8;
const wide = (): DocFault =>
  new DocFault(
    'unsupported',
    'the file is packed in the wide form for very large files, so it is not changed here',
  );

export function readZip(bytes: Buffer): Zip {
  let end = bytes.length - 22;
  while (end >= 0 && bytes.readUInt32LE(end) !== END) end--;
  if (end < 0) throw broken('it is no whole package');
  const count = bytes.readUInt16LE(end + 10);
  const first = bytes.readUInt32LE(end + 16);
  if (count === 0xffff || first === 0xffffffff) throw wide();
  if (count > LIMITS.parts) throw tooLarge(`the file has ${count} parts, more than ${LIMITS.parts}`);
  const members: Member[] = [];
  let total = 0;
  for (let at = first, i = 0; i < count; i++) {
    if (at + 46 > end || bytes.readUInt32LE(at) !== RECORD) throw broken('its directory is cut off');
    const label = bytes.readUInt16LE(at + 28);
    const length = 46 + label + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
    const [start, packed, size] = [42, 20, 24].map((o) => bytes.readUInt32LE(at + o)) as [
      number,
      number,
      number,
    ];
    if ([start, packed, size].includes(0xffffffff)) throw wide();
    if (start + 30 > first || bytes.readUInt32LE(start) !== LOCAL)
      throw broken('a part is not where it should be');
    total += size;
    if (total > LIMITS.editBytes)
      throw tooLarge(
        `the file unpacks to more than ${LIMITS.editBytes / MB} MB. It can be read, but it is too large to be changed here`,
      );
    members.push({
      ...{ name: bytes.toString('utf8', at + 46, at + 46 + label), method: bytes.readUInt16LE(at + 10) },
      ...{ crc: bytes.readUInt32LE(at + 16), packed, size, start, end: 0 },
      data: start + 30 + bytes.readUInt16LE(start + 26) + bytes.readUInt16LE(start + 28),
      record: bytes.subarray(at, at + length),
    });
    at += length;
  }
  // A member reaches to the next one, so that a data descriptor stays with it.
  const order = [...members].sort((a, b) => a.start - b.start);
  if (order[0] !== undefined && order[0].start !== 0) throw broken('something stands before its first part');
  order.forEach((m, i) => {
    m.end = order[i + 1]?.start ?? first;
    if (m.data + m.packed > m.end) throw broken('two parts overlap');
  });
  return { bytes, members, tail: bytes.subarray(end) };
}

export function unpack(zip: Zip, m: Member): Buffer {
  const raw = zip.bytes.subarray(m.data, m.data + m.packed);
  const room = Math.max(1, m.size);
  let out: Buffer;
  try {
    // One chunk of the stated size: the default gathers small ones and holds the part twice.
    out =
      m.method === 0
        ? raw
        : inflateRawSync(raw, { maxOutputLength: room, chunkSize: Math.max(64, room + 1) });
  } catch {
    throw broken(`${m.name} cannot be unpacked`);
  }
  if (out.length !== m.size || crc32(out) !== m.crc) throw broken(`${m.name} is not whole`);
  return out;
}

/**
 * The same package with some parts replaced, and without those that are `gone`. Every other member is copied as it lies,
 * its packed bytes included.
 */
export function replaceParts(
  zip: Zip,
  parts: ReadonlyMap<string, Buffer>,
  gone: ReadonlySet<string> = new Set(),
): Buffer {
  const members = zip.members.filter((m) => !gone.has(m.name));
  const out: Buffer[] = [];
  const now = new Map<Member, { at: number; crc: number; packed: number; size: number }>();
  let at = 0;
  for (const m of members.toSorted((a, b) => a.start - b.start)) {
    const next = parts.get(m.name);
    if (next === undefined) {
      now.set(m, { at, crc: m.crc, packed: m.packed, size: m.size });
      out.push(zip.bytes.subarray(m.start, m.end));
      at += m.end - m.start;
      continue;
    }
    const body = m.method === 0 ? next : deflateRawSync(next, { level: 6 });
    const label = zip.bytes.readUInt16LE(m.start + 26);
    const head = Buffer.from(zip.bytes.subarray(m.start, m.start + 30 + label));
    // Without a descriptor behind it: the sizes stand in the header.
    head.writeUInt16LE(head.readUInt16LE(6) & ~HAS_DESCRIPTOR, 6);
    head.writeUInt32LE(crc32(next), 14);
    head.writeUInt32LE(body.length, 18);
    head.writeUInt32LE(next.length, 22);
    head.writeUInt16LE(0, 28);
    now.set(m, { at, crc: crc32(next), packed: body.length, size: next.length });
    out.push(head, body);
    at += head.length + body.length;
  }
  const directory = at;
  for (const m of members) {
    const n = now.get(m) ?? { at: 0, crc: 0, packed: 0, size: 0 };
    const record = Buffer.from(m.record);
    if (parts.has(m.name)) record.writeUInt16LE(record.readUInt16LE(8) & ~HAS_DESCRIPTOR, 8);
    record.writeUInt32LE(n.crc, 16);
    record.writeUInt32LE(n.packed, 20);
    record.writeUInt32LE(n.size, 24);
    record.writeUInt32LE(n.at, 42);
    out.push(record);
    at += record.length;
  }
  const tail = Buffer.from(zip.tail);
  tail.writeUInt16LE(members.length, 8);
  tail.writeUInt16LE(members.length, 10);
  tail.writeUInt32LE(at - directory, 12);
  tail.writeUInt32LE(directory, 16);
  out.push(tail);
  return Buffer.concat(out);
}

/** A new package. The time of every member is fixed, so that the same parts give the same bytes. */
export function writeZip(parts: readonly (readonly [name: string, content: string | Buffer])[]): Buffer {
  const out: Buffer[] = [];
  const records: Buffer[] = [];
  let at = 0;
  for (const [name, content] of parts) {
    const data = typeof content === 'string' ? Buffer.from(content) : content;
    const body = deflateRawSync(data, { level: 6 });
    const label = Buffer.from(name);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(LOCAL, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(8, 8);
    head.writeUInt16LE(0x21, 12); // 1980-01-01
    head.writeUInt32LE(crc32(data), 14);
    head.writeUInt32LE(body.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(label.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(RECORD, 0);
    record.writeUInt16LE(20, 4);
    head.copy(record, 6, 4, 30);
    record.writeUInt32LE(at, 42);
    records.push(record, label);
    out.push(head, label, body);
    at += head.length + label.length + body.length;
  }
  const directory = Buffer.concat(records);
  const tail = Buffer.alloc(22);
  tail.writeUInt32LE(END, 0);
  tail.writeUInt16LE(parts.length, 8);
  tail.writeUInt16LE(parts.length, 10);
  tail.writeUInt32LE(directory.length, 12);
  tail.writeUInt32LE(at, 16);
  return Buffer.concat([...out, directory, tail]);
}

/** One place in a part that is written anew: offsets in its bytes. */
export interface Span<K extends string = string> {
  from: number;
  to: number;
  /** One character for each byte. */
  text: string;
  kind: K;
}
/** `was` and `now` are byte offsets in the part before and after. Everything outside them is equal. */
export interface ChangedSpan<K extends string = string> {
  part: string;
  was: [number, number];
  now: [number, number];
  kind: K;
}

/** Writes the spans into a part, piece by piece into one buffer: a large part is not held a third time. */
export function writeSpans<K extends string>(
  part: string,
  text: string,
  spans: readonly Span<K>[],
): { bytes: Buffer; manifest: ChangedSpan<K>[] } {
  const manifest: ChangedSpan<K>[] = [];
  const out = Buffer.allocUnsafe(spans.reduce((n, x) => n + x.text.length - (x.to - x.from), text.length));
  let [at, size] = [0, 0];
  for (const x of [...spans].sort((a, b) => a.from - b.from)) {
    if (x.from < at) throw new DocFault('invalid_argument', 'one place is named twice');
    size += out.write(text.slice(at, x.from), size, 'latin1');
    manifest.push({ part, was: [x.from, x.to], now: [size, size + x.text.length], kind: x.kind });
    size += out.write(x.text, size, 'latin1');
    at = x.to;
  }
  out.write(text.slice(at), size, 'latin1');
  return { bytes: out, manifest };
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export const plain = (xml: string): string =>
  xml.replaceAll(
    /&(?:#x([0-9a-fA-F]{1,6})|#(\d{1,7})|(\w+));/g,
    (all, hex?: string, dec?: string, name?: string) => {
      if (name !== undefined) return ENTITIES[name] ?? all;
      const code = hex === undefined ? Number(dec) : parseInt(hex, 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : all;
    },
  );
export const escaped = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
/** Text is scanned one character a byte, so that an offset in it is an offset in the file. */
export const utf8 = (bytes: string): string => Buffer.from(bytes, 'latin1').toString('utf8');
export const bytesOf = (text: string): string => Buffer.from(text, 'utf8').toString('latin1');

const patterns = new Map<string, RegExp>();
/** The raw value of an attribute in a tag, by a name that may be a pattern. */
export function attribute(tag: string, name: string): string | undefined {
  let pattern = patterns.get(name);
  if (pattern === undefined)
    patterns.set(name, (pattern = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`)));
  const m = pattern.exec(tag);
  return m?.[1] ?? m?.[2];
}

export interface Link {
  id: string;
  /** The last word of its type. */
  type: string;
  part: string;
}
const typeOf = (relation: string): string => attribute(relation, 'Type')?.replace(/^.*\//, '') ?? '';
/** The parts of a package by their name, as text, with the relations between them. */
export class Parts {
  readonly zip: Zip;
  readonly #members: Map<string, Member>;
  constructor(bytes: Buffer) {
    this.zip = readZip(bytes);
    this.#members = new Map(this.zip.members.map((m) => [m.name, m]));
  }
  get names(): string[] {
    return this.zip.members.map((m) => m.name);
  }
  text(name: string): string {
    const m = this.#members.get(name);
    if (m === undefined) throw broken(`the part ${name} is missing`);
    return unpack(this.zip, m).toString('latin1');
  }
  /** The attributes of each relation in one part that holds them. */
  #relations(file: string): string[] {
    return [...this.text(file).matchAll(/<(?:\w+:)?Relationship\s([^>]*)>/g)].map(([, a = '']) => a);
  }
  /** Every relation that leads out of the package, with its address as the file writes it. */
  get outside(): { type: string; target: string }[] {
    return this.names
      .filter((n) => /(?:^|\/)_rels\/[^/]*\.rels$/i.test(n))
      .flatMap((n) => this.#relations(n))
      .filter((a) => attribute(a, 'TargetMode') === 'External')
      .map((a) => ({ type: typeOf(a), target: attribute(a, 'Target') ?? '' }));
  }
  /** The relations of a part inside the package; of the package itself for an empty name. */
  links(name: string): Link[] {
    const file = name.replace(/([^/]*)$/, '_rels/$1.rels');
    if (!this.#members.has(file)) return [];
    return this.#relations(file).flatMap((a) => {
      if (attribute(a, 'TargetMode') === 'External') return [];
      const target = plain(utf8(attribute(a, 'Target') ?? ''));
      return [
        {
          id: attribute(a, 'Id') ?? '',
          type: typeOf(a),
          part: decodeURI(new URL(target, `file:///${name}`).pathname).slice(1),
        },
      ];
    });
  }
}
