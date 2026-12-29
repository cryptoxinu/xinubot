import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { ROOT } from '../../src/lib.ts';
import { byCommand } from '../../src/skips.ts';

/**
 * home-setup.sh for real, with root, on a Mac that is thrown away after the run. It makes users, volumes and jobs, so it
 * runs nowhere else: `XINU_HOME_REAL=yes node --test tools/test/install/home-real.test.ts` on a machine of GitHub's.
 *
 * In the first test an administrator with a password of its own sets it up, and each password is typed at the question of
 * macOS. Made up is what that Mac cannot do:
 * - FileVault is off there, so the script is told that it is on.
 * - The right to unlock the disk can only be given by the one user there who has it, and nobody knows that password. So the
 *   real command asks for both passwords and looks at both; its refusal for this one reason alone is taken for a yes, and any
 *   other is not.
 * - The image is a small one, made here: an app that does nothing and is signed by nobody. So the look at the release is told
 *   that GitHub built it, that it is signed for release and that Apple notarised it. All else that verify-release.sh and
 *   install-mac.sh do with it is real, except for the reader, which is a small file that takes longer to come than sudo
 *   remembers a password there.
 * The sizes are smaller. The second test has nobody who types: it gives the password as a word, and has no image.
 */
const { env } = process;
const thrownAway =
  process.platform === 'darwin' &&
  env['GITHUB_ACTIONS'] === 'true' &&
  env['RUNNER_ENVIRONMENT'] === 'github-hosted';
const only = {
  skip:
    (env['XINU_HOME_REAL'] !== 'yes' || !thrownAway) &&
    byCommand('needs a Mac that is thrown away', 'tools/test/install/home-real.test.ts'),
};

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
  // Timetables and mail lie outside of the home folder of who made them.
  timed: lines(
    root(
      'find',
      '/private/var/at/tabs',
      '/private/var/at/jobs',
      '/private/var/mail',
      '-type',
      'f',
      '!',
      '-name',
      '.*',
    ),
  ),
});

/** Seconds that somebody thinks before they type the name of what is to be deleted. */
const THINKS = 80;
/** Types an answer at each question for a password, and notes the question. The answers lie in a file of its user alone. */
const TYPE = `
set answers [split [string trimright [read [open [lindex $argv 0]]] "."] "\\n"]
set timeout 200
eval spawn -noecho [lrange $argv 1 end]
set n 0
expect {
  -re {[Pp]assword[^\\r\\n]*: ?$} {
    if {$n >= [llength $answers]} { send_user "\\nONE QUESTION TOO MANY\\n"; exit 98 }
    send -- "[lindex $answers $n]\\r"; incr n; send_user "<answer $n>\\n"; exp_continue
  }
  -re {Type (\\S+) to delete all of it[^\\r\\n]*: ?$} {
    set name $expect_out(1,string)
    sleep ${String(THINKS)}
    send -- "$name\\r"
    exp_continue
  }
  timeout { send_user "\\nNOTHING MORE CAME\\n"; exit 99 }
  eof {}
}
exit [lindex [wait] 3]
`;
/** An administrator with a password that is known. */
const HELPER = 'xinuadmin';
/** A folder beside the home folders that belongs to nobody. */
const OTHER = 'xinuother';
/** GitHub asks no administrator for a password. This one is asked, as on every other Mac. */
const RULE = '/private/etc/sudoers.d/zz-xinu-home-real';
/** Seconds that the reader of the test takes to come. sudo remembers a password of that administrator for one minute. */
const SLOW = 100;
/** What puts later builds in place, as the app of the test names it. */
const PLACER = 'org.example.host.place';
const READERS = '/Library/Application Support/Xinu Bot';
/** The folders for temporary files that macOS made for the user with this number. */
const temporary = (uid: string): string[] =>
  lines(root('find', '/private/var/folders', '-mindepth', '2', '-maxdepth', '2', '-user', uid));

