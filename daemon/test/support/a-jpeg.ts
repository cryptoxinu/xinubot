import { randomBytes } from 'node:crypto';

const segment = (marker: number, body: Uint8Array): Buffer => {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
};
const START = Buffer.from([0xff, 0xd8]);
const END = Buffer.from([0xff, 0xd9]);

/**
 * A JPEG in its form, which shows nothing: noise that is found again wherever it lies. `about` stands where a camera writes
 * who took it, where and with what. `bare` is the same without that and without what hangs behind it.
 */
export function aJpeg(about = 'taken by nobody'): { bytes: Buffer; bare: Buffer } {
  const words = Buffer.from(about);
  // In a scan 0xff begins a marker.
  const noise = Buffer.from(randomBytes(2_000).map((b) => (b === 0xff ? 0 : b)));
  const draws = [
    segment(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1')),
    segment(0xdb, Buffer.alloc(65, 1)),
    segment(0xc0, Buffer.from([8, 0, 1, 0, 1, 1, 1, 0x11, 0])),
    segment(0xc4, Buffer.alloc(20, 1)),
  ];
  const scan = [segment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])), noise, END];
  const [first, ...rest] = draws;
  return {
    bytes: Buffer.concat([
      ...[START, first ?? END, segment(0xe1, words), segment(0xfe, words), Buffer.from([0xff]), ...rest],
      ...[...scan, words, END],
    ]),
    bare: Buffer.concat([START, ...draws, ...scan]),
  };
}
