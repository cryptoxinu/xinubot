import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from '../../src/lib.ts';
import { type FakeMac, OURS, homeLab } from './home-lab.ts';

const mac = { skip: process.platform !== 'darwin' && 'needs macOS' };
const files = (folder: string): string[] =>
  readdirSync(folder, { recursive: true, encoding: 'utf8' }).toSorted();
const MADE = 'Library/Application Support/XinuHome/xinubot';
const PLACE = `${MADE}/data`;
const MAC = `${MADE}/mac`;
/** With less than this only the data gets its volume. */
const BOTH = 204;
const HOME = 'Users/xinubot';
const LABEL = 'local.xinubot.open-volume.xinubot';
const JOB = `Library/LaunchDaemons/${LABEL}.plist`;
const USER = { uid: 777, guid: 'A'.repeat(36), token: true };
const EMPTY = ['Application Support', 'LaunchDaemons'];
const YES = { answer: 'xinubot\n' };

type Lab = ReturnType<typeof homeLab>;
/** Everything of the Mac that a run could have changed. */
const all = (l: Lab) => [l.mac, ...['Library', 'Users', 'Applications'].map((f) => files(l.at(f)))];
const list = (l: Lab): string[] => readFileSync(l.at(MADE, 'installed.txt'), 'utf8').split('\n').slice(0, -2);
const writeList = (l: Lab, lines: string[]): void => {
  const text = `${lines.join('\n')}\n`;
  const sum = createHash('sha256').update(text).digest('hex');
  writeFileSync(l.at(MADE, 'installed.txt'), `${text}check\t${sum}\n`);
};
const made = (l: Lab): Lab => {
  const r = l.run([l.image]);
  assert.equal(r.status, 0, r.text);
  return l;
};
/** It says why, and nothing at all is another than before. */
const stops = (l: Lab, args: string[], why: RegExp, how: { answer?: string } = YES): void => {
  const before = all(l);
  const r = l.run(args, how);
  assert.deepEqual([r.status, why.test(r.text)], [1, true], `${String(why)} in ${r.text}`);
  assert.deepEqual(all(l), before, String(why));
};

test('home-setup: --dry-run shows the steps and changes nothing', mac, (t) => {
  const l = homeLab(t);
  const before = all(l);
  const r = l.run(['--dry-run', l.image]);
  assert.equal(r.status, 0, r.text);
  const steps = [
    '-addUser',
    'openssl',
    'addVolume',
    LABEL,
    'install-mac.sh',
    'second job of root',
    'on the list',
  ];
  for (const step of [...steps, 'Nothing was changed'])
    assert.ok(r.text.includes(step), `${step} in ${r.text}`);
  assert.deepEqual(all(l), before);
  assert.equal(l.steps(), '', 'root was asked for something');
});

test('home-setup: an account, a locked volume, the app, and a second run changes nothing', mac, (t) => {
  // An administrator whose new files nobody else may read: the list is there for all the same.
  const l = homeLab(t);
  const r = l.run([l.image], { mask: '077' });
  assert.equal(r.status, 0, r.text);
  assert.equal(statSync(l.at(MADE, 'installed.txt')).mode & 0o777, 0o644);
  const now = l.mac;
  const user = now.users['xinubot'];
  assert.ok(user !== undefined && user.uid >= 20_000 && user.guid === OURS);
  const [volume, second, ...more] = now.volumes;
  assert.ok(volume !== undefined && second !== undefined && more.length === 0);
  const options = ['-stdinpassphrase', '-reserve', '20g', '-quota', '40g', '-nomount'];
  assert.deepEqual(volume.options, options);
  assert.deepEqual(second.options, ['-stdinpassphrase', '-quota', '64g', '-nomount']);
  assert.equal(second.key, volume.key);
  assert.deepEqual(now.open, { [l.at(PLACE)]: volume.uuid, [l.at(MAC)]: second.uuid });
  assert.doesNotMatch(r.text, /a Mac of its own later/);
  assert.equal(now.mountedWith, 'nobrowse,nosuid,nodev,nofollow');
  assert.deepEqual(now.jobs, [LABEL]);
  // macOS offers a folder of each new user on the network.
  assert.deepEqual([now.shares, now.groups], [{}, {}]);
  assert.deepEqual(now.excluded, [l.at(MADE, 'volume.key'), l.at(PLACE), l.at(MAC)]);
  assert.equal(readFileSync(l.at('install.log'), 'utf8'), `--account xinubot ${l.image}\n`);
  assert.match(r.text, /The key of the volume has no copy/);

  // The key lies in one file that only root can read. No other file, no word and no argument has it.
  assert.equal(statSync(l.at(MADE, 'volume.key')).mode & 0o777, 0o400);
  assert.match(volume.key, /^[0-9a-f]{64}$/);
  assert.equal(readFileSync(l.at(MADE, 'volume.key'), 'utf8'), volume.key);
  const others = ['open-volume', 'open-volume.log', 'installed.txt'].map((f) =>
    readFileSync(l.at(MADE, f), 'utf8'),
  );
  assert.ok(![r.text, l.steps(), ...others].join('\n').includes(volume.key));

  assert.equal(l.run([l.image]).status, 0);
  assert.deepEqual(l.mac, now);

  // The next start of the Mac: launchd runs the program alone, and the volume is open again.
  assert.equal(l.restart(LABEL), 0);
  assert.deepEqual(l.mac.open, now.open);
  assert.match(readFileSync(l.at(MADE, 'open-volume.log'), 'utf8'), /data is open\n.*mac is open\n$/s);
});

