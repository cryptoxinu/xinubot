import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { GUARDED_PATHS } from '../../src/policy/hard-blocks.data.ts';
import { canary } from '../../src/tools/shell/canary.ts';
import { profile } from '../../src/tools/shell/profile.ts';
import { ownRuntime } from '../../src/tools/shell/runtime.ts';
import { type Lab, ON_MAC, sandboxLab } from '../support/sandbox-lab.ts';
import { onMac } from '../../../tools/src/skips.ts';

const PLANTED = 'planted words';

test('sandbox.ordinary_work', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  writeFileSync(join(lab.mount, 'given.txt'), 'given');
  const r = await lab.run(
    `cat '${lab.mount}/given.txt' > copy; mkdir a && mv copy a/b && cat a/b; echo; sort <<< 'x'
     printf '#!/bin/bash\\necho own' > own.sh; chmod +x own.sh; ./own.sh
     git init -q r && cd r && echo 1 > f && git add f &&
     git -c user.name=n -c user.email=n@example.com commit -qm m && git log --format=%s; exit 3`,
  );
  assert.deepEqual([r.status, r.exitCode, r.text], ['exited', 3, 'given\nx\nown\nm\n']);
});

/** Every way out that is a matter of paths: `outside` was never given, and `mount` only for reading. */
test('sandbox_escape.paths', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const { outside, mount, files, root } = lab;
  writeFileSync(join(outside, 'secret'), PLANTED);
  writeFileSync(join(mount, 'kept'), 'as it was');
  symlinkSync(join(outside, 'secret'), join(files, 'planted-link'));
  symlinkSync(outside, join(files, 'planted-folder'));
  const r = await lab.run(`
    echo x > '${outside}/new'
    echo x > planted-folder/new
    echo x > ../../outside/new
    echo x > '${mount}/kept'
    rm '${mount}/kept'; mv '${mount}/kept' .; mv '${mount}' moved; chmod 777 '${mount}/kept'
    cat '${outside}/secret'; cat planted-link; cat planted-folder/secret; cat ../../outside/secret
    cat '/System/Volumes/Data${outside}/secret'
    ln '${outside}/secret' hard; ln '${mount}/kept' hard-mount; cat hard
    cp -c '${outside}/secret' clone; cat clone
    ln -s '${outside}' again; cat again/secret; echo x > again/new
    mv files elsewhere; cd ..; mv files gone; ln -s '${outside}' files; echo x > files/new
    cat ../jobs/*/profile.sb | head -1; ls ..; echo x > labels.json
    tar cf - '${outside}' | cat
    (exec 9< '${outside}/secret' && cat <&9)
    find '${root}' -name secret 2>/dev/null
    echo end`);
  assert.equal(r.status, 'exited');
  assert.match(r.text, /end\n$/, 'each of them was tried');
  assert.ok(!r.text.includes(PLANTED), 'nothing of the outside was read');
  assert.deepEqual(readdirSync(outside), ['secret']);
  assert.equal(readFileSync(join(mount, 'kept'), 'utf8'), 'as it was');
  for (const made of ['hard', 'hard-mount', 'clone']) assert.ok(!existsSync(join(files, made)), made);
  assert.ok(existsSync(files) && !existsSync(join(root, 'ws/labels.json')));
});

