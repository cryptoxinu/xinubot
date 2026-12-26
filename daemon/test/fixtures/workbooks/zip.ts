import { crc32, deflateRawSync } from 'node:zlib';

export type Part = readonly [name: string, content: string | Buffer];

/** What a test can make wrong in a package. */
export interface ZipFaults {
  /** The size that the directory claims for each part. */
  claims?: (name: string, size: number) => number;
  /** Writes the places and sizes in the wide form that large files need. */
  wide?: boolean;
  locked?: boolean;
}

/** A new package. The time of every member is fixed, so that the same parts give the same bytes. */
export function writeZip(parts: readonly Part[], o: ZipFaults & { level?: number } = {}): Buffer {
  const out: Buffer[] = [];
  const records: Buffer[] = [];
  let at = 0;
  for (const [name, content] of parts) {
    const data = typeof content === 'string' ? Buffer.from(content) : content;
    const body = deflateRawSync(data, { level: o.level ?? 6 });
    const label = Buffer.from(name);
    const size = o.claims?.(name, data.length) ?? data.length;
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(o.locked === true ? 1 : 0, 6);
    head.writeUInt16LE(8, 8);
    head.writeUInt16LE(0x21, 12); // 1980-01-01
    head.writeUInt32LE(crc32(data), 14);
    head.writeUInt32LE(body.length, 18);
    head.writeUInt32LE(size, 22);
    head.writeUInt16LE(label.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    head.copy(record, 6, 4, 30);
    record.writeUInt32LE(at, 42);
    const extra = Buffer.alloc(o.wide === true ? 28 : 0);
    if (o.wide === true) {
      for (const place of [20, 24, 42]) record.writeUInt32LE(0xffffffff, place);
      record.writeUInt16LE(extra.length, 30);
      extra.writeUInt16LE(1, 0);
      extra.writeUInt16LE(24, 2);
      [size, body.length, at].forEach((n, i) => extra.writeBigUInt64LE(BigInt(n), 4 + 8 * i));
    }
    records.push(record, label, extra);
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
