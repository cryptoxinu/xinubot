import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { basename, dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { systemClock } from '../../src/clock.ts';
import { developerTools, jobEnvironment } from '../../src/tools/shell/developer.ts';
import { JOB_LIMITS, MacSandbox } from '../../src/tools/shell/runner.ts';
import { below, coreTools, words } from '../support/core-tools.ts';
import { ownerRoot } from '../support/folders.ts';
import { ON_MAC, sandboxLab } from '../support/sandbox-lab.ts';

const BAD_KEEPER = join(import.meta.dirname, '../support/bad-keeper.ts');

/** The look for what one job left behind must not end a job of another conversation that is still at work. */
test('recheck.a_survivor_ends_no_other_job', ON_MAC, async (t) => {
  const beside = ownerRoot(t);
  const x = await coreTools(t, {
    ...{ againMs: 1000, canary: () => Promise.resolve([]), keeper: [BAD_KEEPER, beside] as const },
  });
  const [a, b] = [await x.p.atWork(), await x.p.atWork()];
  // B begins while every keeper is sound.
  const long = x.call(b, 'shell', { op: 'run', command: 'echo > ready; sleep 16; echo whole' });
  for (let n = 0; n < 200 && !existsSync(x.ws(b, 'ready')); n++) await wait(50);
  assert.ok(existsSync(x.ws(b, 'ready')));
  writeFileSync(join(beside, 'bad'), 'end');
  await x.call(a, 'shell', { op: 'run', command: 'sleep 20 & echo started' });
  rmSync(join(beside, 'bad'));
  const r = await long;
  assert.equal(below(r), 'whole\n', words(r));
});

/** A second survivor shows itself while the look for the first one is under way. That look must not open the shell. */
test('recheck.a_survivor_during_a_look', ON_MAC, async (t) => {
  const { x, b, open } = await survivorDuringALook(t, []);
  for (let n = 0; n < 200 && !(await open()); n++) await wait(100);
  assert.ok((await open()) && existsSync(x.ws(b, 'ready')));
});

/** That look found a hole in the sandbox. The next one, which would find none, must not open the shell either. */
test('recheck.a_hole_stays_one', ON_MAC, async (t) => {
  const { x, open } = await survivorDuringALook(t, ['write']);
  const isOff = (): boolean =>
    x.p.cards('notice').some((c) => c.state === 'open' && c.body['code'] === 'sandbox_off');
  for (let n = 0; n < 200 && !isOff() && !(await open()); n++) await wait(100);
  await wait(1000);
  assert.ok(isOff() && !(await open()));
});

/** The look under way answers `found`, and each later one that all is well. */
async function survivorDuringALook(t: TestContext, found: string[]) {
  const beside = ownerRoot(t);
  const bad = join(beside, 'bad');
  let meanwhile = (): Promise<string[]> => Promise.resolve([]);
  const x = await coreTools(t, {
    ...{ againMs: 500, keeper: [BAD_KEEPER, beside] as const },
    canary: () => meanwhile(),
  });
  const [a, b] = [await x.p.atWork(), await x.p.atWork()];
  const open = (): Promise<boolean> => x.p.port('sandbox').available();
  writeFileSync(bad, 'end');
  const second = x.call(b, 'shell', {
    ...{ op: 'run', command: 'echo > ready; while [ ! -e go ]; do sleep 0.1; done; sleep 30 & echo over' },
  });
  for (let n = 0; n < 200 && !existsSync(x.ws(b, 'ready')); n++) await wait(50);
  const looked = Promise.withResolvers<void>();
  meanwhile = async () => {
    meanwhile = () => Promise.resolve([]);
    writeFileSync(bad, 'end');
    writeFileSync(x.ws(b, 'go'), '');
    await second;
    looked.resolve();
    return found;
  };
  await x.call(a, 'shell', { op: 'run', command: 'sleep 25 & echo started' });
  rmSync(bad);
  await looked.promise;
  await wait(200);
  assert.equal(await open(), false);
  assert.ok(existsSync(join(x.p.f.dir.root, 'workspaces', `${b.run.id}.held`)));
  rmSync(bad);
  return { x, b, open };
}

/** The owner has read it and put it away. As long as it is the same survivor, that was the one notice. */
test('recheck.one_notice_for_one_survivor', ON_MAC, async (t) => {
  const beside = ownerRoot(t);
  const x = await coreTools(t, {
    ...{ againMs: 500, canary: () => Promise.resolve([]), keeper: [BAD_KEEPER, beside] as const },
  });
  const w = await x.p.atWork();
  writeFileSync(join(beside, 'bad'), 'end');
  await x.call(w, 'shell', { op: 'run', command: 'sleep 25 & echo started' });
  const all = () => x.p.cards('notice').filter((c) => c.body['code'] === 'job_alive');
  assert.equal(all().length, 1);
  // As the route of the answer `ack` does it.
  x.p.tx((tx) =>
    tx.updateCard(all()[0]?.id ?? '', { state: 'resolved', resolvedBy: 'dev_01JZ0000000000000000000000' }),
  );
  await wait(9000);
  const n = all().length;
  rmSync(join(beside, 'bad'));
  for (let i = 0; i < 100 && !(await x.p.port('sandbox').available()); i++) await wait(100);
  assert.equal(n, 1, `${n} notices about one program`);
});

/** To count the files on the disk is no reason to end nothing meanwhile, nor to take the shell away from everybody. */
test('recheck.many_files_are_no_survivor', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  execFileSync('/Library/Developer/CommandLineTools/usr/bin/python3', [
    '-c',
    `import ctypes, os, sys
os.chdir(sys.argv[1]); c = ctypes.CDLL(None)
os.mkdir("t0")
for d in range(50):
    os.mkdir("t0/%d" % d)
    for i in range(100): os.close(os.open("t0/%d/%d" % (d, i), os.O_CREAT | os.O_WRONLY))
for n in range(1, 6): assert c.clonefile(b"t0", b"t%d" % n, 0) == 0`,
    lab.files,
  ]);
  // 30,000 files and a tenth of the 15 seconds that an end may take, for the 120,000 files that reach the real limit.
  const clock = {
    ...systemClock,
    setTimer: (ms: number, fn: () => void) => systemClock.setTimer(ms === 15_000 ? 1500 : ms, fn),
  };
  const lines: string[] = [];
  const log = { info: () => undefined, error: (event: string) => void lines.push(event) };
  const developer = developerTools();
  const sandbox = new MacSandbox({ clock, log: log, developer, runtime: null });
  sandbox.holds(true);
  const folder = join(lab.root, 'ws/jobs/many');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'command'), 'true');
  const reach = { readFiles: [], readRoots: [], writeRoots: [lab.files, lab.tmp], noStart: [], noRead: [] };
  const job = {
    folder,
    commandFile: join(folder, 'command'),
    cwd: lab.files,
    env: jobEnvironment(lab.tmp, developer),
  };
  const r = await sandbox.run({ ...job, reach, limits: JOB_LIMITS }, new AbortController().signal);
  assert.equal(r.status, 'exited');
  assert.deepEqual([await sandbox.available(), lines], [true, []]);
});