test('home-setup: the data gets its whole share, and the own Mac of the bot waits for room', mac, (t) => {
  const l = homeLab(t, { freeGb: BOTH - 1 });
  const said =
    /^home-setup: Xinu Bot gets its 40 GB, and a Mac of its own later: that takes 64 GB more, and (\d+) GB of the disk are free where (\d+) are needed\..*password.*$/gm;
  const first = l.run([l.image]);
  assert.equal(first.status, 0, first.text);
  // At once and again at the end, in one line.
  const lines = [...first.text.matchAll(said)].map((m) => [m[1], m[2]]);
  assert.deepEqual(lines, [
    [String(BOTH - 1), String(BOTH)],
    [String(BOTH - 1), String(BOTH)],
  ]);
  const [data, ...none] = l.mac.volumes;
  assert.ok(data !== undefined && none.length === 0);
  assert.equal(data.options[4], '40g');
  // Nothing stands at the place of the other one, so nobody takes it for a volume that is closed.
  assert.equal(existsSync(l.at(MAC)), false);
  assert.equal(existsSync(l.at('install.log')), true);

  // Still no room: nothing changes, and it is said again. 20 GB are kept for the data already.
  const now = l.mac;
  const again = l.run();
  assert.deepEqual([again.status, l.mac], [0, now], again.text);
  assert.match(again.text, new RegExp(`${String(BOTH - 21)} GB .* where ${String(BOTH - 20)} are`));

  // Room: the same command adds it, and what was there stays as it was and open.
  l.change((m) => (m.freeGb = BOTH));
  const later = l.run();
  assert.equal(later.status, 0, later.text);
  assert.doesNotMatch(later.text, /a Mac of its own later/);
  const [same, own] = l.mac.volumes;
  assert.deepEqual([same, own?.options[2]], [data, '64g']);
  assert.deepEqual(l.mac.open, { [l.at(PLACE)]: data.uuid, [l.at(MAC)]: own?.uuid });
  assert.doesNotMatch(l.steps(), /unmount/);
  assert.equal(l.restart(LABEL), 0);
  assert.equal(Object.keys(l.mac.open).length, 2);

  // What it holds by now is no reason to take it back when others fill the disk.
  l.change((m) => (m.freeGb = 60));
  const full = l.mac;
  assert.equal(l.run().status, 0);
  assert.deepEqual(l.mac, full);
  assert.equal(l.run(['--remove'], YES).status, 0);
  assert.deepEqual([l.mac.volumes, l.mac.open, files(l.at('Library'))], [[], {}, EMPTY]);
});

