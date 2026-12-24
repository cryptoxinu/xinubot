import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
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
