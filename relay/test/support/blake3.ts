/** BLAKE3's `derive_key` for up to 1,024 bytes, which is all that the relay's handshake needs. Node has no BLAKE3. */
const IV = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
const ORDER = [2, 6, 3, 10, 7, 0, 4, 13, 1, 11, 12, 5, 9, 14, 15, 8];
const [CHUNK_START, CHUNK_END, ROOT, CONTEXT, MATERIAL] = [1, 2, 8, 32, 64];
const BLOCK = 64;

const turn = (x: number, n: number): number => (x >>> n) | (x << (32 - n));

function compress(chain: readonly number[], block: Buffer, length: number, flags: number): number[] {
  const v = Int32Array.from([...chain, ...IV.slice(0, 4), 0, 0, length, flags]);
  let words = Array.from({ length: 16 }, (_, i) => block.readInt32LE(i * 4));
  const at = (i: number): number => v[i] ?? 0;
  const mix = (a: number, b: number, c: number, d: number, x = 0, y = 0): void => {
    for (const [word, first, second] of [
      [x, 16, 12],
      [y, 8, 7],
    ] as const) {
      v[a] = at(a) + at(b) + word;
      v[d] = turn(at(d) ^ at(a), first);
      v[c] = at(c) + at(d);
      v[b] = turn(at(b) ^ at(c), second);
    }
  };
  for (let round = 0; round < 7; round++) {
    for (let i = 0; i < 4; i++) mix(i, 4 + i, 8 + i, 12 + i, words[2 * i], words[2 * i + 1]);
    for (let i = 0; i < 4; i++)
      mix(i, 4 + ((i + 1) % 4), 8 + ((i + 2) % 4), 12 + ((i + 3) % 4), words[8 + 2 * i], words[9 + 2 * i]);
    words = ORDER.map((i) => words[i] ?? 0);
  }
  return Array.from({ length: 8 }, (_, i) => at(i) ^ at(i + 8));
}

function chunk(key: readonly number[], data: Buffer, kind: number): number[] {
  if (data.length > 1024) throw new Error('one chunk only');
  const count = Math.max(1, Math.ceil(data.length / BLOCK));
  let chain = [...key];
  for (let i = 0; i < count; i++) {
    const piece = data.subarray(i * BLOCK, (i + 1) * BLOCK);
    const block = Buffer.alloc(BLOCK);
    piece.copy(block);
    const ends = (i === 0 ? CHUNK_START : 0) | (i === count - 1 ? CHUNK_END | ROOT : 0);
    chain = compress(chain, block, piece.length, kind | ends);
  }
  return chain;
}

export function deriveKey(context: string, material: Buffer): Buffer {
  const words = chunk(chunk(IV, Buffer.from(context), CONTEXT), material, MATERIAL);
  const out = Buffer.alloc(32);
  words.forEach((word, i) => out.writeInt32LE(word | 0, i * 4));
  return out;
}
