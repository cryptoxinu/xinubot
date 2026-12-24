import { crc32, deflateSync } from 'node:zlib';

/** A PNG of one colour. `stated`: the size that its head tells, when that is not the true one. */
export function pngOf(width: number, height: number, stated = { width, height }): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(stated.width, 0);
  head.writeUInt32BE(stated.height, 4);
  head.set([8, 2], 8);
  const lines = Buffer.alloc((width * 3 + 1) * height, 0x55);
  for (let y = 0; y < height; y++) lines[y * (width * 3 + 1)] = 0;
  return Buffer.concat([
    Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
    ...[chunk('IHDR', head), chunk('IDAT', deflateSync(lines)), chunk('IEND', Buffer.alloc(0))],
  ]);
}
export const widthOf = (png: Uint8Array): number => Buffer.from(png).readUInt32BE(16);
