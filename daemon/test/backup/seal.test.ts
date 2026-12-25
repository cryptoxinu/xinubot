import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Encrypter, identityToRecipient } from 'age-encryption';
import {
  type KeyBundle,
  deriveBundle,
  parseBundle,
  readKey,
  writeKey,
} from '../../src/backup/recovery-key.ts';
import { checkTag, openBytes, openFile, sealBytes, sealFile, withTag } from '../../src/backup/seal.ts';
import { tempRoot } from '../support/temp-store.ts';

interface Vectors {
  keys: {
    name: string;
    bytes: string;
    text: string;
    identity: string[];
    recipient: string;
    mac: string[];
    fingerprint: string;
    vaultPoint: string;
    exportPub: string;
  }[];
  typed: { text: string; name: string; same: string | null }[];
  tagged: { key: string; text: string; whole: string }[];
}
const vectors = JSON.parse(
  readFileSync(join(import.meta.dirname, '../../../proto/vectors/backup-v1.json'), 'utf8'),
) as Vectors;

const reasonIs =
  (reason: string) =>
  (e: unknown): boolean =>
    (e as { details?: { reason?: string } }).details?.reason === reason;

const bundle = (): Promise<KeyBundle> => deriveBundle(randomBytes(32));

test('seal.vectors: key text, derivation and MAC are as in the shared file', async () => {
  for (const v of vectors.keys) {
    const key = Buffer.from(v.bytes, 'hex');
    assert.equal(writeKey(key), v.text, v.name);
    assert.deepEqual(Buffer.from(readKey(v.text)), key, v.name);
    const made = await deriveBundle(key);
    assert.equal(made.ageIdentity, v.identity.join(''), v.name);
    assert.equal(await identityToRecipient(made.ageIdentity), v.recipient, v.name);
    assert.equal(made.macKey, v.mac.join(''), v.name);
    assert.equal(made.fingerprint, v.fingerprint, v.name);
    assert.equal(made.exportPub, v.exportPub, v.name);
    assert.notEqual(made.exportPub, v.recipient, 'an export is under a key of its own');
    assert.deepEqual(await parseBundle(JSON.stringify(made)), made, v.name);
    // One from before the export.
    const { ageIdentity, macKey, fingerprint } = made;
    assert.deepEqual(await parseBundle(JSON.stringify({ ageIdentity, macKey, fingerprint })), {
      ...{ ageIdentity, macKey, fingerprint },
    });
    await assert.rejects(
      parseBundle(JSON.stringify({ ...made, exportPub: 'age1x' })),
      reasonIs('key_damaged'),
    );
  }
  for (const v of vectors.typed) {
    if (v.same === null) assert.throws(() => readKey(v.text), reasonIs('wrong_key'), v.name);
    else assert.equal(writeKey(readKey(v.text)), v.same, v.name);
  }
  for (const v of vectors.tagged) {
    const key = await deriveBundle(Buffer.from(v.key, 'hex'));
    assert.equal(withTag(v.text, key), v.whole);
    assert.equal(checkTag(Buffer.from(v.whole), key), v.text);
  }
});

test('seal.vectors: a file comes back as it was, whatever its size, and the digests are those of the files', async (t) => {
  const root = tempRoot(t);
  mkdirSync(root);
  const key = await bundle();
  const sha = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');
  for (const size of [0, 1, 65_536, 65_537, 700_001]) {
    const [plain, sealed, back] = [`p${size}`, `s${size}`, `b${size}`].map((n) => join(root, n)) as [
      string,
      string,
      string,
    ];
    writeFileSync(plain, randomBytes(size));
    const put = await sealFile(plain, sealed, key);
    assert.deepEqual(await openFile(sealed, back, key), put);
    assert.ok(readFileSync(plain).equals(readFileSync(back)));
    assert.deepEqual([put.sha256, put.plainSha256, put.plainSize], [sha(sealed), sha(plain), size]);
    assert.equal(put.size, readFileSync(sealed).length);
  }
});

test('seal.forged: another key opens nothing, a changed byte is found, and a stranger cannot make a set', async (t) => {
  const root = tempRoot(t);
  mkdirSync(root);
  const at = (name: string): string => join(root, name);
  const [key, other] = [await bundle(), await bundle()];
  await sealBytes(Buffer.from(withTag('{"v":1}', key)), at('good'), key);
  assert.equal(checkTag(await openBytes(at('good'), key, 1000), key), '{"v":1}');
  await assert.rejects(openBytes(at('good'), other, 1000), reasonIs('set_damaged'));
  await assert.rejects(openFile(at('good'), at('out'), other), reasonIs('set_damaged'));
  await assert.rejects(openBytes(at('good'), key, 10), reasonIs('set_damaged'));

  const good = readFileSync(at('good'));
  for (let i = 0; i < good.length; i += 7) {
    const changed = Buffer.from(good);
    changed[i] = (changed[i] ?? 0) ^ 1;
    writeFileSync(at('changed'), changed);
    await assert.rejects(openBytes(at('changed'), key, 1000), `the byte ${i}`);
  }
  writeFileSync(at('short'), good.subarray(0, -1));
  await assert.rejects(openBytes(at('short'), key, 1000), reasonIs('set_damaged'));

  // The recipient is no secret, so anybody can seal to it. Without the MAC key that is all they can do.
  const age = new Encrypter();
  age.addRecipient(await identityToRecipient(key.ageIdentity));
  for (const text of ['{"v":1}', withTag('{"v":1}', other), '', '\n']) {
    writeFileSync(at('forged'), await age.encrypt(text));
    const inside = await openBytes(at('forged'), key, 1000);
    assert.throws(() => checkTag(inside, key), reasonIs('set_forged'));
  }
});

test('seal.forged: a bundle whose parts do not belong together is refused, without its text', async () => {
  const [key, other] = [await bundle(), await bundle()];
  for (const text of [
    '',
    '{}',
    JSON.stringify({ ...key, fingerprint: other.fingerprint }),
    JSON.stringify({ ...key, ageIdentity: other.ageIdentity }),
    JSON.stringify({ ...key, macKey: 'short' }),
  ]) {
    await assert.rejects(parseBundle(text), (e: Error) => {
      assert.ok(reasonIs('key_damaged')(e));
      assert.ok(!e.message.includes(key.macKey) && !e.message.includes(key.ageIdentity));
      return true;
    });
  }
});
