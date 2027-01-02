import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { brotliCompressSync, deflateRawSync, deflateSync, gzipSync, zstdCompressSync } from 'node:zlib';
import { firstKeys, found, readableHandshakes, unpacked } from '../support/readable.ts';

// The search that `link.nothing_readable` trusts: a search that finds nothing proves something only when it can find.

const text = 'the blue pot stands behind the door';
const noise = (n: number): Buffer => randomBytes(n);
const among = (bytes: Buffer, before = 0): Buffer => Buffer.concat([noise(400 + before), bytes, noise(400)]);

test('link.search: a text is found in each form in which it can be written', () => {
  const plain = Buffer.from(text);
  const written: Record<string, Buffer> = {
    'as it is': plain,
    utf16le: Buffer.from(text, 'utf16le'),
    utf16be: Buffer.from(text, 'utf16le').swap16(),
    hex: Buffer.from(plain.toString('hex')),
    HEX: Buffer.from(plain.toString('hex').toUpperCase()),
  };
  for (const [form, bytes] of Object.entries(written))
    assert.ok(found([among(bytes)], { text }).includes(`text, ${form}`), form);
  // Base64 of something larger, in which the text stands at any place.
  for (let before = 0; before < 9; before++) {
    const larger = Buffer.concat([noise(before), plain, noise(7)]);
    for (const code of ['base64', 'base64url'] as const) {
      const hits = found([among(Buffer.from(larger.toString(code)))], { text });
      assert.ok(
        hits.some((h) => h.startsWith('text, base64')),
        `${code} behind ${before} bytes`,
      );
    }
  }
  assert.deepEqual(found([noise(2_000_000)], { text, key: noise(32) }), []);
});

test('link.search: a key is found as bytes and as text', () => {
  const key = noise(32);
  for (const bytes of [key, Buffer.from(key.toString('hex')), Buffer.from(key.toString('base64url'))])
    assert.equal(found([among(bytes)], { key }).length > 0, true);
});

test('link.search: a text is found in what is compressed, behind a head and cut off', () => {
  const page = Buffer.from(`${text}, `.repeat(40));
  for (const pack of [gzipSync, deflateSync, deflateRawSync, brotliCompressSync, zstdCompressSync]) {
    const piece = Buffer.concat([noise(23), pack(page)]);
    assert.ok(found([...unpacked([piece])], { text }).length > 0, pack.name);
  }
  const long = gzipSync(Buffer.concat([page, Buffer.from(noise(9000).toString('hex'))]));
  assert.ok(found([...unpacked([Buffer.concat([noise(9), long.subarray(0, 1200)])])], { text }).length > 0);
  assert.deepEqual(found([...unpacked(Array.from({ length: 60 }, () => noise(1200)))], { text }), []);
});

test('link.search: the keys of the first packets of QUIC are those of RFC 9001', () => {
  const at = Buffer.from('8394c8f03e515708', 'hex');
  const hex = (side: 'client' | 'server'): string[] =>
    Object.values(firstKeys(at, side) as unknown as Record<string, Buffer>).map((b) => b.toString('hex'));
  assert.deepEqual(hex('client'), [
    '1f369613dd76d5467730efcbe3b1a22d',
    'fa044b2f42a3fd3b46fb255c',
    '9f50449e04a0e810283a1e9933adedd2',
  ]);
  assert.deepEqual(hex('server'), [
    'cf3a5331653c364c88f0f379b6067e37',
    '0ac1493ca1905853b0bba03e',
    'c206b8d9b9f0f37644430b490eeaa314',
  ]);
  assert.deepEqual(
    readableHandshakes([noise(1200), Buffer.alloc(3), Buffer.from('c000000001ff', 'hex')]),
    [],
  );
});