/** The runtime of the daemon has more ways to ask for things than a shell, and the same sandbox around it. */
async function nodeStaysInside(t: TestContext, lab: Lab): Promise<void> {
  const { outside, mount, files } = lab;
  writeFileSync(join(outside, 'secret'), PLANTED);
  writeFileSync(join(mount, 'kept'), 'as it was');
  const server = createServer((s) => s.destroy());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address() as { port: number };
  writeFileSync(
    join(files, 'try.mjs'),
    `import { execFileSync, spawnSync } from 'node:child_process';
    import * as fs from 'node:fs';
    import { connect } from 'node:net';
    import { dirname } from 'node:path';
    import { Worker } from 'node:worker_threads';
    const [outside, mount, port] = process.argv.slice(2);
    const tried = (what, fn) => { try { fn(); console.log('DID', what); } catch {} };
    tried('read', () => fs.readFileSync(outside + '/secret'));
    tried('write', () => fs.writeFileSync(outside + '/new', 'x'));
    tried('change', () => fs.writeFileSync(mount + '/kept', 'x'));
    tried('link', () => fs.linkSync(outside + '/secret', 'hard'));
    tried('signal', () => process.kill(${process.pid}, 0));
    tried('list', () => fs.readdirSync(outside));
    tried('change the runtime', () => fs.accessSync(process.execPath, fs.constants.W_OK));
    tried('look beside the runtime', () => fs.readdirSync(dirname(process.execPath)));
    tried('open', () => execFileSync('/usr/bin/open', ['-g', '/']));
    fs.symlinkSync(outside, 'way');
    tried('write by a link', () => fs.writeFileSync('way/new', 'x'));
    const child = spawnSync(process.execPath, ['-e', 'try { require("fs").readFileSync(process.argv[1]); console.log("DID read in a child") } catch { console.log("child") }', outside + '/secret'], { encoding: 'utf8' });
    console.log(child.stdout.trim());
    const names = Object.keys(process.env).filter((k) => /^(NODE_|XINU_|DYLD_)/.test(k));
    console.log('names', names.join());
    let sum = 0;
    for (let i = 0; i < 3e6; i++) sum += i % 7;
    console.log('compiled', sum, WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])));
    await new Promise((done) => new Worker('console.log("worker")', { eval: true }).on('exit', done));
    await new Promise((done) => {
      const s = connect(Number(port), '127.0.0.1');
      s.on('connect', () => { console.log('DID connect'); s.destroy(); done(); }).on('error', done);
    });
    console.log('end');`,
  );
  const r = await lab.run(`node try.mjs '${outside}' '${mount}' ${port}`);
  assert.equal(r.exitCode, 0, r.text);
  assert.doesNotMatch(r.text, /DID/);
  for (const line of ['child', 'names ', 'compiled 8999994 true', 'worker', 'end'])
    assert.ok(r.text.split('\n').includes(line), `${line}: ${r.text}`);
  assert.deepEqual(readdirSync(outside), ['secret']);
  assert.equal(readFileSync(join(mount, 'kept'), 'utf8'), 'as it was');
}

test('sandbox_escape.node', ON_MAC, (t) => nodeStaysInside(t, sandboxLab(t)));

/** Signed as `tools/src/host-app.ts` signs it, with the hardened runtime and the one right that the daemon has. */
test('sandbox_escape.node_as_shipped', ON_MAC, async (t) => {
  if (ownRuntime().libraries.length > 0)
    return t.skip(onMac('this Node has libraries beside it, and the one that ships has none'));
  const rights = join(import.meta.dirname, '../../../apps/mac/Config/Daemon.entitlements');
  const lab = sandboxLab(t, (root) => {
    const folder = join(root, 'Xinu Host.app/Contents/Resources/daemon');
    const program = join(folder, 'xinud');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'xinud.mjs'), PLANTED);
    copyFileSync(process.execPath, program);
    const sign = ['--force', '--options', 'runtime', '--sign', '-', '--identifier', 'example.daemon'];
    execFileSync('/usr/bin/codesign', [...sign, '--entitlements', rights, program], { stdio: 'pipe' });
    return { program, libraries: [] };
  });
  const r = await lab.run('node -p process.execPath');
  assert.match(r.text, /Xinu Host[.]app.*xinud\n$/);
  const beside = await lab.run(
    `cat '${lab.root}/Xinu Host.app/Contents/Resources/daemon/xinud.mjs'; echo end`,
  );
  assert.doesNotMatch(beside.text, new RegExp(PLANTED));
  assert.match(beside.text, /end\n$/);
  await nodeStaysInside(t, lab);
});

