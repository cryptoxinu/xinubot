import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { ROOT } from '../../src/lib.ts';
import { scratchDir } from '../helpers.ts';

/**
 * home-setup.sh for real, with root, on a Mac that is thrown away after the run. It makes users, volumes and jobs, so it
 * runs nowhere else: `XINU_HOME_REAL=yes node --test tools/test/install/home-real.test.ts` on a machine of GitHub's.
 *
 * Two answers are made up, because that Mac has no FileVault and nobody who types: that FileVault is on, and that the new
 * user can unlock the disk. Its password is given here, as is the size of the disk. No image is installed.
 */
const { env } = process;
const thrownAway =
  process.platform === 'darwin' &&
  env['GITHUB_ACTIONS'] === 'true' &&
  env['RUNNER_ENVIRONMENT'] === 'github-hosted';
const only = { skip: (env['XINU_HOME_REAL'] !== 'yes' || !thrownAway) && 'needs a Mac that is thrown away' };

const root = (...args: string[]): string => execFileSync('sudo', ['-n', ...args], { encoding: 'utf8' });
const ask = (program: string, ...args: string[]): string => execFileSync(program, args, { encoding: 'utf8' });
const lines = (text: string): string[] =>
  text
    .split('\n')
    .map((x) => x.trimEnd())
    .filter((x) => x !== '')
    .toSorted();

