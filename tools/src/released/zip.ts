import { inflateRawSync } from 'node:zlib';

const [LOCAL, RECORD, END] = [0x04034b50, 0x02014b50, 'PK\x05\x06'];
const [STORED, DEFLATED] = [0, 8];

/**
 * What a zip holds, as every Office file is one: its members, and the list of them with their names. Null for what is none,
 * or for one of which not every member can be unpacked. It is for our own files, so it knows neither the wide form nor locks.
 */
export function membersOf(b: Buffer): { list: Buffer; members: Buffer[] } | null {
  if (b.length < 4 || b.readUInt32LE(0) !== LOCAL) return null;
  const end = b.lastIndexOf(END);
  if (end < 0) return null;
  try {
    const first = b.readUInt32LE(end + 16);
    const members: Buffer[] = [];
    let at = first;
    for (let left = b.readUInt16LE(end + 10); left > 0; left--) {
      if (b.readUInt32LE(at) !== RECORD) return null;
      const [method, packed, from] = [
        b.readUInt16LE(at + 10),
        b.readUInt32LE(at + 20),
        b.readUInt32LE(at + 42),
      ];
      if (method !== STORED && method !== DEFLATED) return null;
      const start = from + 30 + b.readUInt16LE(from + 26) + b.readUInt16LE(from + 28);
      const content = b.subarray(start, start + packed);
      members.push(method === STORED ? content : inflateRawSync(content));
      at += 46 + [28, 30, 32].reduce((sum, o) => sum + b.readUInt16LE(at + o), 0);
    }
    return { list: b.subarray(first), members };
  } catch {
    // It is cut off, or a member is not what the list says.
    return null;
  }
}
