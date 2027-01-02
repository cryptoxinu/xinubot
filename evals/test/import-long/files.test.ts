import assert from 'node:assert/strict';
import { test } from 'node:test';
import { byCommand } from '../../../tools/src/skips.ts';
import { sayMetric } from '../../src/say.ts';
import { begins, endsBesideAChat, folderOf, importWorld, writtenBy } from '../../src/world/old-folders.ts';

/**
 * Three quarters of the time is the look for secrets and values in 20 MB of text, so it is as long as the machine is slow:
 * the same work took 33 to 51 seconds on the shared ones. What must not grow is measured in bytes, below.
 */
const [FILES, BYTES, MOST_MS] = [2_000, 10_000, 120_000];

test('import-load.files: two thousand files of 10 KB within two minutes, with a chat beside them', async (t) => {
  const line = 'The boat lies at the third berth and wants a new coat of paint. ';
  const root = folderOf(t, FILES, (n) => ({
    path: `notes/${n % 20}/note-${n}.md`,
    text: `Note ${n}.\n\n${line.repeat(Math.ceil(BYTES / line.length))}`.slice(0, BYTES),
  }));
  const w = await importWorld(t);
  const before = writtenBy(w);
  const id = await begins(w, '/imports', { kind: 'folder', input: { root, space: 'personal' } });
  const { report, tookMs, answerMs } = await endsBesideAChat(w, id, { mostMs: MOST_MS, chat: true });
  assert.equal((report['totals'] as { proposed: number }).proposed, FILES);
  assert.equal(w.provider.seen.length, 1, 'the import asked a model');
  sayMetric(t, 'import.files_ms', tookMs);
  sayMetric(t, 'import.files_answer_ms', answerMs);
  const after = writtenBy(w);
  if (before !== null && after !== null) sayMetric(t, 'import.files_written_bytes', after - before);
  assert.ok(tookMs < MOST_MS, `the import took ${Math.round(tookMs)} ms`);
});

const FILE = 'evals/test/import-long/files.test.ts';
const [FEW, MORE] = [400, 1_600];
/** Four times the files may write six times the bytes: what is written once for a whole import weighs little. */
const MOST_TIMES = 6;

test('import-load.writes: what is written grows with the number of files, and not with its square', async (t) => {
  if (process.platform !== 'linux') return t.skip(byCommand('only Linux counts what a process writes', FILE));
  const written: number[] = [];
  for (const count of [FEW, MORE]) {
    const root = folderOf(t, count, (n) => ({
      path: `notes/${n % 20}/note-${n}.md`,
      text: `Berth ${n} wants a new coat of paint.\n`,
    }));
    const w = await importWorld(t);
    const before = writtenBy(w) ?? 0;
    const id = await begins(w, '/imports', { kind: 'folder', input: { root, space: 'personal' } });
    const { report } = await endsBesideAChat(w, id, { mostMs: MOST_MS, chat: false });
    assert.equal((report['totals'] as { proposed: number }).proposed, count);
    written.push((writtenBy(w) ?? 0) - before);
  }
  const [few = 0, more = 0] = written;
  sayMetric(t, 'import.few_written_bytes', few);
  sayMetric(t, 'import.more_written_bytes', more);
  assert.ok(few > 0 && more < MOST_TIMES * few, `${FEW} files: ${few} bytes, ${MORE} files: ${more} bytes`);
});
