import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { validateWikiLineId, validateWikiPageId, validateWikiSourceId } from '@xinu/proto/validators';
import { ID_PREFIXES, idMaker } from '../../src/ids.ts';
import { FakeClock } from '../support/fake-clock.ts';

test('ids.prefixes: the maker offers exactly the prefixes of the protocol', () => {
  const file = new URL('../../../proto/schema/common.json', import.meta.url);
  const { $defs } = JSON.parse(readFileSync(file, 'utf8')) as { $defs: Record<string, { pattern?: string }> };
  const known = Object.values($defs).flatMap(
    ({ pattern }) => /^\^([a-z]+)_\[0-9A-HJKMNP-TV-Z\]\{26\}\$$/.exec(pattern ?? '')?.[1] ?? [],
  );
  assert.ok(known.length > 20);
  assert.deepEqual([...ID_PREFIXES].sort(), known.sort());
});

test('ids.prefixes: the ids of the wiki pass the validators of the protocol', () => {
  const newId = idMaker(new FakeClock());
  assert.ok(validateWikiSourceId(newId('wks')));
  assert.ok(validateWikiPageId(newId('wkp')));
  assert.ok(validateWikiLineId(newId('wkl')));
});
