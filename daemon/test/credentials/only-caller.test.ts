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
  // The lookup of a task hands a sign-in to the owner in the same browser: it neither ends the dark nor says that one worked.
  assert.deepEqual(naming("port('signInBrowser')").toSorted(), [
    // Pays at a shop, where the owner's bank may ask them something in the same browser.
    'checkout/module.ts',
    'credentials/module.ts',
    'tasks/lookup/module.ts',
    'vault/use/module.ts',
  ]);
  for (const word of ['.lighten(', 'challenges.signedIn(', 'challenges.onEnd('])
    assert.deepEqual(
      naming(word).filter((f) => f.startsWith('tasks/')),
      [],
      word,
    );
  assert.deepEqual(naming('new Fill(').toSorted(), both);
  assert.deepEqual(naming("'vault.release'"), ['vault/use/ask-host.ts']);
  assert.deepEqual(naming("'vault.code'"), ['vault/use/sign-in.ts']);
});
