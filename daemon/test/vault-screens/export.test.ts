import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Decrypter } from 'age-encryption';
import { wordsOf } from '../../src/export/cards.ts';

interface Sealed {
  name: string;
  passphrase: string;
  part: string;
  times: number;
  file: string;
}
const FILE = join(import.meta.dirname, '../../../proto/vectors/passphrase-file-v1.json');
const { files } = JSON.parse(readFileSync(FILE, 'utf8')) as { files: Sealed[] };

test('export.opens_elsewhere: the library of age opens the files that the app writes, and only with their words', async () => {
  assert.equal(files.length, 2);
  for (const { name, passphrase, part, times, file } of files) {
    const open = (words: string): Promise<string> => {
      const d = new Decrypter();
      d.addPassphrase(words);
      return d.decrypt(Buffer.from(file, 'base64'), 'text');
    };
    assert.equal(await open(passphrase), part.repeat(times), name);
    await assert.rejects(open(`${passphrase}.`));
  }
});

test('export.no_form: a form for something secret is in no export, not even its words', () => {
  const body = { itemKind: 'login' as const, fields: [{ name: 'password', secret: true }], why: 'The code' };
  for (const state of ['open', 'resolved'] as const)
    assert.equal(wordsOf({ kind: 'secret_form', body, state, fallback: 'Your bot asks' }), null);
});
