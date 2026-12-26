import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { lab, mac } from './lab.ts';

const uid = String(process.getuid?.());
const LABEL = `dev.example.xinubot.place.${uid}`;
const me = () => execFileSync('/usr/bin/id', ['-un'], { encoding: 'utf8' }).trim();

test('install-check: --account puts the program of root beside the app, for that account alone', mac, (t) => {
  const l = lab(t);
  const tool = l.at('Library/PrivilegedHelperTools', LABEL);
  for (const text of ['first', 'second']) {
    const r = l.run('install-mac.sh', '--account', me(), l.image('host', { placer: text }));
    assert.equal(r.status, 0, r.text);
    assert.equal(readFileSync(tool, 'utf8'), text, 'the newest one stands there');
  }
  assert.equal(statSync(tool).mode & 0o7777, 0o755);
  assert.deepEqual(readdirSync(l.at('Library/PrivilegedHelperTools')), [LABEL]);
  const work = l.at('Library/Application Support', LABEL);
  assert.equal(statSync(work).mode & 0o7777, 0o700);
  const plist = l.at('Library/LaunchDaemons', `${LABEL}.plist`);
  const job = JSON.parse(
    execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist], { encoding: 'utf8' }),
  ) as unknown;
  assert.deepEqual(job, {
    Label: LABEL,
    MachServices: { [LABEL]: true },
    ProgramArguments: [tool, '--app', l.at('Applications/Xinu Host.app'), '--account', uid, '--work', work],
    RunAtLoad: true,
    KeepAlive: true,
  });
  const asked = readFileSync(l.at('launchctl.log'), 'utf8').trim().split('\n');
  assert.deepEqual(asked.slice(-2), [`bootout system/${LABEL}`, `bootstrap system ${plist}`]);
  // Everything that root runs or reads belongs to root before launchd hears of it.
  const steps = readFileSync(l.at('sudo.log'), 'utf8');
  for (const path of [`${tool}.new`, work, plist])
    assert.ok(steps.includes(`/usr/sbin/chown root:wheel ${path}`), path);
});

test(
  'install-check: --account names an account of a person, and needs a build that has the program',
  mac,
  (t) => {
    const l = lab(t);
    const image = l.image('host');
    for (const name of ['', '-x', 'a b', 'no-such-account-here', 'root', 'daemon'])
      assert.equal(l.run('install-mac.sh', '--account', name, image).status, 1, name);
    assert.match(l.run('install-mac.sh', '--account').text, /usage/);
    assert.match(l.run('install-mac.sh', '--other', 'x', image).text, /usage/);
    assert.match(l.run('install-mac.sh', '--account', me(), image).text, /takes no --account/);
    assert.deepEqual(readdirSync(l.at('Applications')), []);
    // Without the option nothing of root stays behind.
    assert.equal(l.run('install-mac.sh', l.image('host', { placer: 'x' })).status, 0);
    assert.deepEqual(readdirSync(l.at('Library')).sort(), ['Application Support', 'LaunchDaemons']);
  },
);

test('install-check: a folder of tools that others may change takes no program of root', mac, (t) => {
  const l = lab(t);
  const image = l.image('host', { placer: 'x' });
  writeFileSync(l.at('bad'), 'launchd');
  const r = l.run('install-mac.sh', '--account', me(), image);
  assert.equal(r.status, 1);
  assert.match(r.text, /is installed, but not the program that puts later builds in place/);
  const tools = l.at('Library/PrivilegedHelperTools');
  chmodSync(tools, 0o777);
  l.bad('');
  assert.match(l.run('install-mac.sh', '--account', me(), image).text, /others may change/);
  assert.ok(existsSync(join(l.at('Applications'), 'Xinu Host.app')), 'the app that was there still is');
});

