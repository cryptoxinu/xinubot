import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { type RunningProgram, findStop, runningPrograms } from '../../src/commands/stop-program.ts';

const SECOND = '/Applications/Second/Xinu Host.app/Contents/MacOS';
const account = userInfo().uid;
const host = (more: Partial<RunningProgram> = {}): RunningProgram => ({
  ...{ pid: 10, account, startedAt: 500, path: `${SECOND}/Xinu Host` },
  ...more,
});

function folder(t: TestContext) {
  const data = mkdtempSync(join(tmpdir(), 'xinu-stop-'));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const records = join(data, 'run', 'processes');
  mkdirSync(records, { recursive: true });
  const usual = join(data, 'usual-stop');
  return {
    usual,
    install: () => writeFileSync(usual, ''),
    record: (name: string, text: string) => writeFileSync(join(records, `${name}.json`), text),
    find: (...programs: RunningProgram[]) =>
      findStop({ data, usual, programs: () => Promise.resolve(programs) }),
  };
}
const written = (more: object = {}): string =>
  JSON.stringify({ ...{ pid: 10, startedAt: 500, role: 'host', group: false }, ...more });

test('stop.elsewhere: the Xinu Host that runs is stopped where it lies', async (t) => {
  const f = folder(t);
  f.install();
  f.record('9', '{'); // one that nobody can read hides no other
  f.record('10', written());
  assert.equal(await f.find(host({ pid: 3, path: '/bin/sleep' }), host()), `${SECOND}/xinu-stop`);
});

test('stop.elsewhere: a program that is only called so is not ours', async (t) => {
  const others: [string, RunningProgram, string][] = [
    ['no record', host(), written({ pid: 11 })],
    ['its number went to another', host({ startedAt: 501 }), written()],
    ['another account', host({ account: account + 1 }), written()],
    ['the record of another part', host(), written({ role: 'daemon' })],
    [
      'another program',
      host({ path: '/Applications/Not Xinu Host.app/Contents/MacOS/Xinu Host' }),
      written(),
    ],
  ];
  for (const [name, program, record] of others) {
    const f = folder(t);
    f.record('10', record);
    await assert.rejects(
      f.find(program),
      { exit: 1, message: /not installed|nothing shows that it is yours/ },
      name,
    );
    // The command in the usual place looks for itself and says what it leaves.
    f.install();
    assert.equal(await f.find(program), f.usual, name);
  }
});

test('stop.elsewhere: nothing runs, or nobody can say what does', async (t) => {
  const f = folder(t);
  await assert.rejects(f.find(), { exit: 1, message: /not installed/ });
  await assert.rejects(f.find(host()), {
    message: /runs from \/Applications\/Second\/Xinu Host\.app, and nothing/,
  });
  f.install();
  const blind = findStop({
    data: f.usual,
    usual: f.usual,
    programs: () => Promise.reject(new Error('no ps')),
  });
  assert.equal(await blind, f.usual);
});

const skip = process.platform === 'darwin' ? false : 'needs macOS';
test(
  'stop.elsewhere: the list of this Mac names a program, its account and its start',
  { skip },
  async () => {
    const [own] = (await runningPrograms()).filter((p) => p.pid === process.pid);
    assert.equal(own?.account, account);
    assert.match(own.path, /node/);
    assert.ok(Math.abs(own.startedAt - (Date.now() / 1000 - process.uptime())) < 5);
  },
);
