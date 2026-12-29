// At the owner's sitting only. No API key, saved prompts or access to the owner's daemon.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import type { TestContext } from 'node:test';
import { parseArgs } from 'node:util';
import type { PlanDoor } from '../../../daemon/src/models/plan-door.ts';
import {
  programEntry,
  thisPlatform,
  verifyInstalled,
} from '../../../daemon/src/runtime/claude-plan/install.ts';
import { createSdkTransport } from '../../../daemon/src/runtime/claude-plan/sdk-transport.ts';
import { onEnd } from '../../../daemon/test/support/on-end.ts';
import { ownerRoot } from '../../../daemon/test/support/folders.ts';
import { keepLive, tasksFound } from '../../src/live-results.ts';
import { estimate, tasksLoad } from '../../src/live.ts';
import { partsOfRound } from '../../src/task-round.ts';
import { drawFrom, seedOfRun } from '../../src/tasks/draw.ts';
import { TASKS } from '../../src/tasks/manifest.ts';
import { playTask } from '../../src/tasks/play.ts';
import { runTask } from '../../src/tasks/run.ts';
import { type TaskResult, score } from '../../src/tasks/score.ts';
import { attended } from './plan.ts';
import { broken, cleaned, table } from './play.ts';

async function ask(text: string): Promise<string> {
  process.stderr.write(text + ' ');
  const output = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
  const input = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  try {
    return (await input.question('')).trim();
  } finally {
    input.close();
    process.stderr.write('\n');
  }
}
async function login(door: PlanDoor, account: string) {
  await door.start(account);
  const state = door.signIn(account);
  if (state.step === 'waiting' && state.verificationUrl && state.takesCode && door.code) {
    process.stderr.write('Sign in to your plan at ' + state.verificationUrl + '\n');
    await door.code(account, await ask('Claude code (hidden)'));
  }
  if (door.signIn(account).step !== 'signed_in') throw Error('No sign-in');
}

async function main() {
  const {
    values: { data },
  } = parseArgs({ options: { data: { type: 'string' } } });
  if (process.env['CI'] || !process.stdin.isTTY || !process.stderr.isTTY || !data || !isAbsolute(data))
    throw Error('Use a terminal at the owner sitting with --data <absolute Xinu data folder>.');
  const parts = partsOfRound().filter((p) => p.route !== 'key');
  const ids = parts.map((p) => p.id);
  const last = parts.findLast((p) => p.route === 'plan' && !p.waiting)?.id;
  const seed = seedOfRun();
  const startedAt = new Date().toISOString();
  const results: TaskResult[] = [];
  const found = () => tasksFound(results, ids, { seed });
  const save = () => keepLive('tasks-plan', found(), startedAt);
  const model = estimate(tasksLoad())[0]?.model ?? assert.fail('No model');
  const loginRoot = mkdtempSync(join(tmpdir(), 'xinu-eval-plan-'));
  let confirmed = false;
  try {
    console.log('Owner sitting on ' + model + ', XINU_SEED=' + seed);
    save();
    for (const { id, waiting, route } of parts) {
      const result = await cleaned(async (cleaner) => {
        const t = cleaner as TestContext;
        const task = (TASKS[id] ?? assert.fail(id))(drawFrom(seed), ownerRoot(t));
        if (waiting || task.waitingFor) return broken(id, 'waiting for ' + (task.waitingFor ?? waiting));
        if (route === 'local') return score(task, await playTask(t, task, 'golden'));
        const runtime = await verifyInstalled({ dataDir: data });
        if (!runtime.ready) throw Error(runtime.reason);
        let complete = false;
        const plan = attended({
          loginRoot,
          model,
          executable: programEntry(runtime.dir, thisPlatform()),
          transport: await createSdkTransport(runtime.entry),
          async confirm(door, account) {
            onEnd(t, async () => {
              if (!complete || id === last) await door.signOut(account);
            });
            await login(door, account);
            if (confirmed) return;
            const answer = await ask(
              'My Claude plan covers this round. Paid extra use and training on my chats are off. Type yes to start.',
            );
            if (answer !== 'yes') throw Error('No plan-only confirmation');
            confirmed = true;
          },
        });
        const ended = await runTask(t, task, 'golden', undefined, plan);
        const scored = score(task, ended);
        complete = scored.outcome !== 'unmeasured';
        if (!complete) throw Error('The plan could not complete this turn');
        return scored;
      });
      results.push(result);
      console.log(table([result]));
      save();
    }
    process.exitCode = found().passed ? 0 : 1;
  } finally {
    rmSync(loginRoot, { recursive: true, force: true });
  }
}
try {
  await main();
} catch {
  console.error(
    'Plan round stopped. Use an attended terminal, --data <absolute Xinu folder>, a verified Claude runtime and a plan with paid extra use off. No paid retry.',
  );
  process.exitCode = 2;
}
