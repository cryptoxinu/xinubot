import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { ProposedProgram } from '@xinu/proto';
import { systemClock } from '../../src/clock.ts';
import { idMaker } from '../../src/ids.ts';
import { SandboxTrials } from '../../src/skills/trial.ts';
import { developerTools } from '../../src/tools/shell/developer.ts';
import type { SandboxRunner } from '../../src/tools/shell/runner.ts';
import { plainRunner } from '../support/plain-runner.ts';
import { ON_MAC, sandboxLab } from '../support/sandbox-lab.ts';

function start(t: TestContext, sandbox: SandboxRunner | null) {
  const root = mkdtempSync(join(tmpdir(), 'xinu-trial-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, '.trials');
  const trials = new SandboxTrials({
    ...{ sandbox: () => Promise.resolve(sandbox), folder, developer: developerTools() },
    newId: idMaker(systemClock),
  });
  const left = (): string[] => (existsSync(join(folder, 'jobs')) ? readdirSync(join(folder, 'jobs')) : []);
  const run = (path: string, text: string, more: Record<string, string> = {}): Promise<ProposedProgram> =>
    trials.run(
      new Map(Object.entries({ [path]: text, ...more }).map(([p, x]) => [p, Buffer.from(x)])),
      path,
      'b\na\n',
      new AbortController().signal,
    );
  return { run, left };
}

test('a trial gives the example to the script, tells how it ended and leaves nothing behind', async (t) => {
  const { run, left } = start(t, plainRunner);
  const path = 'scripts/a.sh';
  assert.deepEqual(await run(path, 'sort\n'), { path, trial: 'ended', exitCode: 0, wrote: 'a\nb' });
  assert.deepEqual(await run(path, 'echo no >&2; exit 3\n'), {
    path,
    trial: 'ended',
    exitCode: 3,
    wrote: 'no',
  });
  const beside = await run('b.mjs', "import { x } from './x.mjs';\nconsole.log(x);\n", {
    'x.mjs': 'export const x = 7;\n',
  });
  assert.deepEqual(beside, { path: 'b.mjs', trial: 'ended', exitCode: 0, wrote: '7' });
  const loud = await run(path, "printf '\\033[2Jx\\342\\200\\256y'; head -c 9000 /dev/zero | tr '\\0' z\n");
  assert.match(loud.wrote ?? '', /^\[2Jxyz+$/);
  assert.equal(loud.wrote?.length, 1500);
  assert.deepEqual(await run('scripts/data.bin', 'x'), { path: 'scripts/data.bin', trial: 'not_runnable' });
  assert.deepEqual(left(), []);
});

test('without the sandbox no script is tried', async (t) => {
  for (const sandbox of [null, { ...plainRunner, available: () => Promise.resolve(false) }]) {
    const { run, left } = start(t, sandbox);
    assert.deepEqual(await run('a.sh', 'id\n'), { path: 'a.sh', trial: 'no_sandbox' });
    assert.deepEqual(left(), []);
  }
});

test('script-gate: the trial has no network and no file of anybody', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const { run } = start(t, lab.sandbox);
  const net = await run('a.sh', '/usr/bin/curl -sS -m 5 http://127.0.0.1:9/ ; echo "ended $?"\n');
  assert.equal(net.trial, 'ended');
  assert.doesNotMatch(net.wrote ?? '', /ended 0/);
  const theirs = await run('a.sh', `ls ${lab.outside} && echo open\n`);
  assert.doesNotMatch(theirs.wrote ?? '', /open/);
  assert.notEqual(theirs.exitCode, 0);
});
