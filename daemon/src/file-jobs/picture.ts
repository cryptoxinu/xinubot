import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { inflateRaw } from 'node:zlib';
import type { Area } from '../documents/pdf/words.ts';
import { XinuError } from '../errors.ts';

/** A page as it was drawn: three bytes for each dot, the first row at the top, packed as plain deflate. */
export interface Drawn {
  bytes: Buffer;
  size: readonly [number, number];
}
/** A step that no eye sees, and that a second drawing of the same page may have. */
const STEP = 16;
/** Two pictures of a page are equal while no more of their dots differ. */
const EQUAL = 0.001;
/** Around a place that may differ: a soft edge reaches a little over it. In dots. */
const EDGE = 3;
/** No page that is drawn here has more. A worker that read a hostile file is not believed. */
const MOST_DOTS = 40_000_000;

const unpack = promisify(inflateRaw) as (
  bytes: Buffer,
  options: { maxOutputLength: number },
) => Promise<Buffer>;

/** Whether two pictures show the same page. `apart`: the places that may differ, from 0 to 1 of the page. */
export async function isSame(a: Drawn, b: Drawn, apart: readonly Area[] = []): Promise<boolean> {
  const [wide, high] = a.size;
  if (wide !== b.size[0] || high !== b.size[1]) return false;
  const room = { maxOutputLength: wide * high * 3 + 1 };
  const [x, y] = await Promise.all([unpack(a.bytes, room), unpack(b.bytes, room)]);
  if (x.length !== wide * high * 3 || y.length !== x.length) return false;
  if (x.equals(y)) return true;
  const free = apart.map(([l, t, r, d]) => [
    ...[l * wide - EDGE, t * high - EDGE, r * wide + EDGE, d * high + EDGE],
  ]);
  const isFree = (dot: number): boolean => {
    const [u, v] = [dot % wide, Math.floor(dot / wide)];
    return free.some(([l = 0, t = 0, r = 0, d = 0]) => u >= l && u <= r && v >= t && v <= d);
  };
  const most = Math.floor(wide * high * EQUAL);
  for (let i = 0, count = 0; i < x.length; i += 3) {
    const differs = [0, 1, 2].some((k) => Math.abs((x[i + k] ?? 0) - (y[i + k] ?? 0)) > STEP);
    if (differs && !isFree(i / 3) && ++count > most) return false;
  }
  return true;
}

/** What a step has drawn, in the order in which it was asked for. */
export async function drawnIn(folder: string, count: number): Promise<Drawn[]> {
  const sizes = JSON.parse(await readFile(join(folder, 'sizes.json'), 'utf8')) as [number, number][];
  const isOne = (s: unknown): boolean =>
    Array.isArray(s) &&
    s.length === 2 &&
    s.every((n) => Number.isInteger(n) && n > 0) &&
    s[0] * s[1] <= MOST_DOTS;
  if (!Array.isArray(sizes) || sizes.length !== count || !sizes.every(isOne))
    throw new XinuError('tool_failed', 'the pictures of the pages have another form');
  return Promise.all(
    sizes.map(async (size, i) => ({ size, bytes: await readFile(join(folder, `p-${i + 1}.raw`)) })),
  );
}

/** Width and height of a PNG by its first part. Null: it is none. */
export function pngSize(bytes: Buffer): [number, number] | null {
  const isPng =
    bytes.length > 24 && bytes.readUInt32BE(0) === 0x89504e47 && bytes.readUInt32BE(4) === 0x0d0a1a0a;
  return isPng && bytes.toString('latin1', 12, 16) === 'IHDR'
    ? [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]
    : null;
}