function lab(t: TestContext, account: string) {
  // Where the other administrator can go too, which is not so in the folder for temporary files of this account.
  const folder = mkdtempSync('/private/tmp/xinu-home-real-');
  t.after(() => {
    root('rm', '-rf', folder);
  });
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
      `if [ "$1" = -secureTokenStatus ]; then
  if [ "$2" = ${account} ] && [ ! -e '${at('free/given')}' ]; then exec /usr/sbin/sysadminctl "$@"; fi
  echo ENABLED
  exit
fi
if [ "$1" = -secureTokenOn ]; then
  if [ -t 0 ]; then
    if [ -e '${at('free/honest')}' ]; then exec /usr/sbin/sysadminctl "$@"; fi
    { /usr/sbin/sysadminctl "$@" 2>&1 1>&3 | tee '${at('free/said')}' >&2; } 3>&1
    grep -q 'No existing SEP credential' '${at('free/said')}' || exit 0
  fi
  touch '${at('free/given')}'
  exit 0
fi
if [ "$1" = -addUser ] && [ ! -t 0 ]; then
  exec /usr/sbin/sysadminctl -addUser "$2" -fullName "$4" -UID "$6" -GID "$8" -password "$(/usr/bin/openssl rand -hex 16)"
fi
exec /usr/sbin/sysadminctl "$@"`,
    ),
    SUDO: program(
      'sudo',
      `case "$1 $2" in '-n -v' | '-k -n') exec /usr/bin/sudo -n "$@" ;; esac
echo x >> '${at('steps')}'
if [ "$(cat '${at('cut')}')" = "$(grep -c '' '${at('steps')}')" ]; then kill -9 $PPID; exit 1; fi
[ "$1" != -k ] || exit 0
exec /usr/bin/sudo -n "$@"`,
    ),
  };
  const sizes = { DATA_GB: 3, RESERVE_GB: 1, MAC_GB: 2, MAC_MOST_GB: 2, OTHERS_GB: 5 };
  let text = readFileSync(join(ROOT, 'scripts/home-setup.sh'), 'utf8');
  for (const [name, value] of Object.entries({ ...stand, ...sizes })) {
    const line = new RegExp(`^${name}=.*$`, 'm');
    assert.match(text, line);
    text = text.replace(line, `${name}='${value}'`);
  }
  chmodSync(folder, 0o755);
  mkdirSync(at('free'));
  chmodSync(at('free'), 0o777);
  writeFileSync(at('type.exp'), TYPE);
  /** Runs a command with somebody who types these passwords, one at each question. */
  const type = (passwords: string[], command: string[], as?: string) => {
    // The dot ends the file, so that an empty answer at the end counts too.
    writeFileSync(at('answers'), `${passwords.join('\n')}.`, { mode: 0o600 });
    if (as !== undefined) root('chown', as, at('answers'));
    const who = as === undefined ? [] : ['-H', '-u', as];
    const r = spawnSync(
      'sudo',
      ['-n', ...who, '/usr/bin/expect', at('type.exp'), at('answers'), ...command],
      {
        ...({ encoding: 'utf8', timeout: 480_000 } as const),
      },
    );
    rmSync(at('answers'), { force: true });
    const text = `${r.stdout}${r.stderr}`.replaceAll('\r', '');
    for (const one of passwords) assert.ok(one === '' || !text.includes(one), 'a password was shown');
    return {
      status: r.status,
      text,
      asked: [...text.matchAll(/^(.*: ?)<answer \d+>$/gm)].map((m) => m[1]?.trim()),
    };
  };
  /** The administrator at the Mac: sudo is macOS's own, and asks. `before` is what they typed in the same window. */
  const typed = (passwords: string[], args: string[] = [], before = 'true') => {
    const own = text.replace(/^MAC_GB=.*$/m, 'MAC_GB=900000').replace(/^SUDO=.*$/m, 'SUDO=/usr/bin/sudo');
    writeFileSync(at('scripts/home-setup.sh'), own, { mode: 0o755 });
    const window = ['/bin/bash', '-c', `${before} && exec "$0" "$@"`, at('scripts/home-setup.sh')];
    return type(passwords, [...window, '--account', account, ...args], HELPER);
  };
  /** The kit of a release with its image, as far as nobody's signature allows it. */
  const image = (): string => {
    const app = at('image/Xinu Host.app/Contents');
    mkdirSync(join(app, 'MacOS'), { recursive: true });
    const waits = 'int pause(void); int main(void) { for (;;) pause(); }';
    for (const name of ['Xinu Host', 'xinu-place'])
      execFileSync('cc', ['-x', 'c', '-o', join(app, 'MacOS', name), '-'], { input: waits });
    const facts = {
      ...{
        CFBundleIdentifier: 'org.example.host',
        CFBundleExecutable: 'Xinu Host',
        CFBundlePackageType: 'APPL',
      },
      ...{ CFBundleShortVersionString: '1.0', CFBundleVersion: '7', XinuPlaceId: PLACER },
    };
    writeFileSync(join(app, 'Info.plist'), JSON.stringify(facts));
    ask('plutil', '-convert', 'xml1', join(app, 'Info.plist'));
    ask('codesign', '--force', '--deep', '--sign', '-', at('image/Xinu Host.app'));
    const create = [
      'create',
      '-quiet',
      '-volname',
      'Xinu Host',
      '-srcfolder',
      at('image'),
      at('Xinu-Host.dmg'),
    ];
    ask('hdiutil', ...create);
    const sum = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex');
    const host = { sha256: sum(at('Xinu-Host.dmg')), bundleId: 'org.example.host', commit: 'a'.repeat(40) };
    writeFileSync(at('release.json'), JSON.stringify({ host: { ...host, version: '1.0', build: '7' } }));
    mkdirSync(at('apps/mac/Config'), { recursive: true });
    const names = ['XINU_TEAM = TEAM', 'XINU_PREFIX = org.example', 'XINU_REPOSITORY = example/none'];
    writeFileSync(at('apps/mac/Config/Identity.local.xcconfig'), `${names.join('\n')}\n`);
    writeFileSync(at('the-reader'), randomBytes(4096));
    const kit = (name: string, lines: Record<string, string>): void => {
      let script = readFileSync(join(ROOT, 'scripts', name), 'utf8');
      for (const [word, value] of Object.entries(lines)) {
        const line = new RegExp(`^${word}=.*$`, 'm');
        assert.match(script, line);
        script = script.replace(line, `${word}='${value}'`);
      }
      writeFileSync(at('scripts', name), script, { mode: 0o755 });
    };
    kit('verify-release.sh', {
      GH: program('gh', 'exit 0'),
      CODESIGN: program(
        'codesign',
        'case "$*" in *certificate* | *notarized*) exit 0 ;; esac\nexec /usr/bin/codesign "$@"',
      ),
    });
    kit('install-mac.sh', {
      READER_SHA: sum(at('the-reader')),
      READER_SIZE: '4096',
      CURL: program(
        'curl',
        `while [ $# -gt 0 ]; do [ "$1" != --output ] || out=$2; shift; done
sleep ${String(SLOW)}
cp '${at('the-reader')}' "$out"`,
      ),
    });
    return at('Xinu-Host.dmg');
  };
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
    type,
    typed,
    image,
    /** macOS's own answer to the question for the right to unlock counts, and is no yes. */
    honest: (on: boolean) => {
      if (on) writeFileSync(at('free/honest'), '');
      else rmSync(at('free/honest'));
    },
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
    const word = () => randomBytes(12).toString('hex');
    const [mine, chosen] = [word(), word()];
    let isGone = false;
    // Whatever failed, the next test finds a clean Mac, and nothing keeps this one from ending. It comes before the folder of
    // the lab goes.
    t.after(() => {
      if (!isGone) {
        spawnSync('sudo', ['-n', 'pkill', '-KILL', '-u', 'xinutrial']);
        l.run(['--remove'], { answer: 'xinutrial\n' });
      }
      root('/usr/sbin/sysadminctl', '-deleteUser', HELPER);
      root('rm', '-rf', `/Users/${OTHER}`);
      root('rm', '-f', RULE);
    });
    const l = lab(t, 'xinutrial');
    const add = [
      '/usr/sbin/sysadminctl',
      '-addUser',
      HELPER,
      '-fullName',
      'Xinu Admin',
      '-admin',
      '-password',
      '-',
    ];
    assert.equal(l.type([mine], add).status, 0);
    const write =
      'umask 337; printf "%s ALL=(ALL) PASSWD: ALL\\nDefaults:%s timestamp_timeout=1\\n" "$1" "$1" > "$2" && visudo -c >&2';
    root('/bin/sh', '-c', write, 'sh', HELPER, RULE);
    const free = ['-n', '-H', '-u', HELPER, '/usr/bin/sudo', '-n', 'true'];
    assert.notEqual(spawnSync('sudo', free).status, 0, 'sudo asks this administrator for no password');
    // Closed to every user by its mode, and open to the group "everyone" that the account gets.
    root('install', '-d', '-o', 'root', '-g', 'everyone', '-m', '750', `/Users/${OTHER}`);

    // What the script asks of an administrator first is done in its own words, so they are tried as well. It tells all of it
    // at once: after one look there is nothing left.
    let r = l.run(['--dry-run']);
    t.diagnostic(r.text);
    if (r.status !== 0) {
      assert.match(r.text, /no password was asked for/);
      if (r.text.includes('may sign in by SSH')) {
        root('dseditgroup', '-o', 'create', '-q', 'com.apple.access_ssh');
        root('dseditgroup', '-o', 'edit', '-a', 'admin', '-t', 'group', 'com.apple.access_ssh');
      }
      const line = /^ +sudo (chmod o-x .*)$/m.exec(r.text)?.[1];
      if (line !== undefined) root('/bin/sh', '-c', line);
      r = l.run(['--dry-run']);
      assert.equal(r.status, 0, r.text);
    }
    // Most Macs have this folder of macOS. Where it is missing the installer makes it, and it stays there, empty.
    root('install', '-d', '-m', '1755', '/Library/PrivilegedHelperTools');
    const start = machine();

    // Four passwords, typed at the questions of macOS, in the order that was said. The first round has room for the data alone.
    const [first, second, third, fourth] = [
      `Your own password, the one of ${HELPER}:`,
      'User password:',
      `Enter password for ${HELPER} :`,
      'Enter password for Xinu Bot (xinutrial) :',
    ];
    const told = (text: string) => [...text.matchAll(/^ {2}\d+\. (.*)$/gm)].length;
    // GitHub's own administrator is asked for no password, so that one is not announced.
    assert.match(r.text, /asked for 3 passwords, in this order.*\n {2}1\. a NEW password/);
    // A moment ago sudo was used in the same window, as for the line that closes the home folders: the first question comes
    // all the same. Then somebody only pressed Return.
    let by = l.typed([mine, mine, ''], [], 'sudo true');
    t.diagnostic(by.text);
    assert.deepEqual([by.status, by.asked, told(by.text)], [1, ['Password:', first, second], 4], by.text);
    const line = /the new password of Xinu Bot is empty.*: sudo (passwd xinutrial)/.exec(by.text)?.[1];
    assert.ok(line !== undefined, by.text);
    assert.equal(l.type([chosen, chosen], line.split(' ')).status, 0);
    assert.notEqual(spawnSync('dscl', ['.', '-authonly', 'xinutrial', '']).status, 0);
    // Each of the two typed wrongly, as somebody does who takes one for the other.
    by = l.typed([mine, chosen]);
    assert.deepEqual([by.status, by.asked, told(by.text)], [1, [first, third], 3], by.text);
    by = l.typed([mine, mine, mine]);
    assert.deepEqual([by.status, by.asked], [1, [first, third, fourth]], by.text);
    assert.match(by.text, /Incorrect password for user[^]*one of the two passwords was not the right one/);
    assert.equal(volumes().filter((v) => v.Name.startsWith('XinuBot-xinutrial')).length, 0);
    // Both are right, and this Mac cannot give the right all the same. Then no password is blamed.
    l.honest(true);
    by = l.typed([mine, mine, chosen]);
    assert.deepEqual([by.status, by.asked], [1, [first, third, fourth]], by.text);
    assert.match(by.text, /No existing SEP credential[^]*it was not a password/);
    l.honest(false);
    // From here on that one answer is taken for a yes. It finds the one folder of others that only the account itself can try.
    by = l.typed([mine, mine, chosen]);
    t.diagnostic(by.text);
    assert.deepEqual([by.status, by.asked], [1, [first, third, fourth]], by.text);
    const close = /^ {2}sudo (chmod \+a .*xinuother)$/m.exec(by.text)?.[1];
    assert.ok(close !== undefined, by.text);
    root('/bin/sh', '-c', close);
    // What is left asks for the own password alone, and its own user is one who may.
    by = l.typed([mine]);
    t.diagnostic(by.text);
    assert.deepEqual([by.status, by.asked, told(by.text)], [0, [first], 1], by.text);
    r = l.run([], { tight: true });
    assert.equal(r.status, 0, r.text);

    const [volume, ...more] = ours(l);
    assert.ok(volume !== undefined && more.length === 0);
    // macOS rounds up to whole blocks.
    const gb = (n: number): number => Math.round(n / 1e6) / 1e3;
    assert.deepEqual([gb(volume.CapacityReserve), gb(volume.CapacityQuota), volume.Encryption], [1, 3, true]);
    // What is kept free for it counts as used, which the script reckons with.
    assert.ok(gb(volume.CapacityInUse) >= 1, String(volume.CapacityInUse));
    assert.match(by.text, /^home-setup: Xinu Bot gets its 3 GB, and a Mac of its own later: .*password/m);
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

    // The app, in the same way: one password at the start, and no other question however long the reader takes.
    const [apps, tools] = ['/Applications', '/Library/PrivilegedHelperTools'];
    const uid = String(ask('id', '-u', 'xinutrial').trim());
    const job = `${PLACER}.${uid}`;
    const others = [apps, tools].map((f) => (existsSync(f) ? lines(root('ls', '-A', f)) : []));
    const began = Date.now();
    by = l.typed([mine], [l.image()]);
    t.diagnostic(by.text);
    assert.deepEqual([by.status, by.asked, told(by.text)], [0, [first], 1], by.text);
    assert.ok(Date.now() - began > SLOW * 1000);
    assert.match(
      by.text,
      /later builds are put in place[^]*Now sign in as Xinu Bot \(xinutrial\), open Xinu Host/,
    );
    assert.equal(facts(`${apps}/Xinu Host.app`), 'root 755');
    assert.notEqual(as(l, `touch '${apps}/Xinu Host.app/Contents/x'`).status, 0);
    assert.match(ask('launchctl', 'print', `system/${job}`), /state = running/);
    assert.deepEqual(readdirSync(`${READERS}/models`).length, 1);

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
    assert.deepEqual([gb(own.CapacityReserve), gb(own.CapacityQuota), own.Encryption], [2, 2, true]);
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

    // It also leaves something that would start in the next account of its name.
    assert.equal(as(l, `echo '0 0 1 1 * true' | crontab - && echo true | at now + 5 days`).status, 0);
    assert.match(machine().timed.join(' '), /jobs\/\S+ .*tabs\/xinutrial/);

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

    // What macOS keeps for the account outside of its home folder, with something in it.
    const cache = as(l, 'cd "$(getconf DARWIN_USER_CACHE_DIR)" && echo x > kept && pwd -P').stdout.trim();
    const [folder = '', ...none] = temporary(uid);
    assert.ok(none.length === 0 && cache.startsWith(`${folder}/`), `${cache} in ${folder}`);
    t.diagnostic(folder);
    // Nobody but root can put another one in its place.
    assert.equal(facts(join(folder, '..')), 'root 755');

    // The attack still runs, and ends with the account.
    // The administrator types one password, and then thinks for longer than sudo remembers it.
    by = l.typed([mine], ['--remove']);
    t.diagnostic(by.text);
    assert.deepEqual([by.status, by.asked], [0, [first]], by.text);
    const left = volumes().map((v) => v.APFSVolumeUUID);
    assert.ok(!left.includes(volume.APFSVolumeUUID) && !left.includes(own.APFSVolumeUUID));
    assert.ok(
      !existsSync('/Library/Application Support/XinuHome') &&
        !existsSync(`/Library/LaunchDaemons/${l.label}.plist`),
    );
    assert.deepEqual(temporary(uid), []);
    // The app went, with what puts later builds in place. The reader stays, and the line that it says takes it away.
    assert.deepEqual(
      [apps, tools].map((f) => (existsSync(f) ? lines(root('ls', '-A', f)) : [])),
      others,
    );
    assert.notEqual(spawnSync('launchctl', ['print', `system/${job}`]).status, 0);
    const reader = /What stays is the reader, .*: sudo (.*)$/m.exec(by.text)?.[1];
    assert.ok(reader !== undefined, by.text);
    root('/bin/sh', '-c', reader);
    root('rmdir', READERS);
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
