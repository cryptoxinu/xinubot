import { crc32, deflateSync } from 'node:zlib';

/** Three columns of five rows for each digit. */
const DIGITS = [
  ...['111101101101111', '010110010010111', '111001111100111', '111001111001111', '101101111001001'],
  ...['111100111001111', '111100111101111', '111001001001001', '111101111101111', '111101111001111'],
];
const SIZE = 256;
const DOT = 20;

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
  size.writeUInt32BE(data.length);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([size, body, sum]);
}

/** A grey picture, 256 by 256, with this number of three digits in black on white. */
export function numberPicture(number: string): Buffer {
  const rows = Buffer.alloc((SIZE + 1) * SIZE, 255);
  for (let y = 0; y < SIZE; y++) rows[y * (SIZE + 1)] = 0;
  [...number].forEach((digit, n) => {
    [...(DIGITS[Number(digit)] ?? '')].forEach((dot, i) => {
      if (dot === '0') return;
      const left = 8 + n * 4 * DOT + (i % 3) * DOT;
      const top = 78 + Math.floor(i / 3) * DOT;
      for (let y = top; y < top + DOT; y++)
        rows.fill(0, y * (SIZE + 1) + 1 + left, y * (SIZE + 1) + 1 + left + DOT);
    });
  });
  const head = Buffer.alloc(13);
  head.writeUInt32BE(SIZE, 0);
  head.writeUInt32BE(SIZE, 4);
  head[8] = 8; // bits for a dot, in grey
  return Buffer.concat([
    ...[Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head)],
    ...[chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))],
  ]);
}
