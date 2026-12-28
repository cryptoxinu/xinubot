import assert from 'node:assert/strict';
import { test } from 'node:test';
import { helperMethods } from '@xinu/proto/validators';

test('notes.no_method: Xinu Host has no way to Notes or Reminders, not even by name', () => {
  const names = Object.keys(helperMethods);
  assert.ok(names.includes('apple.messages.search'));
  assert.deepEqual(
    names.filter((name) => /^apple\.(?:notes|reminders)\./.test(name)),
    [],
  );
});
