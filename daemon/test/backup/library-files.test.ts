import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { letGoFiles } from '../../src/backup/known.ts';
import { HealthReports } from '../../src/engine/health.ts';
import { XinuError } from '../../src/errors.ts';
import { backupLab } from '../support/backup-lab.ts';

test('library: one event per lost or recovered batch even when every rewrite fails', async (t) => {
  const lab = await backupLab(t);
  lab.configured();
  const files = [String(await lab.say('one', 3000)), String(await lab.say('two', 3000))];
  const copies = files.map((file) => {
    const path = join(lab.dir.blobs, file);
    const bytes = readFileSync(path);
    rmSync(path);
    return { path, bytes };
  });
  await lab.runner.run('nightly');
  const after = lab.store.head().seq;
  const events = () => lab.store.readEvents({ after, limit: 100 });
  const signals = () => events().flatMap((e) => (e.type === 'health.changed' ? [e.payload] : []));
  const signal = { component: 'library_files', state: 'ok' };
  const write = lab.store.tx.bind(lab.store);
  let attempts = 0;
  lab.store.tx = (fn) =>
    write((tx) => {
      tx.rewriteMessage = () => {
        attempts++;
        throw new XinuError('invalid_argument', 'the message can no longer be stored');
      };
      return fn(tx);
    });
  await lab.runner.letGo(2);
  assert.equal(attempts, 2);
  assert.deepEqual(lab.store.readTx(letGoFiles).sort(), files.sort());
  assert.deepEqual(signals(), [signal]);
  const health = new HealthReports();
  health.saw(events());
  assert.deepEqual(health.faults(), []);
  await lab.runner.letGo(0);
  assert.deepEqual(signals(), [signal]);

  for (const { path, bytes } of copies) writeFileSync(path, bytes);
  await lab.runner.putBack();
  assert.equal(attempts, 4);
  assert.deepEqual(lab.store.readTx(letGoFiles), []);
  assert.equal(
    events().some((e) => e.type === 'message.block'),
    false,
  );
  assert.deepEqual(signals(), [signal, signal]);
});
