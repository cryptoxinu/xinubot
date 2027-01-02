import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { refusal } from './writer.ts';

const here = import.meta.dirname;
const folder = (t: TestContext): string => {
  const made = mkdtempSync(join(tmpdir(), 'e14-'));
  t.after(() => rmSync(made, { recursive: true, force: true }));
  return made;
};
const writer = (args: string[], input: string) =>
  spawnSync(process.execPath, [join(here, 'writer.ts'), ...args], { input, encoding: 'utf8' });

test('watch.finds', async (t) => {
  const at = folder(t);
  for (const plant of ['nothing', 'argument', 'environment'] as const) {
    const secret = randomBytes(32).toString('base64url');
    const [hits, end] = [join(at, `${plant}.hits`), join(at, `${plant}.end`)];
    const watch = spawn(join(here, 'watch-args.sh'), [hits, end], { stdio: ['pipe', 'pipe', 'inherit'] });
    watch.stdin.end(`${secret}\n`);
    const child = spawn(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 1500)', plant === 'argument' ? secret : 'x'],
      {
        env: plant === 'environment' ? { E14: secret } : {},
      },
    );
    await new Promise((done) => child.on('exit', done));
    writeFileSync(end, '');
    const code = await new Promise((done) => watch.on('exit', done));
    const found = readFileSync(hits, 'utf8');
    assert.equal(code, plant === 'nothing' ? 0 : 1, plant);
    assert.equal(found !== '', plant !== 'nothing', plant);
    assert.ok(!found.includes(secret));
  }
});

test('writer.refuses', (t) => {
  const at = folder(t);
  const good = `good ${statSync(at).dev}`;
  assert.equal(refusal(at, good), null);
  for (const [name, place, word] of [
    ['no word', at, ''],
    ['another word', at, 'fine'],
    ['another volume', at, `good ${statSync(at).dev + 1}`],
    ['a missing folder', join(at, 'gone'), good],
  ] as const) {
    const run = writer(['write', place], `${word}\n`);
    assert.equal(run.status, 2, name);
    assert.match(run.stdout, /^refused: /, name);
    assert.ok(!existsSync(join(at, 'gone')) && readdirSync(at).length === 0, name);
  }
});

test('what the writer told is there afterwards', (t) => {
  const at = folder(t);
  const run = writer(['write', at], `good ${statSync(at).dev}\nstop\n`);
  assert.equal(run.status, 0, run.stdout);
  const told = [...run.stdout.matchAll(/^told (\d+)$/gm)].length;
  assert.ok(told > 0);
  assert.equal(writer(['last', at], '').stdout, `last ${told} ok\n`);
});
