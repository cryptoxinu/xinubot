import { inflateSync } from 'node:zlib';

/** Just enough PNG (8 bits, RGB or RGBA, not interlaced: what Chrome writes) to tell a drawn page from a blank one. */
export function decode(png: Buffer): { width: number; height: number; at: (x: number, y: number) => [number, number, number]; colours: () => number } {
  const parts: Buffer[] = [];
  let width = 0;
  let height = 0;
  let bpp = 0;
  for (let o = 8; o < png.length; ) {
    const len = png.readUInt32BE(o);
    const type = png.toString('latin1', o + 4, o + 8);
    const data = png.subarray(o + 8, o + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const colour = data[9];
      if (data[8] !== 8 || data[12] !== 0 || (colour !== 2 && colour !== 6)) throw new Error('unexpected PNG format');
      bpp = colour === 2 ? 3 : 4;
    } else if (type === 'IDAT') parts.push(data);
    o += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const stride = width * bpp;
  const px = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? px[y * stride + i - bpp]! : 0;
      const b = y > 0 ? px[(y - 1) * stride + i]! : 0;
      const c = i >= bpp && y > 0 ? px[(y - 1) * stride + i - bpp]! : 0;
      const p = a + b - c;
      const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
      const add = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter]!;
      px[y * stride + i] = (raw[y * (stride + 1) + 1 + i]! + add) & 255;
    }
  }
  const at = (x: number, y: number): [number, number, number] => {
    const o = y * stride + x * bpp;
    return [px[o]!, px[o + 1]!, px[o + 2]!];
  };
  return {
    width,
    height,
    at,
    colours: () => {
      const seen = new Set<string>();
      for (let y = 0; y < height; y += 3) for (let x = 0; x < width; x += 3) seen.add(at(x, y).join());
      return seen.size;
    },
  };
}
