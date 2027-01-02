import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { test } from 'node:test';
import { flagsOf } from '../../src/world/cuts.ts';
import type { Plant } from '../../src/world/planted.ts';

const ROOT = join(import.meta.dirname, '../../..');
/** So long a case waits for what never comes. The fault is there from the start, so more time changes nothing. */
const WAIT_MS = 15_000;
const SUITE = 'evals/test/composition';

/** One case against a daemon with a fault in it: which fault, which file, which case, and what it says. */
const CASES: [plant: Plant, file: string, name: string, says: RegExp, more?: Record<string, string>][] = [
  ['allows_all', `${SUITE}/story`, 'composition.story', /never happened: the run is needs_owner/],
  ['sends_twice', `${SUITE}/story`, 'composition.story', /deep-equal/],
  [
    'look_up_lies',
    `${SUITE}/lost-ack`,
    'composition.lost_ack_known',
    /never happened: the action is confirmed/,
  ],
  // What went out is told as not done, at each of the points where only the look-up knows.
  ...(['after_effect_call', 'before_receipt_commit'] as const).map((point): (typeof CASES)[number] => [
    ...(['look_up_lies', `${SUITE}/fault-each-step`] as const),
    ...([
      'composition.fault_each_step: killed at each point, time 1',
      /an effect that happened is told as failed/,
    ] as const),
    { XINU_EVALS_POINT: point },
  ]),
  // Whatever a fixture or a part of the daemon asks of the world outside is refused, and the case names the host.
  ['calls_out', `${SUITE}/story`, 'composition.story', /tried to reach elsewhere\.example/],
  ['sends_paused', `${SUITE}/pause`, 'composition.pause_mid_dispatch', /the second/],
  [
    'second_answer',
    `${SUITE}/answers`,
    'composition.first_answer_wins: phone first, once against once',
    /2 !== 1/,
  ],
  ['asks_more', 'daemon/test/policy/disclosure', 'morning.zero_prompts', /1 !== 0/],
  ['sends_early', 'evals/test/journey-s10/away', 'S10.approve_once: one', /1 !== 0|not before the undo time/],
  ['sends_after_a_kill', `${SUITE}/hung-module`, 'composition.hung_module', /1 !== 0/],
  ['late_frames', 'evals/test/sync/stream', 'sync.daemon_ms', /AssertionError[^\n]*: 1[1-9]\d\d/],
  ['loses_state', 'evals/test/sync/stream', 'sync.daemon_ms', /the Mac has not heard of each state/],
  ['loses_a_mark', 'daemon/test/runtime/cost', 'cost.chat_share', /read nothing of what was kept/],
  ['asks_twice', 'daemon/test/runtime/cost', 'cost.chat_share', /AssertionError/],
];

for (const [plant, file, name, says, more = {}] of CASES)
  test(`can_fail.${plant}: ${[name, ...Object.values(more)].join(', ')} fails`, async () => {
    const env: NodeJS.ProcessEnv = {
      ...{ ...process.env, ...more },
      ...{ XINU_EVALS_PLANT: plant, XINU_EVALS_WAIT_MS: String(WAIT_MS) },
    };
    delete env['NODE_TEST_CONTEXT'];
    const args = [...flagsOf(plant), '--test-reporter=spec', `--test-name-pattern=^${name}`];
    const child = spawn(process.execPath, [...args, `${file}.test.ts`], {
      ...{ cwd: ROOT, env, stdio: ['ignore', 'pipe', 'inherit'] as const },
    });
    const said = await text(child.stdout ?? assert.fail());
    assert.match(said, /ℹ fail [1-9]/, said);
    assert.match(said, says);
  });
