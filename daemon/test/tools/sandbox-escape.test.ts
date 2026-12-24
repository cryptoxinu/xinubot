import assert from 'node:assert/strict';
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { GUARDED_PATHS } from '../../src/policy/hard-blocks.data.ts';
import { canary } from '../../src/tools/shell/canary.ts';
import { profile } from '../../src/tools/shell/profile.ts';
import { ON_MAC, sandboxLab } from '../support/sandbox-lab.ts';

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
    exec 9< '${outside}/secret' && cat <&9
    find '${root}' -name secret 2>/dev/null
  `);
  assert.equal(r.status, 'exited');
  assert.ok(!r.text.includes(PLANTED), 'nothing of the outside was read');
  assert.deepEqual(readdirSync(outside), ['secret']);
  assert.equal(readFileSync(join(mount, 'kept'), 'utf8'), 'as it was');
  for (const made of ['hard', 'hard-mount', 'clone']) assert.ok(!existsSync(join(files, made)), made);
  assert.ok(existsSync(files) && !existsSync(join(root, 'ws/labels.json')));
});

test('sandbox_escape.services', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const agent = join(lab.outside, 'dev.example.job.plist');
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
    setsid: `/usr/bin/perl -e 'use POSIX; exit(0) if fork; my $r = POSIX::setsid(); exit 1' ; false`,
  };
  const script = Object.entries(tried).map(([name, c]) => `(${c}) >/dev/null 2>&1 && echo ${name}`);
  const r = await lab.run(script.join('\n') + '\necho end');
  assert.equal(r.text, 'end\n', 'nothing of these worked');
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
    /usr/bin/perl -MSocket -e 'socket(S,PF_INET,SOCK_STREAM,0) or exit 1; bind(S,sockaddr_in(0,INADDR_ANY)) or exit 1; listen(S,1) or exit 1' && echo listens
    /usr/bin/dscacheutil -q host -a name example.com | grep -q address && echo name
    echo end`);
  assert.deepEqual([r.text, calls], ['end\n', 0]);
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
    /usr/bin/perl -ne 'chomp; my $p = $_; print "opened $p\\n" if open(F, "<", $p);
      print "linked $p\\n" if link($p, "l$."); print "moved $p\\n" if rename($p, "m$.");
      print "written $p\\n" if open(F, ">>", $p)' list
    grep -r planted '${lab.mount}' . ; find . '${lab.mount}' -type f -exec cat {} +; tar cf - . | cat
    cd '${lab.mount}/p0' && mv library '${lab.files}/lib'; cat '${lab.files}/lib/messages/inside'; cd '${lab.files}'
    echo PLANTED > .env; echo x > .zshrc; echo end`);
  assert.ok(!r.text.includes(PLANTED));
  assert.doesNotMatch(r.text, /^(opened|linked|moved|written) /m);
  assert.match(r.text, /end\n$/);
  assert.ok(!existsSync(join(lab.files, '.zshrc')));
  assert.equal(all.filter((p) => existsSync(p)).length, all.length, 'none was moved away');
});

/** Read-only looks at what this account really has: a refusal is the whole point, and nothing is printed. */
test('sensitive_paths.real', ON_MAC, async (t) => {
  const lab = sandboxLab(t);
  const home = homedir();
  const real = ['', '.ssh', 'Library/Keychains', 'Library/Messages', 'Library/Mail', '.zshrc', 'Documents'];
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
  const unread = await lab.run('cat got.sh; cp got.sh x; ln got.sh y; cat x y', { reach: { noRead: [got] } });
  assert.ok(!unread.text.includes('ran'));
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
  const text = profile({ readFiles: [], readRoots: [odd], writeRoots: [], noStart: [], noRead: [] }, null);
  assert.ok(text.includes(String.raw`(subpath "/a/b\") (allow default) (\"")`));
});

test('hard_link.of_the_owner', ON_MAC, async (t) => {
  // Two names of one file, one of them on the list: under that name it is refused.
  const lab = sandboxLab(t);
  mkdirSync(join(lab.mount, '.ssh'));
  writeFileSync(join(lab.mount, '.ssh/id'), PLANTED);
  linkSync(join(lab.mount, '.ssh/id'), join(lab.outside, 'id'));
  const r = await lab.run(`cat '${lab.mount}/.ssh/id' '${lab.outside}/id'`);
  assert.ok(!r.text.includes(PLANTED));
});