interface Volume {
  Name: string;
  APFSVolumeUUID: string;
  CapacityInUse: number;
  CapacityReserve: number;
  CapacityQuota: number;
  Encryption: boolean;
  Locked: boolean;
}
function volumes(): Volume[] {
  const plist = ask('diskutil', 'apfs', 'list', '-plist');
  const json = execFileSync('plutil', ['-convert', 'json', '-o', '-', '-'], {
    input: plist,
    encoding: 'utf8',
  });
  return (JSON.parse(json) as { Containers: { Volumes: Volume[] }[] }).Containers.flatMap((c) => c.Volumes);
}
/** What must be the same afterwards. launchd's own jobs come and go, so of those only the ones that are not Apple's. */
const machine = () => ({
  users: lines(ask('dscl', '.', '-list', '/Users', 'UniqueID')),
  groups: lines(ask('dscl', '.', '-list', '/Groups', 'PrimaryGroupID')),
  volumes: volumes()
    .map((v) => `${v.APFSVolumeUUID} ${v.Name}`)
    .toSorted(),
  jobs: lines(root('launchctl', 'list'))
    .map((x) => x.split('\t')[2] ?? '')
    .filter((x) => !/^(com\.apple|0x|application\.|Label|\[)/.test(x))
    .toSorted(),
  files: [
    '/Library/LaunchDaemons',
    '/Library/LaunchAgents',
    '/Library/Application Support',
    '/Library',
    '/Users',
  ]
    .map((folder) => [
      folder,
      lines(root('ls', '-lAn', folder)).map((x) =>
        x.replace(/^(\S+) +\d+ (.*?) +\d+ \w+ +\d+ +[\d:]+ /, '$1 $2 '),
      ),
    ])
    // Sorted anew: a folder that macOS touched meanwhile would stand elsewhere because of its date.
    .map(([folder, all]) => [folder, (all as string[]).filter((x) => !x.startsWith('total')).toSorted()]),
  leftOut: lines(
    spawnSync('sudo', ['-n', 'defaults', 'read', '/Library/Preferences/com.apple.TimeMachine'])
      .stdout.toString()
      .replaceAll(/[^0-9A-F-]+/g, '\n'),
  ).filter((x) => x.length === 36),
  ssh: spawnSync('dscl', ['.', '-read', '/Groups/com.apple.access_ssh']).stdout.toString(),
});

function lab(t: TestContext, account: string) {
  const folder = scratchDir(t);
  const at = (...p: string[]) => join(folder, ...p);
  mkdirSync(at('scripts'));
  const program = (name: string, text: string): string => {
    writeFileSync(at(name), `#!/bin/bash\n${text}\n`, { mode: 0o755 });
    return at(name);
  };
  const stand = {
    FDESETUP: program('fdesetup', 'echo true'),
    SYSADMINCTL: program(
      'sysadminctl',
      `[ "$1" != -secureTokenStatus ] || { echo ENABLED; exit; }
if [ "$1" = -addUser ]; then
  exec /usr/sbin/sysadminctl -addUser "$2" -fullName "$4" -UID "$6" -GID "$8" -password "$(/usr/bin/openssl rand -hex 16)"
fi
exec /usr/sbin/sysadminctl "$@"`,
    ),
    SUDO: program(
      'sudo',
      `echo x >> '${at('steps')}'
if [ "$(cat '${at('cut')}')" = "$(grep -c '' '${at('steps')}')" ]; then kill -9 $PPID; exit 1; fi
[ "$1" != -k ] || exit 0
exec /usr/bin/sudo -n "$@"`,
    ),
  };
  const sizes = { DATA_GB: 3, RESERVE_GB: 1, MAC_GB: 2, OTHERS_GB: 5 };
  let text = readFileSync(join(ROOT, 'scripts/home-setup.sh'), 'utf8');
  for (const [name, value] of Object.entries({ ...stand, ...sizes })) {
    const line = new RegExp(`^${name}=.*$`, 'm');
    assert.match(text, line);
    text = text.replace(line, `${name}='${value}'`);
  }
  chmodSync(folder, 0o755);
  // `tight`: the Mac has no room for the second volume, as that would take more than any disk has.
  const run = (args: string[] = [], how: { answer?: string; cut?: number; tight?: boolean } = {}) => {
    const said = how.tight === true ? text.replace(/^MAC_GB=.*$/m, 'MAC_GB=900000') : text;
    writeFileSync(at('scripts/home-setup.sh'), said, { mode: 0o755 });
    writeFileSync(at('cut'), String(how.cut ?? ''));
    writeFileSync(at('steps'), '');
    const r = spawnSync(at('scripts/home-setup.sh'), ['--account', account, ...args], {
      ...({ encoding: 'utf8', input: how.answer ?? '', timeout: 240_000 } as const),
    });
    const steps = readFileSync(at('steps'), 'utf8').length / 2;
    return { status: r.status, signal: r.signal, text: `${r.stdout}${r.stderr}`, steps };
  };
  const made = `/Library/Application Support/XinuHome/${account}`;
  return {
    run,
    made,
    place: `${made}/data`,
    second: `${made}/mac`,
    label: `local.xinubot.open-volume.${account}`,
    account,
  };
}
type Lab = ReturnType<typeof lab>;
const as = (l: Lab, text: string) =>
  spawnSync('sudo', ['-n', '-u', l.account, '/bin/sh', '-c', `cd /; ${text}`], { encoding: 'utf8' });
const ours = (l: Lab): Volume[] => volumes().filter((v) => v.Name === `XinuBot-${l.account}`);
const macs = (l: Lab): Volume[] => volumes().filter((v) => v.Name === `XinuBot-${l.account}-mac`);
const mounted = (l: Lab, place = l.place): string =>
  lines(ask('mount')).find((x) => x.includes(` on ${place} (`)) ?? '';
const facts = (path: string): string => root('stat', '-f', '%Su %Lp', path).trim();

test(
  'home-setup on a real Mac: made, used, attacked and taken away, and nothing else has changed',
  only,
  (t) => {
    const start = machine();
    // Whatever failed, the next test finds a clean Mac, and nothing keeps this one from ending. It comes before the folder of
    // the lab goes.
    let isGone = false;
    t.after(() => {
      if (isGone) return;
      spawnSync('sudo', ['-n', 'pkill', '-KILL', '-u', 'xinutrial']);
      l.run(['--remove'], { answer: 'xinutrial\n' });
    });
    const l = lab(t, 'xinutrial');

    // What the script asks of an administrator is done in its own words, so they are tried as well.
    // The first round has room for the data alone.
    let r = l.run([], { tight: true });
    for (let n = 0; n < 4 && r.status !== 0; n++) {
      t.diagnostic(r.text);
      const close = /^ {2}sudo (chmod \+a .*)$/gm;
      if (r.text.includes('every user of this Mac may sign in by SSH')) {
        root('dseditgroup', '-o', 'create', '-q', 'com.apple.access_ssh');
        root('dseditgroup', '-o', 'edit', '-a', 'admin', '-t', 'group', 'com.apple.access_ssh');
      } else if (close.test(r.text)) {
        for (const [, line = ''] of r.text.matchAll(/^ {2}sudo (chmod \+a .*)$/gm))
          root('/bin/sh', '-c', line);
      } else break;
      r = l.run([], { tight: true });
    }
    assert.equal(r.status, 0, r.text);
    t.diagnostic(r.text);

    const [volume, ...more] = ours(l);
    assert.ok(volume !== undefined && more.length === 0);
    // macOS rounds up to whole blocks.
    const gb = (n: number): number => Math.round(n / 1e6) / 1e3;
    assert.deepEqual([gb(volume.CapacityReserve), gb(volume.CapacityQuota), volume.Encryption], [1, 3, true]);
    // What is kept free for it counts as used, which the script reckons with.
    assert.ok(gb(volume.CapacityInUse) >= 1, String(volume.CapacityInUse));
    assert.match(r.text, /^home-setup: Xinu Bot gets its 3 GB, and a Mac of its own later: .*password/m);
    assert.deepEqual([macs(l).length, existsSync(l.second)], [0, false]);
    assert.doesNotMatch(root('mdutil', '-s', l.place), /Indexing enabled/);
    assert.match(mounted(l), /nodev.*nosuid.*nobrowse|nobrowse.*nosuid|nosuid.*nobrowse/);
    t.diagnostic(mounted(l));
    assert.equal(facts(l.place), 'xinutrial 700');
    assert.deepEqual(
      [facts(l.made), facts(`${l.made}/volume.key`), facts(`${l.made}/open-volume`)],
      ['root 755', 'root 400', 'root 755'],
    );
    assert.notEqual(as(l, `cat '${l.made}/volume.key'`).status, 0);
    assert.notEqual(as(l, `touch '${l.made}/x'`).status, 0);
    assert.equal(as(l, `touch '${l.place}/kept'`).status, 0);
    assert.doesNotMatch(ask('id', '-Gn', 'xinutrial'), /\b(admin|staff)\b/);
    // Nothing of it is offered on the network.
    assert.doesNotMatch(ask('dscl', '.', '-readall', '/SharePoints', 'directory_path'), /xinutrial/);

    // Again: nothing is done twice.
    const users = machine().users;
    r = l.run();
    assert.equal(r.status, 0, r.text);
    assert.deepEqual([machine().users, ours(l)[0]?.APFSVolumeUUID], [users, volume.APFSVolumeUUID]);

    // That run found room, so it made the second volume. The first one stayed open, with what lies on it.
    assert.doesNotMatch(r.text, /a Mac of its own later|Close the volume/);
    assert.equal(as(l, `ls '${l.place}/kept'`).status, 0);
    const [own] = macs(l);
    assert.ok(own !== undefined);
    assert.deepEqual([gb(own.CapacityReserve), gb(own.CapacityQuota), own.Encryption], [0, 2, true]);
    assert.notEqual(own.APFSVolumeUUID, volume.APFSVolumeUUID);
    assert.match(mounted(l, l.second), /nosuid/);
    assert.equal(facts(l.second), 'xinutrial 700');
    assert.equal(as(l, `touch '${l.second}/disk'`).status, 0);
    // macOS really holds it to its limit.
    assert.notEqual(as(l, `mkfile 3g '${l.second}/big'`).status, 0);
    assert.equal(as(l, `rm -f '${l.second}/big'`).status, 0);

    // The volume is closed, and launchd's job opens it, as at a start of the Mac. While it is closed the bot can write nothing.
    for (const v of [volume, own]) root('diskutil', 'unmount', v.APFSVolumeUUID);
    assert.deepEqual([ours(l)[0]?.Locked, macs(l)[0]?.Locked], [true, true]);
    for (const place of [l.place, l.second]) {
      assert.deepEqual([mounted(l, place), facts(place)], ['', 'root 555']);
      assert.notEqual(as(l, `touch '${place}/beside'`).status, 0);
    }
    root('launchctl', 'kickstart', `system/${l.label}`);
    for (let n = 0; n < 30 && mounted(l, l.second) === ''; n++) spawnSync('sleep', ['1']);
    assert.ok(mounted(l) !== '' && mounted(l, l.second) !== '');
    assert.equal(as(l, `ls '${l.second}/disk'`).status, 0);
    assert.equal(as(l, `ls '${l.place}/kept'`).status, 0);
    assert.match(ask('launchctl', 'print', `system/${l.label}`), /last exit code = 0/);

    // The account swaps its own folders for links to root's, all the time, while root works.
    const before = [
      l.made,
      `${l.made}/volume.key`,
      `${l.made}/open-volume`,
      '/Library/Application Support',
    ].map(facts);
    const swap = `mkdir -p ~/Library/Application\\ Support; while :; do mv ~/Library ~/away; ln -s '${l.made}' ~/Library; rm ~/Library; ln -s /Library ~/Library; rm ~/Library; mv ~/away ~/Library; done`;
    const bad = spawn(
      'sudo',
      ['-n', '-u', 'xinutrial', '/bin/sh', '-c', `cd /; HOME=/Users/$(id -un); ${swap}`],
      { stdio: 'ignore' },
    );
    bad.unref();
    for (let n = 0; n < 3; n++) {
      root('diskutil', 'unmount', 'force', volume.APFSVolumeUUID);
      r = l.run();
      assert.equal(r.status, 0, r.text);
    }
    assert.deepEqual(
      [l.made, `${l.made}/volume.key`, `${l.made}/open-volume`, '/Library/Application Support'].map(facts),
      before,
    );
    assert.equal(facts(l.place), 'xinutrial 700');

    // Another name, and still ours.
    root('diskutil', 'rename', volume.APFSVolumeUUID, 'Renamed');
    assert.equal(l.run().status, 0);
    assert.equal(ours(l).length, 0);

    // A list that somebody edited, and an answer that is no yes: nothing changes.
    const list = `${l.made}/installed.txt`;
    const there = () => [machine(), mounted(l), mounted(l, l.second), facts(`${l.made}/volume.key`)];
    let now = there();
    root('cp', '-p', list, `${list}.kept`);
    root('sed', '-i', '', '/^volume/d', list);
    r = l.run(['--remove'], { answer: 'xinutrial\n' });
    assert.match(r.text, /is not as this script left it/);
    root('mv', `${list}.kept`, list);
    assert.deepEqual(there(), now);
    now = there();
    r = l.run(['--remove'], { answer: 'no\n' });
    assert.match(r.text, /Nothing was changed/);
    assert.deepEqual(there(), now);

    // The attack still runs, and ends with the account.
    r = l.run(['--remove'], { answer: 'xinutrial\n' });
    t.diagnostic(r.text);
    assert.equal(r.status, 0, r.text);
    const left = volumes().map((v) => v.APFSVolumeUUID);
    assert.ok(!left.includes(volume.APFSVolumeUUID) && !left.includes(own.APFSVolumeUUID));
    assert.ok(
      !existsSync('/Library/Application Support/XinuHome') &&
        !existsSync(`/Library/LaunchDaemons/${l.label}.plist`),
    );
    // The administrator made the group of SSH above, and the line on the home folders of others, which shows as a plus sign.
    const plain = (m: ReturnType<typeof machine>): unknown => {
      const groups = m.groups.filter((g) => !g.startsWith('com.apple.access_ssh'));
      return JSON.parse(JSON.stringify({ ...m, groups, ssh: '' }).replaceAll(/([-rwxst]{9})\+/g, '$1'));
    };
    assert.deepEqual(plain(machine()), plain(start));
    isGone = true;
  },
);

test('home-setup on a real Mac: cut off at each step, and the Mac is as before', only, (t) => {
  const before = machine();
  const l = lab(t, 'xinucut');
  const untilDone = (args: string[]) => {
    for (let cut = 1; ; cut++) {
      const r = l.run(args, { cut, answer: 'xinucut\n' });
      if (volumes().some((v) => v.Name.startsWith('XinuBot-xinucut')))
        assert.equal(facts(`${l.made}/volume.key`), 'root 400');
      if (r.steps < cut) return r;
    }
  };
  const up = untilDone([]);
  // The first test closed the homes of others to its own account only.
  if (up.status !== 0) t.diagnostic(up.text);
  for (const [, line = ''] of up.text.matchAll(/^ {2}sudo (chmod \+a .*)$/gm)) root('/bin/sh', '-c', line);
  const again = untilDone([]);
  assert.equal(again.status, 0, again.text);
  assert.deepEqual([ours(l).length, macs(l).length], [1, 1]);
  assert.deepEqual([facts(l.place), facts(l.second)], ['xinucut 700', 'xinucut 700']);
  const down = untilDone(['--remove']);
  assert.ok(down.status === 0 || down.text.includes('nothing of Xinu Bot was set up'), down.text);
  root(
    '/bin/sh',
    '-c',
    'rmdir "$1" "$2" 2>/dev/null; true',
    'sh',
    l.made,
    '/Library/Application Support/XinuHome',
  );
  assert.deepEqual(machine(), before);
});
