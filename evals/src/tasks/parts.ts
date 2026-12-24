import { Package } from '../../../daemon/src/documents/package.ts';

/** The parts of a workbook or a document, unpacked, in their order. */
export async function partsOf(bytes: Buffer): Promise<Map<string, string>> {
  const p = await Package.open(bytes);
  const out = new Map<string, string>();
  for (const name of p.names) out.set(name, Buffer.concat(await Array.fromAsync(p.stream(name))).toString());
  return out;
}
/** The names of the parts that differ, with those that came or went. */
export async function changedParts(old: Buffer, next: Buffer): Promise<string[]> {
  const [was, now] = [await partsOf(old), await partsOf(next)];
  return [...new Set([...was.keys(), ...now.keys()])].filter((n) => was.get(n) !== now.get(n));
}
