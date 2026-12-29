// At the owner's sitting only. No API key, saved prompts or access to the owner's daemon.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { programEnv } from '../../../daemon/src/runtime/claude-plan/lockdown.ts';
import { preflight } from './round.ts';
import { sitting, runtimeForSitting } from './sitting.ts';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import type { TestContext } from 'node:test';
import { promisify } from 'node:util';
import type { PlanDoor } from '../../../daemon/src/models/plan-door.ts';
import { programEntry, thisPlatform } from '../../../daemon/src/runtime/claude-plan/install.ts';
import { createSdkTransport } from '../../../daemon/src/runtime/claude-plan/sdk-transport.ts';
import { ownerRoot } from '../../../daemon/test/support/folders.ts';
import { keepLive, tasksFound } from '../../src/live-results.ts';
import { estimate, tasksLoad } from '../../src/live.ts';
import { drawFrom } from '../../src/tasks/draw.ts';
import { TASKS } from '../../src/tasks/manifest.ts';
import { playTask } from '../../src/tasks/play.ts';
import { runTask } from '../../src/tasks/run.ts';
import { type TaskResult, score } from '../../src/tasks/score.ts';
import { attended } from './plan.ts';
import { cleaned, table } from './play.ts';

async function ask(signal: AbortSignal, text: string): Promise<string> {
  process.stderr.write(text + ' ');
  const output = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
  const input = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  try {
    return (await input.question('', { signal })).trim();
  } finally {
    input.close();
    process.stderr.write('\n');
  }
}
async function login(signal: AbortSignal, door: PlanDoor, account: string) {
  await door.start(account);
  const state = door.signIn(account);
  if (state.step === 'waiting' && state.verificationUrl && state.takesCode && door.code) {
    process.stderr.write('Sign in to your plan at ' + state.verificationUrl + '\n');
    await door.code(account, await ask(signal, 'Claude code (hidden)'));
  }
  if (door.signIn(account).step !== 'signed_in') throw Error('No sign-in');
}

async function main() {
  if (process.env['CI'] || !process.stdin.isTTY || !process.stderr.isTTY || process.argv.length !== 2)
    throw Error('Use an attended terminal without arguments');
  const { id: roundId, seed, parts: all } = await preflight();
  const parts = all.filter((p) => p.route !== 'key');
  const ids = parts.map((p) => p.id);
  const startedAt = new Date().toISOString();
  const results: TaskResult[] = [];
  const found = () => tasksFound(results, ids, { seed, round: { id: roundId, part: 'plan' } });
  const save = () => keepLive('tasks-plan', found(), startedAt);
  const model = estimate(tasksLoad())[0]?.model ?? assert.fail('No model');
  await sitting(async (root, register, signal) => {
    const loginRoot = join(root, 'logins');
    const runtime = await runtimeForSitting(root);
    const executable = programEntry(runtime.dir, thisPlatform());
    let confirmed = false;
    console.log('Owner sitting on ' + model + ', XINU_SEED=' + seed);
    save();
    for (const { id, route } of parts) {
      signal.throwIfAborted();
      const result = await cleaned(async (cleaner) => {
        const t = cleaner as TestContext;
        const task = (TASKS[id] ?? assert.fail(id))(drawFrom(seed), ownerRoot(t));
        if (route === 'local') return score(task, await playTask(t, task, 'golden'));
        const plan = attended({
          loginRoot,
          model,
          executable,
          transport: await createSdkTransport(runtime.entry),
          async confirm(door, account) {
            register(async () => {
              await promisify(execFile)(executable, ['auth', 'logout'], {
                cwd: root,
                timeout: 30000,
                env: programEnv(
                  { PATH: process.env['PATH'], HOME: root, TMPDIR: root },
                  join(loginRoot, account),
                ),
              });
            });
            await login(signal, door, account);
            if (confirmed) return;
            const answer = await ask(
              signal,
              'My Claude plan covers this round. Paid extra use and training on my chats are off. Type yes to start.',
            );
            if (answer !== 'yes') throw Error('No plan-only confirmation');
            confirmed = true;
          },
        });
        const ended = await runTask(t, task, 'golden', undefined, plan);
        const scored = score(task, ended);
        if (scored.outcome === 'unmeasured') throw Error('The plan could not complete this turn');
        return scored;
      });
      results.push(result);
      console.log(table([result]));
      save();
    }
    process.exitCode = found().passed ? 0 : 1;
  });
}
try {
  await main();
} catch {
  console.error(
    'Plan round stopped. Use an attended terminal, XINU_TASK_ROUND_ID, access to the pinned Claude runtime and a plan with paid extra use off. No paid retry.',
  );
  process.exitCode = 2;
}