test(
  'install-check: --remove takes the program of root away with everything of it, and nothing else',
  mac,
  (t) => {
    const l = lab(t);
    const jobs = l.at('Library/LaunchDaemons');
    assert.match(l.run('install-mac.sh', '--remove', me()).text, /nothing of Xinu Host is there/);
    assert.equal(l.run('install-mac.sh', '--account', me(), l.image('host', { placer: 'x' })).status, 0);
    // Of another program whose name ends in the same number, and which only looks like ours.
    const others = `org.example.other.${uid}.plist`;
    copyFileSync(join(jobs, `${LABEL}.plist`), join(jobs, others));
    assert.equal(l.run('install-mac.sh', '--remove', me(), 'more').status, 1);
    assert.equal(l.run('install-mac.sh', '--remove', 'no-such-account-here').status, 1);
    assert.equal(l.run('install-mac.sh', '--remove', '4242').status, 1);
    const r = l.run('install-mac.sh', '--remove', uid);
    assert.equal(r.status, 0, r.text);
    assert.deepEqual(readdirSync(jobs), [others]);
    assert.deepEqual(readdirSync(l.at('Library/PrivilegedHelperTools')), []);
    assert.deepEqual(readdirSync(l.at('Library/Application Support')), []);
    assert.ok(existsSync(l.at('Applications/Xinu Host.app')), 'the app stays');
    const asked = readFileSync(l.at('launchctl.log'), 'utf8').trim().split('\n');
    assert.equal(asked.at(-1), `bootout system/${LABEL}`);
  },
);

test('install-check: one app belongs to one account', mac, (t) => {
  const l = lab(t);
  const image = l.image('host', { placer: 'x' });
  assert.equal(l.run('install-mac.sh', '--account', me(), image).status, 0);
  // The same program for another account of this Mac.
  const [ours, theirs] = [LABEL, LABEL.replace(uid, '4242')];
  const jobs = l.at('Library/LaunchDaemons');
  const plist = readFileSync(join(jobs, `${ours}.plist`), 'utf8').replaceAll(ours, theirs);
  writeFileSync(
    join(jobs, `${theirs}.plist`),
    plist.replace(`<string>${uid}</string>`, '<string>4242</string>'),
  );
  l.run('install-mac.sh', '--remove', uid);
  const before = readFileSync(l.at('sudo.log'), 'utf8');
  const r = l.run('install-mac.sh', '--account', me(), image);
  assert.equal(r.status, 1);
  assert.match(r.text, /belongs to account 4242 already.*--folder.*--remove 4242/);
  assert.equal(readFileSync(l.at('sudo.log'), 'utf8'), before, 'nothing was touched');
  // A copy of its own is no matter of the other one.
  assert.equal(l.run('install-mac.sh', '--folder', 'Two', '--account', me(), image).status, 0);
  assert.equal(l.run('install-mac.sh', '--remove', '4242').status, 0);
  assert.deepEqual(readdirSync(jobs), [`${ours}.plist`]);
});

test(
  'install-check: whoever gives an account a second copy hears that the first gets no later builds',
  mac,
  (t) => {
    const l = lab(t);
    const image = l.image('host', { placer: 'x' });
    const says = `serves ${l.at('Applications/Xinu Host.app')} now, and an account has only one`;
    const first = l.run('install-mac.sh', '--account', me(), image);
    assert.equal(first.status, 0, first.text);
    const two = ['--folder', 'Two', '--account', me(), image];
    assert.ok(l.run('install-mac.sh', '--dry-run', ...two).text.includes(says));
    // It is said before anybody is asked for a password.
    l.bad('administrator');
    const refused = l.run('install-mac.sh', ...two);
    assert.equal(refused.status, 1);
    assert.ok(refused.text.includes(says), refused.text);
    l.bad('');
    // Where nothing changes, or the first copy is gone, there is nothing to say.
    for (const text of [first.text, l.run('install-mac.sh', '--dry-run', '--account', me(), image).text])
      assert.doesNotMatch(text, /has only one/);
    rmSync(l.at('Applications/Xinu Host.app'), { recursive: true });
    assert.doesNotMatch(l.run('install-mac.sh', '--dry-run', ...two).text, /has only one/);
  },
);
