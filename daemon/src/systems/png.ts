import { inflateSync } from 'node:zlib';

/** What is wrong with a picture that a step drew, or null (rule 50). It is known by its bytes and never by its name. */

export const PICTURE_BYTES = 2 * 1024 * 1024;
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const LARGEST_SIDE = 4096;
/** So one picture is never more than 32 MB of points while it is looked at. */
const MOST_POINTS = 4_000_000;
/** The parts that say how it is drawn. All others but words are refused: nobody can say what they carry. */
const DRAWS = new Set([
  ...['IHDR', 'PLTE', 'IDAT', 'IEND'],
  ...['tRNS', 'gAMA', 'cHRM', 'sRGB', 'sBIT', 'bKGD', 'pHYs', 'tIME'],
]);
const WORDS = new Set(['tEXt', 'zTXt', 'iTXt']);
const ADDRESS = /[a-z][a-z0-9+.-]{1,20}:\/\/|\bwww\.|\b(?:mailto|data|javascript):/i;
const TEXT_BYTES = 64 * 1024;
/** How many values a point has, by the kind of its colours. */
const CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

interface Chunk {
  type: string;
  data: Buffer;
}
function chunksOf(bytes: Buffer): Chunk[] | null {
  if (!bytes.subarray(0, 8).equals(SIGNATURE)) return null;
  const all: Chunk[] = [];
  for (let at = 8; at < bytes.length;) {
    if (at + 12 > bytes.length) return null;
    const size = bytes.readUInt32BE(at);
    if (at + 12 + size > bytes.length) return null;
    all.push({
      type: bytes.toString('latin1', at + 4, at + 8),
      data: bytes.subarray(at + 8, at + 8 + size),
    });
    at += 12 + size;
  }
  return all;
}

/** The words of a chunk as they are read. Packed ones are unpacked; null: nobody can read them. */
function wordsOf({ type, data }: Chunk): string | null {
  const end = data.indexOf(0);
  if (end < 0) return null;
  const unpacked = (from: number): string | null => {
    try {
      return inflateSync(data.subarray(from), { maxOutputLength: TEXT_BYTES }).toString('utf8');
    } catch {
      return null;
    }
  };
  const key = data.toString('latin1', 0, end);
  if (type === 'tEXt') return `${key} ${data.toString('latin1', end + 1)}`;
  if (type === 'zTXt') {
    const text = unpacked(end + 2);
    return text === null ? null : `${key} ${text}`;
  }
  // The language and the translated name come before the text.
  const language = data.indexOf(0, end + 3);
  const name = data.indexOf(0, language + 1);
  if (language < 0 || name < 0) return null;
  const text = data[end + 1] === 1 ? unpacked(name + 1) : data.toString('utf8', name + 1);
  return text === null ? null : `${key} ${data.toString('utf8', end + 3, name)} ${text}`;
}

export function pngFault(bytes: Buffer): string | null {
  if (bytes.length > PICTURE_BYTES) return 'is larger than 2 MB';
  const chunks = chunksOf(bytes);
  const [head] = chunks ?? [];
  if (chunks === null || head?.type !== 'IHDR' || head.data.length !== 13 || chunks.at(-1)?.type !== 'IEND')
    return 'is no whole PNG';
  if (chunks.filter((c) => c.type === 'IHDR' || c.type === 'IEND').length !== 2) return 'is no whole PNG';
  for (const c of chunks) {
    if (WORDS.has(c.type)) {
      const words = wordsOf(c);
      if (words === null) return 'has words in it that cannot be read';
      if (ADDRESS.test(words)) return 'has an address in it';
    } else if (!DRAWS.has(c.type))
      return `has a part "${c.type.replace(/[^\w]/g, '?')}" that is not for drawing`;
  }
  const [width, height] = [head.data.readUInt32BE(0), head.data.readUInt32BE(4)];
  const [depth = 0, colours = 0, , , interlace = 0] = head.data.subarray(8);
  if (width < 1 || height < 1 || width > LARGEST_SIDE || height > LARGEST_SIDE)
    return `is larger than ${LARGEST_SIDE} points on a side`;
  if (width * height > MOST_POINTS) return 'has more than 4 million points';
  const channels = CHANNELS[colours];
  if (channels === undefined || interlace !== 0) return 'has a form that is not drawn: no interlacing';
  const size = height * (1 + Math.ceil((width * channels * depth) / 8));
  try {
    const points = inflateSync(Buffer.concat(chunks.filter((c) => c.type === 'IDAT').map((c) => c.data)), {
      maxOutputLength: size + 1,
    });
    return points.length === size ? null : 'has another size than it says';
  } catch {
    return 'cannot be drawn';
  }
}