test('home-setup: when one volume does not open the other one does, and the job says so', mac, (t) => {
  const l = made(homeLab(t));
  const [data, own] = l.mac.volumes;
  for (const [stuck, place, id] of [
    [own, PLACE, data?.uuid],
    [data, MAC, own?.uuid],
  ] as const) {
    l.change((m) => (m.stuck = stuck?.name ?? ''));
    assert.equal(l.restart(LABEL), 1);
    assert.deepEqual(l.mac.open, { [l.at(place)]: id });
  }
  l.change((m) => delete m.stuck);
  // Data beside the closed one is not lost with it.
  l.restart(LABEL);
  l.change((m) => (m.open = { [l.at(PLACE)]: data?.uuid ?? '' }));
  chmodSync(l.at(MAC), 0o755);
  writeFileSync(l.at(MAC, 'disk.img'), 'x');
  stops(l, ['--remove'], /mac holds data although the volume is not open/);
  rmSync(l.at(MAC, 'disk.img'));
  // The list knows the volume, and this Mac does not have it.
  l.change((m) => m.volumes.pop());
  for (const args of [['--remove'], []]) stops(l, args, /is on the list and not on this Mac/);
});

test('home-setup: root goes by no path through the home folder of the account', mac, (t) => {
  const l = homeLab(t);
  const steps: string[] = [];
  for (const args of [[l.image], [l.image], ['--remove']]) {
    assert.equal(l.run(args, YES).status, 0);
    steps.push(...l.steps().split('\n'));
  }
  const home = steps.filter((s) => s.includes(l.at(HOME)));
  // As the account, or only looking.
  const rest = home.filter((s) => !/^(-u xinubot |\/bin\/sh -c if \[ -d |\/bin\/ls -A )/.test(s));
  assert.ok(home.length > 2);
  assert.deepEqual(rest, []);
});

test(
  'home-setup: wherever it is cut off or refused, the next run goes on, and no volume is without its key',
  mac,
  (t) => {
    for (const how of ['cut', 'refuse'] as const) {
      const l = homeLab(t);
      // Every run gets a little further than the one before.
      const untilDone = (args: string[]) => {
        for (let n = 1; ; n++) {
          const r = l.run(args, { [how]: n, ...YES });
          if (l.mac.volumes.length > 0)
            assert.ok(existsSync(l.at(MADE, 'volume.key')), `${how} ${n}: ${r.text}`);
          const reached = l.steps().split('\n').length > n;
          if (!reached) return { steps: n - 1, ...r };
        }
      };
      const up = untilDone([l.image]);
      assert.equal(up.status, 0, up.text);
      assert.ok(up.steps > 8, String(up.steps));
      const now = l.mac;
      const key = readFileSync(l.at(MADE, 'volume.key'), 'utf8');
      assert.deepEqual(
        now.volumes.map((v) => v.key),
        [key, key],
      );
      assert.deepEqual([Object.keys(now.users), now.jobs], [['xinubot'], [LABEL]]);
      assert.deepEqual(Object.keys(now.open), [l.at(PLACE), l.at(MAC)]);

      const down = untilDone(['--remove']);
      // Cut off after the list was gone, there is nothing left to do.
      assert.ok(down.status === 0 || down.text.includes('nothing of Xinu Bot was set up'), down.text);
      assert.ok(down.steps > 5, String(down.steps));
      assert.deepEqual([l.mac.volumes, l.mac.users, l.mac.jobs, l.mac.open], [[], {}, [], {}]);
      assert.deepEqual([l.mac.shares, l.mac.groups], [{}, {}]);
      assert.deepEqual(
        files(l.at('Library')).filter((f) => !f.endsWith('XinuHome') && !f.endsWith('/xinubot')),
        EMPTY,
      );
    }
  },
);

test('home-setup: --remove takes away what is on the list and nothing else, and asks first', mac, (t) => {
  const other = { uuid: '1'.repeat(36), name: 'Other', key: 'k', locked: false, options: [] };
  const theirs = {
    shares: { "Other's Public Folder": { path: '/Library/Elsewhere/Public', group: 'C'.repeat(36) } },
    groups: { 'com.apple.sharepoint.group.1': 'C'.repeat(36) },
  };
  const state = { jobs: ['org.example.other'], volumes: [other], users: { other: USER } };
  const l = homeLab(t, { ...state, ...theirs });
  mkdirSync(l.at('Users/other'), { mode: 0o600 });
  assert.match(l.run(['--remove']).text, /nothing of Xinu Bot was set up/);
  writeFileSync(l.at('Library/LaunchDaemons/org.example.other.plist'), 'x');
  made(l);
  writeFileSync(l.at(HOME, 'letter'), 'x');
  const before = all(l);

  const dry = l.run(['--remove', '--dry-run']);
  assert.equal(dry.status, 0, dry.text);
  for (const word of ['deleteVolume', '-deleteUser', 'It would ask now'])
    assert.ok(dry.text.includes(word), dry.text);
  assert.deepEqual([all(l), l.steps()], [before, '']);

  // Any answer but the name changes nothing at all.
  for (const answer of ['', '\n', 'yes\n']) {
    const r = l.run(['--remove'], { answer });
    assert.equal(r.status, 0, r.text);
    assert.ok(r.text.includes('letter') && r.text.includes(l.at(HOME)), r.text);
    assert.deepEqual(all(l), before);
  }
  // A program of the account that launchd did not start is ended too.
  l.change((m) => (m.running = [m.users['xinubot']?.uid ?? 0]));
  const r = l.run(['--remove'], YES);
  assert.equal(r.status, 0, r.text);
  assert.deepEqual(l.mac.running, []);
  assert.deepEqual(
    [l.mac.volumes, Object.keys(l.mac.users), l.mac.jobs],
    [[other], ['other'], ['org.example.other']],
  );
  assert.deepEqual({ shares: l.mac.shares, groups: l.mac.groups }, theirs);
  assert.deepEqual(files(l.at('Library')), [...EMPTY, 'LaunchDaemons/org.example.other.plist']);
  assert.deepEqual([files(l.at('Applications')), readdirSync(l.at('Users'))], [[], ['other']]);
});

test('home-setup: --remove stops at a list that is not as it was written', mac, (t) => {
  const l = made(homeLab(t));
  const path = l.at(MADE, 'installed.txt');
  const whole = readFileSync(path, 'utf8');
  const damaged = {
    empty: '',
    short: whole.slice(0, 40),
    'without the volume': whole.replace(/^volume.*\n/gm, ''),
    'Windows line ends': whole.replaceAll('\n', '\r\n'),
    spaces: whole.replaceAll('\t', ' '),
  };
  for (const [what, text] of Object.entries(damaged)) {
    writeFileSync(path, text);
    stops(l, ['--remove'], /is not as this script left it/);
    assert.ok(existsSync(l.at(MADE, 'volume.key')), what);
  }
  rmSync(path);
  stops(l, ['--remove'], /has no list, but it holds: data, mac, open-volume/);
  writeFileSync(path, whole);
  chmodSync(path, 0);
  stops(l, ['--remove'], /cannot be read/);
  chmodSync(path, 0o644);
  // Whole, but it knows nothing of a volume that is there.
  writeList(
    l,
    list(l).filter((x) => !/^(mac-)?volume/.test(x)),
  );
  stops(l, ['--remove'], /this script did not make/);
});

test('home-setup: a volume that is not surely found or not surely ours stops it', mac, (t) => {
  const l = made(homeLab(t, { freeGb: BOTH - 1 }));
  const [ours] = l.mac.volumes;
  assert.ok(ours !== undefined);
  const box = (...volumes: object[]) =>
    JSON.stringify({ Containers: [{ ContainerReference: 'disk9', Volumes: volumes }] });
  const named = { Name: ours.name, APFSVolumeUUID: ours.uuid };
  const answers = [
    ...[box({ APFSVolumeUUID: ours.uuid }, named), box({ Name: 'x' }, named), '{"Containers":[]}', '{}', ''],
    JSON.stringify({ Containers: [{ ContainerReference: 'disk9' }] }),
  ];
  for (const listing of answers)
    for (const args of [['--remove'], []]) {
      l.change((m) => (m.listing = listing));
      stops(l, args, /could not be read whole/);
    }
  l.change((m) => (m.listing = box(named, named)));
  stops(l, ['--remove'], /two volumes/);
  // It lies on a disk that is not attached.
  l.change((m) => (m.listing = box({ Name: 'Data', APFSVolumeUUID: '0'.repeat(36) })));
  stops(l, ['--remove'], /not on this Mac.*its key stays/s);
  l.change((m) => delete m.listing);
  // Ours is gone, and another one has its name.
  l.change((m) => m.volumes.forEach((v) => (v.uuid = 'F'.repeat(36))));
  l.change((m) => (m.open = {}));
  stops(l, ['--remove'], /not on this Mac/);
  l.change((m) => m.volumes.forEach((v) => (v.uuid = ours.uuid)));
  // Made, and cut off before its identity was noted: the key says whether it is ours.
  writeList(
    l,
    list(l).filter((x) => !/^(volume-id|prepared)/.test(x)),
  );
  l.change((m) => m.volumes.forEach((v) => (v.key = 'another')));
  stops(l, ['--remove'], /this script did not make/);
  l.change((m) => m.volumes.forEach((v) => (v.key = ours.key)));
  // With another name it is still ours.
  assert.equal(l.run().status, 0);
  l.change((m) => m.volumes.forEach((v) => (v.name = 'My bot')));
  assert.equal(l.run(['--remove'], YES).status, 0);
  assert.deepEqual([l.mac.volumes, existsSync(l.at(MADE))], [[], false]);
});

test('home-setup: data beside the volume, and another account of the same name, stay', mac, (t) => {
  const beside = made(homeLab(t));
  const data = beside.at(HOME, 'Library/Application Support/XinuBot');
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, 'xinu.db'), 'x');
  stops(beside, ['--remove'], /holds data that is not on the volume/);

  // It never got to the volume, and the app went to work in the home folder.
  const early = homeLab(t, { badKey: true });
  assert.match(early.run().text, /the volume was not made/);
  early.change((m) => (m.volumes = []));
  mkdirSync(early.at(HOME, 'Library/Application Support/XinuBot/run'), { recursive: true });
  stops(early, ['--remove'], /holds data that is not on the volume/);
  assert.match(early.run().text, /holds data already/);

  const other = made(homeLab(t));
  other.change((m) => (m.users['xinubot'] = { ...USER, uid: m.users['xinubot']?.uid ?? 0 }));
  for (const args of [['--remove'], []]) stops(other, args, /a user xinubot that this script did not make/);

  // Deleted by hand: the job of root for its number goes all the same.
  const gone = made(homeLab(t));
  gone.change((m) => (m.users = {}));
  rmSync(gone.at(HOME), { recursive: true });
  assert.equal(gone.run(['--remove'], YES).status, 0);
  assert.deepEqual(files(gone.at('Library')), EMPTY);
});