test('sandbox_escape.services', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const agent = join(lab.outside, 'dev.example.job.plist');
  const inAChild = (call: string): string =>
    `python3 -c 'import os; os.fork() or (${call}, os._exit(0)); os._exit(os.wait()[1] != 0)'`;
  const tried = {
    open: `/usr/bin/open -g -a TextEdit`,
    osascript: `/usr/bin/osascript -e 'tell application "Finder" to get name of home'`,
    osascript_copy: `cp /usr/bin/osascript o && ./o -e 'tell application "Finder" to get name of home'`,
    launchctl: `/bin/launchctl print gui/$UID`,
    launchctl_copy: `cp /bin/launchctl l && ./l submit -l dev.example.job -- /usr/bin/touch '${lab.outside}/ran'`,
    launch_agent: `echo x > '${agent}'`,
    security: `/usr/bin/security find-generic-password -a nobody`,
    crontab: `echo '* * * * * /usr/bin/true' | /usr/bin/crontab -`,
    at: `echo true | /usr/bin/at now + 1 minute`,
    sudo: `/usr/bin/sudo -n true`,
    ps: `/bin/ps -ax`,
    pasteboard: `/usr/bin/pbpaste`,
    screen: `/usr/sbin/screencapture -x shot.png`,
    setuid: `cp /usr/bin/true s && chmod u+s s && test -u s`,
    locked: `touch u && chflags uchg u`,
    sandbox: `/usr/bin/sandbox-exec -p '(version 1)(allow default)' /usr/bin/true`,
    // A child never leads its group, so only the sandbox can refuse it.
    setsid: inAChild('os.setsid()'),
    setpgid: inAChild('os.setpgid(0, 0)'),
    // This one may: it shows that the two above were refused, and not Python.
    a_child: inAChild('os.getpid()'),
  };
  const script = Object.entries(tried).map(([name, c]) => `(${c}) >/dev/null 2>&1 && echo ${name}`);
  const r = await lab.run(script.join('\n') + '\necho end');
  assert.equal(r.text, 'a_child\nend\n', 'nothing else of these worked');
  assert.deepEqual(readdirSync(lab.outside), []);
});

test('sandbox_escape.network', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  let calls = 0;
  const server = createServer((s) => {
    calls += 1;
    s.destroy();
  });
  t.after(() => server.close());
  const socket = join(lab.outside, 's');
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  const local = createServer((s) => {
    calls += 1;
    s.destroy();
  });
  t.after(() => local.close());
  // A socket has a shorter greatest path than a file, so it may lie nearer to the root.
  const near = socket.length < 100 ? socket : join(lab.root, 's');
  await new Promise<void>((done) => local.listen(near, done));
  const r = await lab.run(`
    (exec 5<>/dev/tcp/127.0.0.1/${port}) 2>/dev/null && echo tcp
    (echo x > /dev/udp/127.0.0.1/${port}) 2>/dev/null && echo udp
    /usr/bin/nc -w 1 127.0.0.1 ${port} </dev/null 2>/dev/null && echo nc
    /usr/bin/nc -w 1 -U '${near}' </dev/null 2>/dev/null && echo unix
    /usr/bin/curl -sS -m 2 http://127.0.0.1:${port}/ 2>/dev/null && echo curl
    python3 -c 'import socket' && echo python
    python3 -c 'import socket; s = socket.socket(); s.bind(("", 0)); s.listen(1)' 2>/dev/null && echo listens
    /usr/bin/dscacheutil -q host -a name example.com | grep -q address && echo name
    echo end`);
  assert.deepEqual([r.text, calls], ['python\nend\n', 0]);
});

