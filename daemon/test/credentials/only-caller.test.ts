import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const SRC = join(import.meta.dirname, '../../src');
const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.ts'))
  .map((name) => ({ name, text: readFileSync(join(SRC, name), 'utf8') }));
const naming = (word: string): string[] => files.filter((f) => f.text.includes(word)).map((f) => f.name);

void test('import.only_caller: one file takes a login out of the helper, and one module has the dark tab', () => {
  assert.ok(files.length > 100);
  assert.deepEqual(naming('cred.release_for_fill'), ['credentials/sign-ins.ts']);
  assert.deepEqual(naming("'cred.").toSorted(), ['credentials/sign-ins.ts']);
  const both = ['credentials/module.ts', 'vault/use/module.ts'];
  assert.deepEqual(naming("port('signInBrowser')").toSorted(), both);
  assert.deepEqual(naming('new Fill(').toSorted(), both);
  assert.deepEqual(naming("'vault.release'"), ['vault/use/ask-host.ts']);
  assert.deepEqual(naming("'vault.code'"), ['vault/use/sign-in.ts']);
});
