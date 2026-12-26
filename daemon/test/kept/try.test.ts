import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { until } from '../support/model-lab.ts';
import { killOnEnd } from '../support/on-end.ts';
import { tempRoot } from '../support/temp-store.ts';

test('kept.try: Ctrl-C while the made-up data is being made leaves nothing of it', async (t) => {
  const room = join(dirname(tempRoot(t)), 'room');
  mkdirSync(room);
  const child = spawn(process.execPath, [join(import.meta.dirname, 'try.ts')], {
    stdio: ['pipe', 'ignore', 'pipe'],
    env: { ...process.env, TMPDIR: room },
  });
  killOnEnd(t, child);
  let said = '';
  child.stderr.setEncoding('utf8').on('data', (text: string) => (said += text));
  const ended = new Promise<number | null>((resolve) => child.once('close', resolve));
  await until('its data', () => readdirSync(room).length > 0, 60_000);
  child.kill('SIGINT');
  assert.equal(await ended, 0, said);
  assert.deepEqual(readdirSync(room), []);
});
