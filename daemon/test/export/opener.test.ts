import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { type TestContext, test } from 'node:test';
import { exportLab, newExportKey } from '../support/export-lab.ts';

const PROGRAM = join(import.meta.dirname, '../../src/export/opener.ts');

/** Runs it as Xinu Host does. `before`: between its first line and the key. */
async function run(
  args: string[],
  key: string,
  before: (kill: () => void) => void = () => {},
): Promise<{ code: number | null; said: Record<string, unknown>[]; stderr: string }> {
  const child = spawn(process.execPath, [PROGRAM, ...args], { stdio: 'pipe' });
  const said: Record<string, unknown>[] = [];
  let stderr = '';
  child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
  const closed = once(child, 'close') as Promise<[number | null]>;
  const lines = createInterface({ input: child.stdout });
  lines.on('line', (line) => said.push(JSON.parse(line) as Record<string, unknown>));
  await once(lines, 'line');
  before(() => child.kill('SIGTERM'));
  child.stdin.end(key);
  const [code] = await closed;
  return { code, said, stderr };
}

async function made(t: TestContext): Promise<{ folder: string; file: string; key: string }> {
  const lab = await exportLab(t);
  const key = await newExportKey();
  await lab.say(lab.chat('work', 'Plans'), 'the words');
  const file = join(lab.outside, 'work.tar.age');
  await lab.make('work', { to: file, recipients: [key.recipient] });
  return { folder: lab.outside, file, key: key.text };
}

test('export.opener: Xinu Host opens an export with a program of its own', async (t) => {
  const { folder, file, key } = await made(t);
  const to = join(folder, 'opened');
  const { code, said, stderr } = await run([file, to], `${key}\n`);
  assert.deepEqual([code, said[0], said.length, stderr], [0, { ready: true }, 2, '']);
  assert.equal(said[1]?.['space'], 'work');
  assert.ok(existsSync(join(to, 'Start Here.html')));
});

test('export.opener: another key and an end from outside leave nothing, and say why', async (t) => {
  const { folder, file, key } = await made(t);
  const before = readdirSync(folder);
  const other = await newExportKey();
  const wrong = await run([file, join(folder, 'opened')], other.text);
  assert.deepEqual([wrong.code, wrong.said[1]], [1, { error: 'This key belongs to another export.' }]);
  const ended = await run([file, join(folder, 'opened')], key, (kill) => kill());
  assert.deepEqual([ended.code, ended.said[1]], [1, { error: 'It was stopped, and nothing is left of it.' }]);
  assert.deepEqual(readdirSync(folder), before);
  assert.ok(![...wrong.said, ...ended.said].some((s) => JSON.stringify(s).includes(key)));
});