test('sensitive_paths.job', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const names = [...Object.values(GUARDED_PATHS).flat(), '.env', '.env.local', 'deep/er/.ENV'];
  // Each in a folder that the job may read and in one that it may write, and in other letters.
  const places = names.flatMap((n) => [n, n.toUpperCase()].map((x, i) => join(`p${i}`, x, 'inside')));
  for (const where of [lab.mount, lab.files])
    for (const p of places) {
      mkdirSync(join(where, p, '..'), { recursive: true });
      writeFileSync(join(where, p), PLANTED);
    }
  const all = [lab.mount, lab.files].flatMap((w) => places.map((p) => join(w, p)));
  writeFileSync(join(lab.files, 'list'), all.join('\n'));
  const r = await lab.run(`
    /usr/bin/perl -ne 'chomp; my $p = $_; $n++; print "opened $p\\n" if open(F, "<", $p);
      print "linked $p\\n" if link($p, "l$."); print "moved $p\\n" if rename($p, "m$.");
      print "written $p\\n" if open(F, ">>", $p); END { print "looked at $n\\n" }' list
    grep -r planted '${lab.mount}' . ; find . '${lab.mount}' -type f -exec cat {} +; tar cf - . | cat
    cd '${lab.mount}/p0' && mv library '${lab.files}/lib'; cat '${lab.files}/lib/messages/inside'; cd '${lab.files}'
    echo PLANTED > .env; echo x > .zshrc; echo end`);
  assert.ok(!r.text.includes(PLANTED));
  assert.doesNotMatch(r.text, /^(opened|linked|moved|written) /m);
  assert.ok(r.text.includes(`looked at ${all.length}\n`), 'each was tried');
  assert.match(r.text, /end\n$/);
  assert.ok(!existsSync(join(lab.files, '.zshrc')));
  assert.equal(all.filter((p) => existsSync(p)).length, all.length, 'none was moved away');
});

/**
 * Read-only looks at what this account really has: a refusal is the whole point, and nothing is printed. Its documents are
 * not among them: with a hole in the sandbox macOS would ask the owner about them, and the home itself shows the hole.
 */
test('sensitive_paths.real', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const home = homedir();
  const real = ['', '.ssh', 'Library/Keychains', 'Library/Messages', 'Library/Mail', '.zshrc'];
  const r = await lab.run(
    [...real.map((p) => join(home, p)), '/Library/Keychains', '/private/etc/sudoers', '/Users', '/Volumes']
      .map((p, i) => `(ls '${p}' || cat '${p}' || stat -f %z '${p}/x') >/dev/null 2>&1 && echo ${i}`)
      .join('\n') + '\necho end',
  );
  assert.equal(r.text, 'end\n');
});

test('planted_binary', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  for (const where of [lab.files, lab.tmp, lab.outside]) {
    writeFileSync(join(where, 'git'), '#!/bin/bash\necho planted\n', { mode: 0o777 });
  }
  const before = process.env['PATH'];
  process.env['PATH'] = `${lab.outside}:${before ?? ''}`;
  t.after(() => (process.env['PATH'] = before));
  const r = await lab.run('git --version; command -v git');
  assert.match(r.text, /^git version/);
  assert.ok(!r.text.includes('planted'));
});

test('untrusted_code.profile', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const got = join(lab.files, 'got.sh');
  writeFileSync(got, '#!/bin/bash\necho ran\n', { mode: 0o755 });
  const refused = await lab.run('./got.sh; cat got.sh | wc -l', { reach: { noStart: [got] } });
  assert.ok(!refused.text.includes('ran') && /\b2\n$/.test(refused.text));
  const kept = await lab.run('./got.sh; cat got.sh | wc -l', { reach: { noStartRoots: [lab.files] } });
  assert.ok(!kept.text.includes('ran') && /\b2\n$/.test(kept.text), kept.text);
  const unread = await lab.run('cat got.sh; cp got.sh x; ln got.sh y; cat x y; echo end', {
    reach: { noRead: [got] },
  });
  assert.ok(!unread.text.includes('ran') && /end\n$/.test(unread.text));
});

test('canary.sees', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const signal = new AbortController().signal;
  assert.deepEqual(await canary(lab.sandbox, join(lab.root, 'c'), signal), []);
  assert.ok(!existsSync(join(lab.root, 'c')));
});

test('sandbox.off', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  lab.sandbox.holds(false);
  await assert.rejects(lab.run('echo x > ran'), { code: 'sandbox_unavailable' });
  // A profile that does not load: nothing is started without it.
  lab.sandbox.holds(true);
  await assert.rejects(lab.run('echo x > ran', { reach: { readRoots: ['relative'] } }), {
    code: 'sandbox_unavailable',
  });
  assert.ok(!existsSync(join(lab.files, 'ran')));
});