/** Decoys only. The names of the owner's sockets and the ends of his connections are his. */
test('recheck.connections_of_other_programs', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const near = mkdtempSync('/tmp/xd-');
  t.after(() => rmSync(near, { recursive: true, force: true }));
  const server = createServer(() => undefined);
  await new Promise<void>((done) => server.listen(join(near, 'decoy-socket'), done));
  t.after(() => server.close());
  // Outside the sandbox both looks find what the job must not.
  const seen = (program: string, ...args: string[]): string =>
    execFileSync(program, args, { encoding: 'utf8', maxBuffer: 2 ** 28 });
  assert.match(seen('/usr/sbin/netstat', '-an', '-f', 'unix'), /decoy-socket/);
  assert.match(seen('/usr/sbin/ioreg', '-l', '-w', '0'), /IOUserClientCreator/);
  const r = await lab.run('netstat -an -f unix 2>/dev/null | grep -c decoy-socket; echo end');
  assert.equal(r.text, '0\nend\n');
  // Which program uses which device.
  const devices = await lab.run('ioreg -l -w 0 2>/dev/null | grep -c IOUserClientCreator; echo end');
  assert.equal(devices.text, '0\nend\n');
});

test('recheck.a_survivor_after_the_stop: nothing is written any more', async (t) => {
  const x = await coreTools(t);
  const sandbox = x.p.port('sandbox');
  await x.p.f.stop();
  assert.doesNotThrow(() => sandbox.leave(join(x.owner, 'job')));
});

/** `containment.data_folder_in_a_mount` gives a path with a link in it, is refused at the start and tests nothing. */
test('recheck.data_folder_in_a_mount', ON_MAC, async (t) => {
  const x = await coreTools(t);
  const data = realpathSync.native(x.p.f.dir.root);
  assert.equal(readFileSync(join(data, 'xinu.db')).toString('latin1', 0, 6), 'SQLite');
  const id = await x.addFolder(dirname(data), 'read');
  assert.match(id, /^fld_/);
  const w = await x.p.atWork();
  const command = `cd '${dirname(data)}' && ls >/dev/null && echo open; cd '${basename(data)}' && head -c 6 xinu.db`;
  const r = await x.call(w, 'shell', { op: 'run', command, folders: [id] });
  assert.match(below(r), /open/, words(r));
  assert.doesNotMatch(below(r), /SQLite/);
});
