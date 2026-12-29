import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { searchFolder } from '../../src/memory/purge/files.ts';
import { memoryStart } from '../support/memory-start.ts';
import { NO_LABELS, tempRoot } from '../support/temp-store.ts';

test('purge.files: a file that its program deletes during the search does not end the purge', async (t) => {
  const root = tempRoot(t);
  const folder = join(root, 'workspaces');
  mkdirSync(folder, { recursive: true });
  const [stays, going] = [join(folder, 'stays'), join(folder, 'going')];
  writeFileSync(stays, 'the word marzipan');
  const find = (text: unknown): string | null =>
    typeof text === 'string' && text.includes('marzipan') ? text : null;
  const search = () => searchFolder(root, { name: 'workspaces/' }, find, (x) => x);
  // Most rounds take it away between the look at its size and the reading.
  for (let round = 0; round < 200; round += 1) {
    writeFileSync(going, 'nothing');
    const [found] = await Promise.all([
      search(),
      stat(going).then(() => {
        rmSync(going);
      }),
    ]);
    assert.deepEqual(
      found.map((f) => f.ref),
      [`file:at:${Buffer.from('workspaces/stays').toString('hex')}`],
    );
  }
});

test('purge.files: a document that goes lets go of the file of each of its versions', async (t) => {
  const x = await memoryStart(t);
  const bytes = Buffer.from('The lease of the shed.');
  const [doc, thread] = [`doc_${'0'.repeat(26)}`, x.chat()];
  const { sha256 } = x.tx((tx) => {
    const blobs = x.port('blobs');
    const put = blobs.putIn(tx, bytes, { mediaType: 'text/plain', origin: 'agent', labels: NO_LABELS });
    // One for the version, and one for somebody else who has the same file.
    for (let i = 0; i < 2; i += 1) blobs.addRef(tx, put.sha256);
    tx.prepare(
      `INSERT INTO documents (id, thread_id, run_id, bot, space, kind, title, style_digest, current, state, created_at)
       VALUES (?, ?, 'run', 'primary', 'work', 'letter', 'The shed', '', 1, 'finished', 0)`,
    ).run([doc, thread]);
    tx.prepare(
      `INSERT INTO doc_versions (doc_id, n, made_by, sha256, format, finished, labels, tree, fields, findings, created_at)
       VALUES (?, 1, 'run', ?, 'pdf', 1, ?, '[]', '{}', '[]', 0)`,
    ).run([doc, put.sha256, JSON.stringify(NO_LABELS)]);
    return put;
  });
  const p = x.port('purger');
  const g = await p.gather([doc]);
  await p.written(x.tx((tx) => p.begin(tx, g, false)));
  await p.idle();
  assert.equal(x.count('SELECT count(*) FROM documents') + x.count('SELECT count(*) FROM doc_versions'), 0);
  assert.equal(x.count('SELECT refs FROM blobs WHERE sha256 = ?', sha256), 1);
});
