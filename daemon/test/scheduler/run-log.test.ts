import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { RunLog } from '../../src/scheduler/run-log.ts';
import { tempStore } from '../support/temp-store.ts';

test('run_log.close: what is being written is there when it closes, and nothing is written after that', async (t) => {
  const s = tempStore(t);
  const folder = join(s.dir.root, 'logs', 'automations');
  const file = join(folder, 'primary', 'shop.jsonl');
  const log = new RunLog({ store: () => s.store, clock: s.clock }, folder);
  const ended = (key: string): unknown =>
    s.store.tx((x) =>
      x
        .prepare(
          `INSERT INTO occurrences (id, bot, automation, trigger_key, due_at, state, ended_at, created_at)
           VALUES (?, 'primary', 'shop', ?, 1, 'done', ?, 1)`,
        )
        .run([s.newId('occ'), key, s.clock.now()]),
    );
  await log.more();
  ended('one');
  void log.more();
  await log.close();
  assert.equal(readFileSync(file, 'utf8').trim().split('\n').length, 1);

  rmSync(folder, { recursive: true });
  ended('two');
  await log.more();
  await log.renew();
  assert.equal(existsSync(folder), false);
  log.open();
  await log.renew();
  assert.equal(readFileSync(file, 'utf8').trim().split('\n').length, 2);
});