test('home-setup: something else at the place, a closed volume and a long list of mounts', mac, (t) => {
  const l = made(homeLab(t));
  const { open } = l.mac;
  // Data at the place while the volume is not open there.
  l.change((m) => (m.open = {}));
  writeFileSync(l.at(PLACE, 'xinu.db'), 'x');
  stops(l, ['--remove'], /holds data although the volume is not open/);
  rmSync(l.at(PLACE, 'xinu.db'));
  // Another volume there is not ours: the next run does not take it for open.
  l.change((m) => (m.open = { [l.at(PLACE)]: '9'.repeat(36) }));
  assert.match(l.run().text, /the volume did not open/);
  // Ours at another place goes to its own.
  const [uuid = ''] = Object.values(open);
  l.change((m) => (m.open = { '/Volumes/XinuBot': uuid }));
  assert.equal(l.run().status, 0);
  assert.deepEqual(l.mac.open, open);
  // More than one buffer of a pipe.
  const many = Object.fromEntries(
    Array.from({ length: 3000 }, (_, i) => [`/Volumes/simulator-${i}`, 'x'.repeat(36)]),
  );
  l.change((m) => (m.open = { ...open, ...many }));
  const now = l.mac;
  assert.equal(l.run().status, 0);
  assert.deepEqual(l.mac, now);
  l.change((m) => (m.open = { ...open, [l.at(HOME, 'share')]: 'x'.repeat(36) }));
  stops(l, ['--remove'], /something else is open inside/);
});

