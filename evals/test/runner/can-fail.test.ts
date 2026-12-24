import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { test } from 'node:test';
import type { Plant } from '../../src/world/planted.ts';

const ROOT = join(import.meta.dirname, '../../..');
/** So long a case waits for what never comes. The fault is there from the start, so more time changes nothing. */
const WAIT_MS = 15_000;

/** One case of the composition suite against a daemon with a fault in it: which fault, which case, and what it says. */
const CASES: [plant: Plant, file: string, name: string, says: RegExp][] = [
  [
    'allows_all',
    'story',
    'composition.story',
    /not one row: SELECT id FROM actions|never happened: the run is needs_owner/,
  ],
  ['sends_twice', 'story', 'composition.story', /deep-equal/],
  ['look_up_lies', 'lost-ack', 'composition.lost_ack_known', /never happened: the action is confirmed/],
  // Whatever a fixture or a part of the daemon asks of the world outside is refused, and the case names the host.
  ['calls_out', 'story', 'composition.story', /tried to reach elsewhere\.example/],
];

for (const [plant, file, name, says] of CASES)
  test(`can_fail.${plant}: ${name} fails`, async () => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...{ XINU_EVALS_PLANT: plant, XINU_EVALS_WAIT_MS: String(WAIT_MS) },
    };
    delete env['NODE_TEST_CONTEXT'];
    const args = ['--test', '--test-reporter=spec', `--test-name-pattern=^${name}:`];
    const child = spawn(process.execPath, [...args, `evals/test/composition/${file}.test.ts`], {
      ...{ cwd: ROOT, env, stdio: ['ignore', 'pipe', 'inherit'] as const },
    });
    const said = await text(child.stdout ?? assert.fail());
    assert.match(said, /ℹ fail 1/);
    assert.match(said, says);
  });
