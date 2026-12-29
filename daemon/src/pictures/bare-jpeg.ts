/** What a program reads to draw a picture. The rest says who took it, where and with what, or is something else altogether. */
const DRAWS = (marker: number): boolean =>
  marker === 0xe0 || marker === 0xee || (marker >= 0xc0 && marker <= 0xdf && marker !== 0xd9);
const SCAN = 0xda;
const END = Buffer.from([0xff, 0xd9]);

/** A JPEG with nothing in it but the picture, or null for what is none or was cut off. */
export function bareJpeg(data: Uint8Array): Uint8Array | null {
  const b = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (b.length < 4 || b.readUInt16BE(0) !== 0xffd8) return null;
  const kept: Buffer[] = [b.subarray(0, 2)];
  for (let at = 2; at + 4 <= b.length;) {
    const marker = b[at + 1] ?? 0;
    if (b[at] !== 0xff) return null;
    // Any number of these may stand before a marker.
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    const end = at + 2 + b.readUInt16BE(at + 2);
    if (end > b.length || end < at + 4) return null;
    if (marker === SCAN) {
      // In a scan these two bytes stand together at its end alone. What hangs behind the picture stays behind.
      const over = b.indexOf(END, end);
      return over < 0 ? null : Buffer.concat([...kept, b.subarray(at, over + 2)]);
    }
    if (DRAWS(marker)) kept.push(b.subarray(at, end));
    at = end;
  }
  return null;
}
