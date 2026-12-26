import assert from 'node:assert/strict';
import { test } from 'node:test';
import { linkKeyOf, linkSecretOfCode } from '../../src/keys.ts';
import type { LinkVector } from '../../src/make-link-vectors.ts';
import { readJson } from '../helpers.ts';

const vectors = readJson('proto/vectors/link-v1.json') as LinkVector[];

test('link.code_key: a code gives the link key of its case, and every code another one', () => {
  for (const v of vectors) {
    assert.equal(linkKeyOf(linkSecretOfCode(Buffer.from(v.code, 'base64url'))), v.linkPub, v.name);
  }
  assert.ok(vectors.length >= 4);
  assert.equal(new Set(vectors.map((v) => v.linkPub)).size, vectors.length);
});

test('link.code_key: the public key is that of RFC 8032, test 1', () => {
  const secret = Buffer.from('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60', 'hex');
  assert.equal(linkKeyOf(secret), 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a');
});