test('home-setup: it begins only where it can end well', mac, (t) => {
  const foreign = { uuid: 'A'.repeat(36), name: 'XinuBot-xinubot', key: '', locked: false, options: [] };
  const cases: [Partial<FakeMac>, RegExp][] = [
    [{ fileVault: false }, /FileVault is off/],
    [{ freeGb: 139 }, /only 139 GB .* and 140 are needed: 40 for .* and 100 that stay for the other work/],
    [{ users: { xinubot: USER } }, /a user xinubot that this script did not make/],
    [{ volumes: [foreign] }, /this script did not make it/],
    [{ ssh: 'all' }, /every user of this Mac may sign in by SSH/],
  ];
  for (const [state, why] of cases) stops(homeLab(t, state), [], why);
  assert.equal(homeLab(t, { freeGb: 140 }).run().status, 0);

  const l = homeLab(t);
  mkdirSync(l.at(HOME));
  stops(l, [], /left from an earlier user/);
  rmSync(l.at(HOME), { recursive: true });
  const words = ['--account', '--remove', '--other', 'a', 'x'];
  const [account, remove, wrong, a, x] = words as [string, string, string, string, string];
  for (const args of [[account, '-x'], [account, 'A b'], [account], [wrong], [a, a, a], [remove, x]])
    stops(l, args, /home-setup/);
  stops(l, [l.at('none.dmg')], /no such image/);
  const good = readFileSync(l.at('scripts/verify-release.sh'), 'utf8');
  writeFileSync(l.at('scripts/verify-release.sh'), `#!/bin/bash\n[ "$1" != '${l.image}' ]\n`);
  stops(l, [l.image], /not a release of Xinu Bot/);
  writeFileSync(l.at('scripts/verify-release.sh'), good);
  chmodSync(l.at('Library/Application Support'), 0o775);
  stops(l, [], /others than root may change/);
  chmodSync(l.at('Library/Application Support'), 0o755);
  writeFileSync(l.at('refused'), '');
  stops(l, [], /not an administrator/);
});

