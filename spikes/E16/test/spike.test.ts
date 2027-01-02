import assert from 'node:assert/strict';
import { connect, createServer, type AddressInfo } from 'node:net';
import test from 'node:test';
import { LINES, Line } from '../src/line.ts';
import { BITS, CELL, PAGE_MARK, READ_MARK, bitsOf, readMark, since } from '../src/mark.ts';
import { LEGIBLE, SCENES, lines, scene } from '../src/scenes.ts';

/** The strip as a picture of this scale, a little blurred as a JPEG makes it. */
const picture = (bits: number[], scale: number) => (x: number, y: number) => {
  const i = Math.floor(x / (CELL * scale)) + 16 * Math.floor(y / (CELL * scale));
  return bits[i] === 1 ? 201 : 48;
};

test('marks.read', () => {
  for (const scale of [1, 0.75, 0.625, 0.25])
    for (const t of [0, 1, 0xabcdef, 0xffffff])
      for (const taps of [0, 7, 15]) assert.deepEqual(readMark(picture(bitsOf({ t, taps }), scale), scale), { t, taps });
  const broken = bitsOf({ t: 1234, taps: 3 });
  broken[5] = 1 - (broken[5] ?? 0);
  assert.equal(readMark(picture(broken, 1), 1), null, 'a cell that was read wrongly is noticed');
  assert.equal(since(0xfffff0, 0x1000010), 32, 'also when the count begins again');
});

test('marks.read: the page and the viewer hold the same rule', () => {
  let drawn: number[] = [];
  const cx = { fillStyle: '', fillRect: (x: number, y: number) => void (drawn[x / CELL + (y / CELL) * 16] = cx.fillStyle === '#fff' ? 1 : 0) };
  const cv = { style: {}, getContext: () => cx };
  const at = 1_798_000_123_456;
  new Function('document', 'addEventListener', 'Date', PAGE_MARK)({ createElement: () => cv, body: { append: () => undefined } }, () => undefined, { now: () => at });
  assert.equal(drawn.length, BITS);
  assert.deepEqual(drawn, bitsOf({ t: at % 0x1000000, taps: 0 }));
  const read = new Function('c', 'scale', `${READ_MARK}; return readMark(c, scale);`) as (c: unknown, s: number) => unknown;
  const seen = picture(drawn, 0.75);
  const c = { getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: Array.from({ length: w * h * 4 }, (_, i) => seen(Math.floor(i / 4) % w, Math.floor(i / 4 / w))) }) };
  assert.deepEqual(read(c, 0.75), { t: at % 0x1000000, taps: 0 });
});

test('scenes.fixed', () => {
  for (const s of SCENES) assert.equal(scene(s), scene(s));
  assert.deepEqual(lines(5), lines(9).slice(0, 5));
  assert.equal(LEGIBLE.length, 4);
});

test('line.order: what goes in comes out, in its order', async () => {
  const sent = Buffer.from(Uint32Array.from({ length: 500_000 }, (_, i) => i).buffer);
  const server = createServer((s) => {
    s.on('error', () => undefined);
    // In many writes, so that timers of many lengths run beside each other.
    for (let at = 0; at < sent.length; at += 50_000) setTimeout(() => s.write(sent.subarray(at, at + 50_000)), at / 50_000);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const line = await Line.open((server.address() as AddressInfo).port, LINES.home);
  const got: Buffer[] = [];
  let size = 0;
  await new Promise<void>((ok, bad) => {
    const s = connect(line.port, '127.0.0.1').on('error', bad);
    s.on('data', (d: Buffer) => {
      got.push(d);
      if ((size += d.length) === sent.length) ok();
    });
  });
  line.close();
  server.close();
  assert.ok(Buffer.concat(got).equals(sent));
});
