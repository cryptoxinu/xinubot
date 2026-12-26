import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { type RunningProgram, findStop, runningPrograms } from '../../src/commands/stop-program.ts';
import { onMac } from '../../../tools/src/skips.ts';

const account = userInfo().uid;
const host = (more: Partial<RunningProgram> = {}): RunningProgram => ({
  ...{
    pid: 10,
    account,
    startedAt: 500,
    path: '/Applications/Second/Xinu Host.app/Contents/MacOS/Xinu Host',
  },
  ...more,
});

function folder(t: TestContext) {
  const data = mkdtempSync(join(tmpdir(), 'xinu-stop-'));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const records = join(data, 'run', 'processes');
  mkdirSync(records, { recursive: true });
  const usual = join(data, 'usual-stop');
  const app = join(data, 'Büro A', 'Xinu Host.app', 'Contents', 'MacOS');
  mkdirSync(app, { recursive: true });
  return {
    ...{ data, usual, app },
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
  const running = host({ path: join(f.app, 'Xinu Host') });
  const find = () => f.find(host({ pid: 3, path: '/bin/sleep' }), running);
  assert.equal(await find(), f.usual, 'its folder was emptied since it was started');
  writeFileSync(join(f.app, 'xinu-stop'), '');
  assert.equal(await find(), join(f.app, 'xinu-stop'));
});
test('stop.elsewhere: one that is ours and has no Stop anywhere is named', async (t) => {
  const f = folder(t);
  f.record('10', written());
  await assert.rejects(f.find(host()), { message: /in \/Applications\/Second\/Xinu Host\.app is without/ });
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

const skip = process.platform !== 'darwin' && onMac('needs macOS');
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
test('stop.elsewhere: a folder is found by its name in any language', { skip }, async (t) => {
  const f = folder(t);
  const path = join(realpathSync(f.app), 'Xinu Host');
  copyFileSync('/bin/sleep', path);
  const child = spawn(path, ['60'], { stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  await new Promise((resolve, reject) => child.once('spawn', () => resolve(null)).once('error', reject));
  const [own] = (await runningPrograms()).filter((p) => p.pid === child.pid);
  assert.equal(own?.path.normalize(), path.normalize());
  writeFileSync(join(dirname(path), 'xinu-stop'), '');
  f.record('1', written({ pid: child.pid, startedAt: own?.startedAt }));
  const found = await findStop({ data: f.data, usual: f.usual });
  assert.equal(found.normalize(), join(dirname(path), 'xinu-stop').normalize());
});
