const SCAN = 0xda;
const END = 0xd9;
const JFIF = Buffer.from('ffe000104a46494600010100000100010000', 'hex');
const ADOBE = Buffer.from('ffee000e41646f6265006400000000', 'hex');

/** In compressed data FF00 is one byte and restart markers belong to the scan. Everything else ends it. */
function afterScan(b: Buffer, start: number): number {
  for (let at = b.indexOf(0xff, start); at >= 0; at = b.indexOf(0xff, at + 2)) {
    while (b[at + 1] === 0xff) at += 1;
    const code = b[at + 1] ?? -1;
    if (code !== 0 && (code < 0xd0 || code > 0xd7)) return at;
  }
  return -1;
}

/** A JPEG with just the picture. Rebuild colour hints without comments, resolution, thumbnails or application data. */
export function bareJpeg(data: Uint8Array): Uint8Array | null {
  const b = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (b.length < 4 || b.readUInt16BE(0) !== 0xffd8) return null;
  const kept: Buffer[] = [b.subarray(0, 2)];
  let scanned = false;
  let at = 2;
  while (at + 2 <= b.length) {
    if (b[at] !== 0xff) return null;
    while (b[at + 1] === 0xff) at += 1;
    const marker = b[at + 1] ?? 0;
    if (marker === END) return scanned ? Buffer.concat([...kept, b.subarray(at, at + 2)]) : null;
    if (at + 4 > b.length || marker < 0xc0 || (marker >= 0xd0 && marker <= 0xd8)) return null;
    const end = at + 2 + b.readUInt16BE(at + 2);
    if (end > b.length || end < at + 4) return null;
    if (marker === SCAN) {
      const next = afterScan(b, end);
      if (next < 0) return null;
      kept.push(b.subarray(at, next));
      scanned = true;
      at = next;
      continue;
    }
    if (marker < 0xe0 && marker !== 0xc8) kept.push(b.subarray(at, end));
    else if (
      !scanned &&
      marker === 0xe0 &&
      end >= at + 18 &&
      b.toString('latin1', at + 4, at + 9) === 'JFIF\0'
    )
      kept.push(JFIF);
    else if (
      !scanned &&
      marker === 0xee &&
      end === at + 16 &&
      b.toString('latin1', at + 4, at + 9) === 'Adobe'
    ) {
      const transform = b[end - 1] ?? 0;
      if (transform <= 2) kept.push(ADOBE, Buffer.from([transform]));
    }
    at = end;
  }
  return null;
}
