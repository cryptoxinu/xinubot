import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { SignInFailure } from '../../src/browser/types.ts';
import { nextOf, wordsOf } from '../../src/credentials/words.ts';

const SCHEMA = join(import.meta.dirname, '../../../proto/schema/routes.json');
const { $defs } = JSON.parse(readFileSync(SCHEMA, 'utf8')) as { $defs: Record<string, { enum?: string[] }> };
const listed = (name: string): string[] => $defs[name]?.enum ?? assert.fail(`no list of ${name}`);

void test('sign_in.why: each reason of the contract has one sentence of its own and a next step that it lists', () => {
  const all = listed('SignInWhy') as SignInFailure[];
  const said = all.map(wordsOf);
  assert.equal(new Set(said).size, all.length);
  for (const words of said) assert.match(words, /^[A-Z][^{}<>_]+\.$/, 'plain words');
  assert.deepEqual(new Set(all.map(nextOf)), new Set(listed('SignInNext')), 'none is there for nothing');
});