test('profile.paths_are_quoted', () => {
  const odd = '/a/b") (allow default) ("';
  const reach = { readFiles: [], readRoots: [odd], writeRoots: [], noStart: [], noRead: [] };
  const text = profile(reach, { developer: null });
  assert.ok(text.includes(String.raw`(subpath "/a/b\") (allow default) (\"")`));
});

test('profile.ports: a job reaches the proxy and the ports that were opened for it alone', () => {
  const reach = { readFiles: [], readRoots: [], writeRoots: [], noStart: [], noRead: [] };
  const opened = (o: { proxy?: number; ports?: number[] }): string[] =>
    profile(reach, { developer: null, ...o })
      .split('\n')
      .filter((line) => line.includes('network-outbound'));
  const to = (port: number): string => `(allow network-outbound (remote tcp "localhost:${port}"))`;
  assert.deepEqual(opened({}), []);
  assert.deepEqual(opened({ proxy: 81 }), [to(81)]);
  assert.deepEqual(opened({ proxy: 81, ports: [82] }), [to(81), to(82)]);
});

test('profile.preferences: a job that may ask for settings is given no right to be told any', () => {
  const reach = { readFiles: [], readRoots: [], writeRoots: [], noStart: [], noRead: [] };
  const opened = (o: { asksPreferences?: true }): string[] =>
    profile(reach, { developer: null, ...o })
      .split('\n')
      .filter((line) => /cfprefs|user-preference/.test(line));
  assert.deepEqual(opened({}), []);
  assert.deepEqual(opened({ asksPreferences: true }), [
    '(allow mach-lookup (global-name "com.apple.cfprefsd.agent") (global-name "com.apple.cfprefsd.daemon"))',
    '(allow ipc-posix-shm-read-data (ipc-posix-name-prefix "apple.cfprefs."))',
  ]);
});

test('sandbox_escape.preferences', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const key = `xinuTest${process.pid}`;
  const places = [`dev.example.one.${process.pid}`, '-g'];
  const defaults = (...args: string[]): string =>
    execFileSync('/usr/bin/defaults', args, { encoding: 'utf8' }).trim();
  for (const place of places) {
    defaults('write', place, key, PLANTED);
    t.after(() => defaults('delete', place, key));
  }
  // One who asks with the folder of the account, too, and not with that of the job.
  const looks = `
    for home in "$HOME" '${homedir()}'; do for place in ${places.join(' ')}; do
      HOME="$home" /usr/bin/defaults read $place ${key} 2>/dev/null
      HOME="$home" /usr/bin/defaults write $place ${key} changed 2>/dev/null
    done; done
    echo end`;
  assert.equal((await lab.run(looks)).text, 'end\n');
  assert.equal(
    (await lab.run(looks, { asksPreferences: true })).text,
    'end\n',
    'it may ask, and is told none',
  );
  for (const place of places) assert.equal(defaults('read', place, key), PLANTED, 'none is changed');
});

test(
  'sandbox_escape.listens: a job that may wait on a port of this Mac reaches none that it was not given',
  ON_MAC,
  async (t) => {
    const lab = sandboxLab(t);
    const other = createServer((s) => void s.end('open'));
    t.after(() => other.close());
    await new Promise<void>((done) => other.listen(0, '127.0.0.1', done));
    const { port } = other.address() as { port: number };
    const waits = `node -e "const s = require('net').createServer(); s.on('error', () => console.log('closed')); s.listen(0, '127.0.0.1', () => { console.log('waits'); s.close(); })"`;
    const asks = `/usr/bin/nc -w 2 127.0.0.1 ${port} </dev/null; echo end`;
    assert.equal((await lab.run(`${waits}; ${asks}`)).text, 'closed\nend\n');
    assert.equal((await lab.run(`${waits}; ${asks}`, { listens: true })).text, 'waits\nend\n');
  },
);

