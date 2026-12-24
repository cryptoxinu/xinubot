import { inflateSync, unzipSync } from 'node:zlib';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * The ways in which a value can lie somewhere: as it is, without its signs, escaped, and in the usual codings. Base64
 * looks different by where in a longer text the value began, so its middle stands here for all three places.
 */
export function spellings(value: string): string[] {
  const bare = value.replaceAll(/[\s-]/g, '');
  const all = [value, value.toLowerCase(), bare, bare.toLowerCase()];
  const out = all.flatMap((v) => {
    const bytes = Buffer.from(v);
    const coded = [0, 1, 2].flatMap((shift) => {
      const text = Buffer.concat([Buffer.alloc(shift), bytes]).toString('base64');
      // Only the groups that nothing but the value makes.
      const middle = text.slice(shift === 0 ? 0 : 4, Math.floor((shift + bytes.length) / 3) * 4);
      return [middle, middle.replaceAll('+', '-').replaceAll('/', '_')];
    });
    return [
      ...[
        v,
        JSON.stringify(v).slice(1, -1),
        encodeURIComponent(v),
        encodeURIComponent(v).replaceAll('%20', '+'),
      ],
      ...[bytes.toString('hex'), bytes.toString('hex').toUpperCase(), ...coded],
      Buffer.from(v, 'utf16le').toString('latin1'),
    ];
  });
  return [...new Set(out)].filter((s) => s.length >= 6);
}

/** Every file below a folder by its path, as it is and, where it is packed as git and zip do it, unpacked. */
export function filesIn(root: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  for (const f of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!f.isFile()) continue;
    const path = join(f.parentPath, f.name);
    const bytes = readFileSync(path);
    const name = relative(root, path);
    out.set(name, bytes);
    for (const unpack of [inflateSync, unzipSync]) {
      try {
        out.set(`${name}, unpacked`, unpack(bytes));
      } catch {
        // Not packed.
      }
    }
  }
  return out;
}

/** Where a value lies, as `place: spelling`. */
export function finds(value: string, places: ReadonlyMap<string, Buffer | string>): string[] {
  const looked = [...places].map(([name, p]) => [name, typeof p === 'string' ? Buffer.from(p) : p] as const);
  return spellings(value).flatMap((s) => {
    const needle = Buffer.from(s, 'latin1');
    return looked.filter(([, p]) => p.includes(needle)).map(([name]) => `${name}: ${s}`);
  });
}
