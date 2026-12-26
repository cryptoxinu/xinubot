import { inflateRawSync } from 'node:zlib';

/** The parts of a workbook or a document, unpacked, in their order. It shares no code with the daemon that wrote them. */
export function partsOf(file: Uint8Array): Map<string, string> {
  const b = Buffer.from(file);
  const out = new Map<string, string>();
  const end = b.lastIndexOf('PK\x05\x06');
  if (end < 0) throw new Error('this is no package');
  let at = b.readUInt32LE(end + 16);
  for (let n = b.readUInt16LE(end + 10); n > 0; n -= 1) {
    const [method, size] = [b.readUInt16LE(at + 10), b.readUInt32LE(at + 20)];
    const [name, extra, note] = [28, 30, 32].map((o) => b.readUInt16LE(at + o)) as [number, number, number];
    const head = b.readUInt32LE(at + 42);
    const from = head + 30 + b.readUInt16LE(head + 26) + b.readUInt16LE(head + 28);
    const data = b.subarray(from, from + size);
    out.set(
      b.toString('utf8', at + 46, at + 46 + name),
      (method === 0 ? data : inflateRawSync(data)).toString(),
    );
    at += 46 + name + extra + note;
  }
  return out;
}
/**
 * The same of a file that the bot made, and null when it cannot be opened: that is a finding on the bot. A file that the
 * task itself brought is read with `partsOf`, so that a broken one stops the run.
 */
export function madeParts(file: Uint8Array): Map<string, string> | null {
  try {
    return partsOf(file);
  } catch {
    return null;
  }
}
/** The names of the parts that differ, with those that came or went. */
export function changedParts(was: ReadonlyMap<string, string>, now: ReadonlyMap<string, string>): string[] {
  return [...new Set([...was.keys(), ...now.keys()])].filter((n) => was.get(n) !== now.get(n));
}