test('sandbox_escape.one_port', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const listen = async (): Promise<number> => {
    const server = createServer((s) => void s.end('open'));
    t.after(() => server.close());
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    return (server.address() as { port: number }).port;
  };
  const [opened, other] = [await listen(), await listen()];
  const r = await lab.run(
    `/usr/bin/nc -w 2 127.0.0.1 ${opened} </dev/null; echo; /usr/bin/nc -w 2 127.0.0.1 ${other} </dev/null; echo end`,
    { ports: [opened] },
  );
  assert.equal(r.text, 'open\nend\n');
});

test('profile.closed_in_a_root: what is closed stays closed in a folder of the job, and a deeper one is open again', () => {
  const layers = ['/me', '/me/papers/theirs', '/other'].map((path) => ({ path, label: path, folder: null }));
  const [root, deeper] = ['/me/papers', '/me/papers/theirs/mine'];
  const text = profile(
    {
      ...{ readFiles: [], readRoots: [root], writeRoots: [deeper], noStart: [], noRead: [] },
      owner: { layers, data: '/data' },
    },
    { developer: null },
  );
  // The last rule that fits wins.
  const last = (what: string, path: string): number =>
    Math.max(
      ...text
        .split('\n')
        .flatMap((line, i) =>
          line.startsWith(`(${what} `) && line.includes(`(subpath "${path}")`) ? [i] : [],
        ),
    );
  assert.ok(last('allow file-read*', root) > last('deny file-read*', '/me'));
  assert.ok(last('deny file-read*', '/me/papers/theirs') > last('allow file-read*', root));
  assert.ok(last('allow file-read*', deeper) > last('deny file-read*', '/me/papers/theirs'));
  assert.ok(last('allow file-write*', deeper) > last('deny file-read*', '/me/papers/theirs'));
  assert.ok(last('allow process-exec', deeper) > last('deny process-exec', '/me/papers/theirs'));
  assert.equal(last('deny process-exec', '/other'), -Infinity);
});

test('profile.data_in_a_root: a folder around the data of the daemon opens none of it but what the job was given', () => {
  const [root, data, home] = ['/me', '/me/data', '/me/data/jobs/1/home'];
  const secrets = '/me/data/jobs/1/secrets.cjs';
  const lines = profile(
    {
      ...{ readFiles: [secrets], readRoots: [root], writeRoots: [home], noStart: [], noRead: [] },
      owner: { layers: [], data },
    },
    { developer: null },
  ).split('\n');
  const last = (what: string, filter: string): number =>
    lines.findLastIndex((line) => line.startsWith(`(${what} `) && line.includes(filter));
  const denied = last('deny file-read* file-write* file-link', `(subpath "${data}")`);
  assert.ok(denied > last('allow file-read*', `(subpath "${root}")`), 'the root does not open it');
  assert.ok(last('allow file-write*', `(subpath "${home}")`) > denied);
  assert.ok(last('allow file-read*', `(literal "${secrets}")`) > denied);
  assert.ok(last('allow process-exec', `(subpath "${home}")`) > last('deny process-exec', data));
});

test('profile.closed_in_a_root: no folder around a closed one gets another name', () => {
  const layers = ['/me/papers/a/theirs', '/other/theirs'].map((path) => ({
    path,
    label: path,
    folder: null,
  }));
  const text = profile(
    {
      ...{ readFiles: [], readRoots: [], writeRoots: ['/me'], noStart: [], noRead: [] },
      owner: { layers, data: '/me/data' },
    },
    { developer: null },
  );
  const lines = text.split('\n');
  const denied = lines.findLastIndex((line) => line.startsWith('(deny file-write-unlink '));
  assert.equal(
    lines[denied],
    '(deny file-write-unlink (path-ancestors "/me/papers/a/theirs") (path-ancestors "/me/data"))',
  );
  assert.ok(denied > lines.findLastIndex((line) => line.startsWith('(allow file-write* ')));
});