test(
  'home-setup: before the app it stops where the account could read others or sign in by SSH',
  mac,
  (t) => {
    const l = homeLab(t);
    mkdirSync(l.at('Users/other'));
    const r = l.run([l.image]);
    assert.equal(r.status, 1);
    assert.match(r.text, /chmod \+a "xinubot deny .*Users\/other/);
    chmodSync(l.at('Users/other'), 0o600);
    l.change((m) => (m.ssh = 'some and the bot'));
    assert.match(l.run([l.image]).text, /xinubot may sign in by SSH/);
    assert.equal(existsSync(l.at('install.log')), false);
    l.change((m) => (m.ssh = 'some'));
    made(l);
  },
);

test('home-setup: links of others, a wrong key and a lost key stop it', mac, (t) => {
  const linked = homeLab(t);
  mkdirSync(linked.at('Library/Application Support/XinuHome'));
  symlinkSync(linked.at('Applications'), linked.at(MADE));
  stops(linked, [], /is a link/);

  // The account put a link in the place of its own folder. Nothing of root goes there.
  const moved = made(homeLab(t));
  mkdirSync(moved.at(HOME, 'Library'));
  renameSync(moved.at(HOME, 'Library'), moved.at(HOME, 'old'));
  symlinkSync(moved.at('Library'), moved.at(HOME, 'Library'));
  const before = files(moved.at('Library'));
  assert.equal(moved.run().status, 0);
  assert.deepEqual(files(moved.at('Library')), before);

  // This is found out now, and not after the next restart.
  assert.match(homeLab(t, { badKey: true }).run().text, /the volume was not made/);

  const lost = made(homeLab(t));
  lost.restart(LABEL);
  rmSync(lost.at(MADE, 'volume.key'), { force: true });
  assert.match(lost.run().text, /the key of the volume .* is gone/);
  assert.equal(lost.mac.volumes.length, 2);
  writeFileSync(lost.at(JOB), readFileSync(lost.at(JOB), 'utf8').replace('open-volume<', 'other<'));
  stops(lost, ['--remove'], /not the job that this script made/);
});

test(
  'home-setup: the install-mac.sh of this repository takes what it is given, or it is not begun',
  mac,
  (t) => {
    const l = homeLab(t);
    const real = join(ROOT, 'scripts/install-mac.sh');
    copyFileSync(real, l.at('scripts/install-mac.sh'));
    if (!readFileSync(real, 'utf8').includes('--account <name>')) stops(l, [l.image], /is too old/);
    else assert.doesNotMatch(l.run(['--dry-run', l.image]).text, /is too old/);
  },
);
