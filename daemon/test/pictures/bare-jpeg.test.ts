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
