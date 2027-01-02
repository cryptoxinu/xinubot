import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { ROOT } from '../../src/lib.ts';
import { cleanEnv, scratchDir, scratchRepo } from '../helpers.ts';
import { onMac } from '../../src/skips.ts';

const SCRIPT = join(ROOT, 'scripts', 'owner-setup.sh');

/** A home with a Node of the login shell that is too old, and one more at the place of `version`. */
function home(
  t: TestContext,
  version: string,
  node: string | null,
  runs = 'echo "started $*"; head -n 1 "$1"',
) {
  const dir = scratchDir(t);
  const program = (path: string, says: string): void => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `#!/bin/bash\n${says}\n`);
    chmodSync(path, 0o755);
  };
  program(join(dir, 'bin', 'node'), 'echo v20.0.0; echo "the wrong one" >&2');
  const place = join(dir, '.nvm', 'versions', 'node', `v${version}`, 'bin', 'node');
  if (node === null) program(place, `[ "$1" = --version ] && echo v${version} && exit; ${runs}`);
  else {
    mkdirSync(dirname(place), { recursive: true });
    symlinkSync(node, place);
  }
  return cleanEnv({ HOME: dir, PATH: `${join(dir, 'bin')}:/usr/bin:/bin:/usr/sbin:/sbin` });
}
const start = (cwd: string, env: NodeJS.ProcessEnv, ...args: string[]) =>
  spawnSync('/bin/bash', [SCRIPT, ...args], { cwd, env, encoding: 'utf8', input: '' });

test('owner-setup.entrance: it finds the Node of the repository, and never takes that of the login shell', (t) => {
  // No machine has this version but the home of this test.
  const repo = scratchRepo(t);
  repo.write('.node-version', '99.4.0\n');
  repo.write('tools/package.json', '{}');
  repo.write('tools/src/owner-setup/main.ts', '// what was audited\n');
  const audited = repo.commit('one');
  repo.write('tools/src/owner-setup/main.ts', '// what came later\n');
  repo.commit('two');
  repo.write('tools/src/owner-setup/main.ts', '// what lies in the folder\n');

  const r = start(repo.dir, home(t, '99.4.0', null), audited, 'move', 'Someone/new');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(
    r.stdout,
    'started tools/src/owner-setup/main.ts move Someone/new\n// what was audited\n',
    'the program of the commit runs, not that of the folder',
  );
  const none = start(repo.dir, home(t, '98.0.0', null), audited, 'Someone/new');
  assert.equal(none.status, 1);
  assert.equal(
    none.stderr,
    'It did not start: Node 99.4.0 is not on this Mac. Nothing was done; tell us, and we put it there.\n',
  );
  assert.match(
    start(repo.dir, home(t, '99.4.0', null), 'abc123', 'a/b').stderr,
    /does not know the version abc123/,
  );
  assert.match(start(repo.dir, home(t, '99.4.0', null), audited).stderr, /not whole/);
  assert.match(
    start(scratchDir(t), home(t, '99.4.0', null), audited, 'a/b').stderr,
    /not the folder of Xinu Bot/,
  );
});

test(
  'owner-setup.entrance: a second window is told of the first, and a crash leaves no lock',
  { skip: process.platform !== 'darwin' && onMac('needs macOS') },
  async (t) => {
    const repo = scratchRepo(t);
    repo.write('.node-version', '99.4.0\n');
    repo.write('tools/package.json', '{}');
    repo.write('tools/src/owner-setup/main.ts', '// it waits\n');
    const audited = repo.commit('one');
    const env = home(t, '99.4.0', null, 'echo started; [ "$2" != wait/here ] || exec sleep 600');
    mkdirSync(join(env['HOME'] ?? '', 'Library'));
    // A group of its own, so that all of it can be ended at once, as a closed window does.
    const first = spawn('/bin/bash', [SCRIPT, audited, 'wait/here'], {
      ...{ cwd: repo.dir, env, detached: true },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const end = (): void => {
      if (first.exitCode === null && first.signalCode === null) process.kill(-(first.pid ?? 0), 'SIGKILL');
    };
    t.after(end);
    await once(first.stdout, 'data');
    const second = start(repo.dir, env, audited, 'a/b');
    assert.deepEqual(
      [second.status, second.stdout, second.stderr],
      [1, '', 'It did not start: it runs in another window already. Go on there.\n'],
    );
    const gone = once(first, 'close');
    end();
    await gone;
    assert.equal(start(repo.dir, env, audited, 'a/b').stdout, 'started\n');
  },
);

test('owner-setup.entrance: the program of this commit starts without a package, and only in a terminal', (t) => {
  const version = readFileSync(join(ROOT, '.node-version'), 'utf8').trim();
  const r = start(ROOT, home(t, version, process.execPath), 'HEAD', 'Someone/thebot');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /It stopped: Start this in Terminal, on your own Mac\n/);
});
