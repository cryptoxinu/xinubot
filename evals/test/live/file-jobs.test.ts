import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openPdf } from '../../../daemon/src/documents/pdf/read.ts';
import { SHEETS, form, report, sheets } from '../../fixtures/file-jobs/files.ts';
import { rulesOf } from '../../live/file-jobs/host.ts';

test('live.file-jobs: the worker is tried under the very rules of Xinu Host', () => {
  assert.match(rulesOf('closed'), /\(deny default\)/);
  assert.match(rulesOf('withoutNetwork'), /\(deny network\*\)/);
  for (const name of ['closed', 'withoutNetwork'] as const) {
    assert.doesNotMatch(rulesOf(name), /static let/);
    assert.throws(() => rulesOf(name, 'something else'), /no rules/);
  }
});

test('live.file-jobs: the files are what the cases say of them', async () => {
  const counts = await Promise.all(
    [sheets(), report(), report(true), form()].map(async (f) => (await openPdf(await f)).count),
  );
  assert.deepEqual(counts, [SHEETS.length, 4, 3, 1]);
});
