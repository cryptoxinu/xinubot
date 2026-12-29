import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const SRC = resolve(import.meta.dirname, '../../src');
const files = globSync('**/*.ts', { cwd: SRC }).map((f) => f.replaceAll('\\', '/'));
const outside = (has: RegExp): string[] =>
  files.filter((f) => !f.startsWith('unlock/') && has.test(readFileSync(join(SRC, f), 'utf8'))).toSorted();

// The lock is an addition: whoever takes it out has these few places to look at, and whatever else asks for it is a mistake.

test('unlock.seam: few places know the lock, so that nothing else can depend on it', () => {
  assert.ok(files.length > 500, `only ${files.length} files were found`);
  // `from`, an import for its effect alone, and one that waits for its moment.
  assert.deepEqual(outside(/(?:from|import) *\(? *'(?:\.\.?\/)+unlock\//), [
    'modules.ts',
    // Whether a closed app is a reason to ask, and whether a routine has its right from an open one.
    'policy/closed-app.ts',
    'policy/owner-order.ts',
    'policy/standing-order.ts',
    // The type of the port alone.
    'scheduler/silence-module.ts',
  ]);
});

test('unlock.seam: the lock alone answers for words that came while the app was closed', () => {
  assert.deepEqual(outside(/\.answerClosed\(/), []);
  assert.deepEqual(outside(/SET proof = \?/), ['store/rewrite.ts', 'vault/withdraw-errands.ts']);
});
