import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Decrypter, identityToRecipient } from 'age-encryption';
import { deriveBundle, writeKey } from '../../src/backup/recovery-key.ts';
import { exportIdentity, readOpeningKey, writeExportKey } from '../../src/export/key.ts';
import { openExport } from '../../src/export/open.ts';
import { exportLab, newExportKey } from '../support/export-lab.ts';

interface Vectors {
  keys: {
    name: string;
    bytes: string;
    text: string;
    identity: string[];
    recipient: string;
    recoveryText: string;
    recoveryIdentity: string[];
    recoveryRecipient: string;
  }[];
  typed: { name: string; text: string; kind: 'export' | 'recovery' | null }[];
}
const vectors = JSON.parse(
  readFileSync(join(import.meta.dirname, '../../../proto/vectors/export-v1.json'), 'utf8'),
) as Vectors;
const reasonIs =
  (reason: string) =>
  (e: unknown): boolean =>
    (e as { details?: { reason?: string } }).details?.reason === reason;

test('export.key: the key, its check and its lock are as in the shared file', async () => {
  assert.ok(vectors.keys.length >= 4);
  for (const v of vectors.keys) {
    const key = Buffer.from(v.bytes, 'hex');
    assert.equal(writeExportKey(key), v.text, v.name);
    assert.equal(exportIdentity(key), v.identity.join(''), v.name);
    assert.equal(await identityToRecipient(exportIdentity(key)), v.recipient, v.name);
    assert.deepEqual(readOpeningKey(v.text), { kind: 'export', identity: v.identity.join('') }, v.name);
    assert.equal(writeKey(key), v.recoveryText, v.name);
    const recovery = readOpeningKey(v.recoveryText);
    assert.deepEqual(recovery, { kind: 'recovery', identity: v.recoveryIdentity.join('') }, v.name);
    // The lock that the host holds for the exports, and not the one of the backups.
    const bundle = await deriveBundle(key);
    assert.equal(v.recoveryRecipient, bundle.exportPub, v.name);
    assert.notEqual(v.recoveryRecipient, await identityToRecipient(bundle.ageIdentity), v.name);
  }
  for (const v of vectors.typed)
    if (v.kind === null) assert.throws(() => readOpeningKey(v.text), reasonIs('wrong_key'), v.name);
    else assert.equal(readOpeningKey(v.text).kind, v.kind, v.name);
});

test('export.two_keys: the export key and the recovery key of that day each open it, and no other', async (t) => {
  const lab = await exportLab(t);
  await lab.say(lab.chat('work', 'Plans'), 'the words of the plan');
  const own = await newExportKey();
  const paper = randomBytes(32);
  const bundle = await deriveBundle(paper);
  const file = join(lab.outside, 'both.tar.age');
  await lab.make('work', { to: file, recipients: [own.recipient, bundle.exportPub ?? ''] });

  const opens = async (key: string, name: string, from = file): Promise<void> => {
    const folder = join(lab.outside, name);
    const told = await openExport({ file: from, key, folder, mark: () => Promise.resolve() });
    assert.equal(told.space, 'work');
  };
  await opens(own.text, 'with-its-own');
  await opens(writeKey(paper), 'with-the-paper');
  // The library for age alone, with the secret that `xinu export key` prints.
  for (const typed of [own.text, writeKey(paper)]) {
    const age = new Decrypter();
    age.addIdentity(readOpeningKey(typed).identity);
    const plain = Buffer.from(await age.decrypt(new Uint8Array(readFileSync(file))));
    assert.ok(plain.includes('the words of the plan'));
  }
  const before = readdirSync(lab.outside).toSorted();
  await assert.rejects(opens((await newExportKey()).text, 'a'), reasonIs('other_export'));
  await assert.rejects(opens(writeKey(randomBytes(32)), 'b'), reasonIs('earlier_recovery_key'));
  // The lock of the backups is another one, also when it follows from the same paper.
  const backups = new Decrypter();
  backups.addIdentity(bundle.ageIdentity);
  await assert.rejects(backups.decrypt(new Uint8Array(readFileSync(file))));
  assert.deepEqual(readdirSync(lab.outside).toSorted(), before);

  const single = join(lab.outside, 'one.tar.age');
  await lab.make('work', { to: single, recipients: [own.recipient] });
  await opens(own.text, 'with-one-lock', single);
  await assert.rejects(opens(writeKey(paper), 'c', single), reasonIs('earlier_recovery_key'));
});