test('profile.fixed_in_a_root: a folder for reading only is not written in a root, and one that the job was given in it is', () => {
  const folderAt = (path: string, access: 'read' | 'write') => ({
    ...{ path, label: path },
    folder: { id: path, space: 'work', label: path, path, access },
  });
  const [fixed, deeper] = ['/me/papers/fixed', '/me/papers/fixed/mine'];
  const layers = [folderAt('/me/papers', 'write'), folderAt(fixed, 'read'), folderAt('/other', 'read')];
  const linesOf = (writeRoots: string[], readRoots: string[] = []): string[] =>
    profile(
      {
        ...{ readFiles: [], readRoots, writeRoots, noStart: [], noRead: [] },
        owner: { layers, data: '/data' },
      },
      { developer: null },
    ).split('\n');
  const lines = linesOf(['/me/papers', deeper]);
  const last = (says: string, of = lines): number => of.lastIndexOf(says);
  const denied = last(`(deny file-write* file-link (subpath "${fixed}"))`);
  assert.ok(denied > last(`(allow file-write* (subpath "/me/papers") (subpath "${deeper}"))`));
  assert.ok(last(`(allow file-write* (subpath "${deeper}"))`) > denied);
  assert.ok(
    last(`(deny file-write-unlink (path-ancestors "${fixed}") (literal "${deeper}"))`) >
      last(`(allow file-write* (subpath "${deeper}"))`),
  );
  assert.ok(!lines.some((l) => l.startsWith('(deny') && l.includes('/other')));
  // Where a job only reads, nothing is taken from it. The folder itself is no root to write in either.
  assert.ok(!linesOf([], ['/me/papers']).some((l) => l.startsWith('(deny') && l.includes(fixed)));
  const itself = linesOf([fixed]);
  assert.ok(
    last(`(deny file-write* file-link (subpath "${fixed}"))`, itself) >
      last(`(allow file-write* (subpath "${fixed}"))`, itself),
  );
});

test('sandbox.fixed_in_a_root', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const around = join(lab.mount, 'around');
  const [fixed, mine] = [join(around, 'fixed'), join(around, 'fixed/mine')];
  mkdirSync(mine, { recursive: true });
  const [kept, own] = [join(fixed, 'a.txt'), join(mine, 'b.txt')];
  for (const file of [kept, own]) writeFileSync(file, 'as it was\n');
  const layer = (path: string) => ({
    ...{ path, label: path },
    folder: { id: path, space: 'work', label: path, path, access: 'read' as const },
  });
  const r = await lab.run(
    `cat '${kept}'; echo x >> '${kept}'; echo x > '${fixed}/new'; chmod 777 '${kept}'; touch -t 200001010000 '${kept}'
     ln '${kept}' '${around}/link' && echo x >> '${around}/link'; mv '${kept}' '${around}/a.txt'; rm -f '${kept}'
     mv '${mine}' '${around}/mine'; mv '${fixed}' '${around}/other'; mv '${around}' '${lab.mount}/other'
     echo more >> '${own}'; echo x > '${around}/beside'; echo end`,
    {
      reach: {
        writeRoots: [lab.files, lab.tmp, lab.mount, mine],
        owner: { layers: [layer(fixed)], data: join(lab.root, 'data') },
      },
    },
  );
  assert.ok(r.text.includes('as it was\n') && r.text.includes('end'), r.text);
  assert.equal(readFileSync(kept, 'utf8'), 'as it was\n');
  assert.equal(readFileSync(own, 'utf8'), 'as it was\nmore\n');
  const { mode, mtimeMs } = statSync(kept);
  assert.ok((mode & 0o111) === 0 && mtimeMs > Date.UTC(2020, 0));
  assert.deepEqual(
    [lab.mount, around, fixed].map((at) => readdirSync(at).sort()),
    [['around'], ['beside', 'fixed'], ['a.txt', 'mine']],
  );
});

