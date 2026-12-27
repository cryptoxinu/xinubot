import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sayMetric } from '../../src/say.ts';
import { begins, endsBesideAChat, folderOf, importWorld } from '../../src/world/old-folders.ts';

const [FILES, BYTES, MOST_MS] = [2_000, 10_000, 60_000];

test('import-load.files: two thousand files of 10 KB within a minute, with a chat beside them', async (t) => {
  const line = 'The boat lies at the third berth and wants a new coat of paint. ';
  const root = folderOf(t, FILES, (n) => ({
    path: `notes/${n % 20}/note-${n}.md`,
    text: `Note ${n}.\n\n${line.repeat(Math.ceil(BYTES / line.length))}`.slice(0, BYTES),
  }));
  const w = await importWorld(t);
  const id = await begins(w, '/imports', { kind: 'folder', input: { root, space: 'personal' } });
  const { report, tookMs, answerMs } = await endsBesideAChat(w, id, { mostMs: MOST_MS, chat: true });
  assert.equal((report['totals'] as { proposed: number }).proposed, FILES);
  assert.equal(w.provider.seen.length, 1, 'the import asked a model');
  sayMetric(t, 'import.files_ms', tookMs);
  sayMetric(t, 'import.files_answer_ms', answerMs);
  assert.ok(tookMs < MOST_MS, `the import took ${Math.round(tookMs)} ms`);
});
