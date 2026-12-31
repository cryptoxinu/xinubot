import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bareJpeg } from '../../src/pictures/bare-jpeg.ts';
import { aJpeg } from '../support/a-jpeg.ts';

test('pictures.bare_jpeg: only what draws the picture is left of it, and what is cut off or is none is nothing', () => {
  const { bytes, bare } = aJpeg('Owner of the yard, 52.1 N 4.3 E');
  const left = Buffer.from(bareJpeg(bytes) ?? []);
  assert.deepEqual(left, bare);
  assert.equal(left.includes('yard'), false);
  assert.deepEqual(Buffer.from(bareJpeg(bare) ?? []), bare, 'one that is bare stays as it is');
  for (const [what, no] of Object.entries({
    nothing: Buffer.alloc(0),
    page: Buffer.from('<html>Sign in</html>'),
    'a start alone': bare.subarray(0, 2),
    'cut in its head': bare.subarray(0, 40),
    'cut in its scan': bare.subarray(0, -2),
    'a length that leads nowhere': Buffer.concat([
      bare.subarray(0, 2),
      Buffer.from([0xff, 0xe0, 0, 0, 1, 1]),
    ]),
  }))
    assert.equal(bareJpeg(no), null, what);
});

test('pictures.bare_jpeg: only image data remains between scans, including stuffed bytes and restarts', () => {
  const { bare } = aJpeg();
  const before = bare.subarray(0, -2);
  const more = Buffer.from([0xff, 0, 1, 0xff, 0xd2, 2]);
  const scan = bare.subarray(bare.indexOf(Buffer.from([0xff, 0xda])));
  const words = Buffer.from('a place');
  const comment = Buffer.concat([Buffer.from([0xff, 0xfe, 0, 11]), words, Buffer.from([0xff, 0xd9])]);
  const app = Buffer.concat([Buffer.from([0xff, 0xe0, 0, 9]), words]);
  const file = Buffer.concat([before, more, comment, app, scan, words]);
  assert.deepEqual(bareJpeg(file), Buffer.concat([before, more, scan]));
  assert.equal(bareJpeg(Buffer.concat([before, comment])), null);
});