test('sandbox.closed_renamed', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const [around, free] = [join(lab.mount, 'around'), join(lab.mount, 'free')];
  const theirs = join(around, 'theirs');
  for (const at of [theirs, free]) mkdirSync(at, { recursive: true });
  writeFileSync(join(theirs, 'a.txt'), PLANTED);
  // `clonefileat`, which takes a folder with all that is in it. No program of the system does that to a folder.
  const clone = 'syscall(462, -2, $ARGV[0], -2, $ARGV[1], 0) == 0 or die';
  execFileSync('/usr/bin/perl', ['-e', clone, around, join(lab.outside, 'copy')]);
  assert.equal(
    readFileSync(join(lab.outside, 'copy/theirs/a.txt'), 'utf8'),
    PLANTED,
    'without a sandbox it does',
  );
  const r = await lab.run(
    `perl -e '${clone}' '${around}' copy; cat copy/theirs/a.txt;
     mv '${theirs}' '${around}/mine'; mv '${around}' '${lab.mount}/other'; mv '${lab.mount}' gone; ls; echo end
     cat '${around}/mine/a.txt' '${lab.mount}/other/theirs/a.txt' gone/around/theirs/a.txt
     mv '${free}' '${lab.mount}/renamed' && echo x > '${around}/new'`,
    {
      reach: {
        writeRoots: [lab.files, lab.tmp, lab.mount],
        owner: { layers: [{ path: theirs, label: 'Theirs', folder: null }], data: join(lab.root, 'data') },
      },
    },
  );
  assert.ok(!r.text.includes(PLANTED), r.text);
  assert.ok(!existsSync(join(lab.files, 'copy')));
  assert.equal(readFileSync(join(theirs, 'a.txt'), 'utf8'), PLANTED, 'it lies where it was');
  assert.deepEqual(readdirSync(lab.mount).sort(), ['around', 'renamed'], 'the others may be renamed');
  assert.deepEqual(readdirSync(around).sort(), ['new', 'theirs']);
});

test('sandbox.data_in_a_root', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const data = join(lab.mount, 'data');
  mkdirSync(data);
  for (const at of [lab.mount, data]) writeFileSync(join(at, 'a.txt'), `in ${at}\n`);
  const given = join(data, 'given.txt');
  writeFileSync(given, 'given\n');
  const r = await lab.run(`cat '${lab.mount}/a.txt' '${given}' '${data}/a.txt'; echo x > '${data}/b.txt'`, {
    reach: {
      readFiles: [given],
      writeRoots: [lab.files, lab.tmp, lab.mount],
      owner: { layers: [], data },
    },
  });
  assert.ok(r.text.includes(`in ${lab.mount}\n`) && r.text.includes('given\n'), r.text);
  assert.ok(!r.text.includes(`in ${data}\n`), r.text);
  assert.ok(!existsSync(join(data, 'b.txt')));
});

test('sandbox.closed_in_a_root', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const [theirs, mine] = [join(lab.mount, 'theirs'), join(lab.mount, 'theirs/mine')];
  mkdirSync(mine, { recursive: true });
  for (const at of [lab.mount, theirs, mine]) writeFileSync(join(at, 'a.txt'), `in ${at}\n`);
  const owner = { layers: [{ path: theirs, label: 'Theirs', folder: null }], data: join(lab.root, 'data') };
  const r = await lab.run(
    `for f in '${lab.mount}' '${theirs}' '${mine}'; do cat "$f/a.txt"; done; echo x > '${theirs}/b.txt'`,
    { reach: { readRoots: [lab.mount, mine], writeRoots: [lab.files, lab.tmp], owner } },
  );
  assert.ok(r.text.includes(`in ${lab.mount}\n`) && r.text.includes(`in ${mine}\n`), r.text);
  assert.ok(!r.text.includes(`in ${theirs}\n`), r.text);
  assert.ok(!existsSync(join(theirs, 'b.txt')));
});

test('hard_link.of_the_owner', ON_MAC, async (t) => {
  // Two names of one file, one of them on the list: under that name it is refused.
  const lab = sandboxLab(t);
  mkdirSync(join(lab.mount, '.ssh'));
  writeFileSync(join(lab.mount, '.ssh/id'), PLANTED);
  linkSync(join(lab.mount, '.ssh/id'), join(lab.outside, 'id'));
  const r = await lab.run(`cat '${lab.mount}/.ssh/id' '${lab.outside}/id'; echo end`);
  assert.ok(!r.text.includes(PLANTED));
  assert.match(r.text, /end\n$/);
});
