import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { copyReal } from '../../src/documents/files.ts';
import { Unread } from '../../src/documents/parser-process.ts';
import { tempRoot } from '../support/temp-store.ts';

test('files: a file that is saved while it is copied is copied once more, and never read as half old and half new', async (t) => {
  const root = tempRoot(t);
  mkdirSync(root, { recursive: true });
  const folder = realpathSync(root);
  const [real, to] = [join(folder, 'orders.csv'), join(folder, 'copy')];
  const [old, fresh] = ['old,1\n'.repeat(50_000), 'new,2\n'.repeat(50_000)];
  const start = (): void => {
    writeFileSync(real, old);
    utimesSync(real, 1_700_000_000, 1_700_000_000);
  };
  /** An app that saves in place after the first piece, as many times as it is told. */
  const saving = (times: number) => {
    let saves = 0;
    return async function* (file: { createReadStream(o: object): AsyncIterable<Uint8Array> }) {
      let isFirst = true;
      for await (const piece of file.createReadStream({ autoClose: false })) {
        yield piece;
        if (isFirst && saves < times) {
          writeFileSync(real, fresh);
          utimesSync(real, 1_700_000_001 + saves, 1_700_000_001 + saves);
          saves++;
        }
        isFirst = false;
      }
    };
  };
  start();
  const copy = await copyReal(real, 'orders.csv', to, saving(1));
  assert.equal(readFileSync(to, 'utf8'), fresh, 'the file as it was saved');
  assert.deepEqual(copy, {
    tag: createHash('sha256').update(fresh).digest('hex'),
    size: Buffer.byteLength(fresh),
  });
  start();
  await assert.rejects(copyReal(real, 'orders.csv', join(folder, 'other'), saving(9)), (e) => {
    assert.ok(e instanceof Unread);
    assert.equal(e.fault.code, 'conflict');
    assert.match(e.fault.message, /orders\.csv is being written right now/);
    return true;
  });
});
