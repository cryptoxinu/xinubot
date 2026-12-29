import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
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
import { onMac } from '../../src/skips.ts';

const mac = { skip: process.platform !== 'darwin' && onMac('needs macOS') };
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
const TCC = 'Library/Application Support/com.apple.TCC/TCC.db';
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

/** Its question says this, and any answer but the name changes nothing. */
const asks = (l: Lab, what: RegExp): void => {
  const before = all(l);
  const r = l.run(['--remove'], { answer: 'no\n' });
  assert.deepEqual([r.status, what.test(r.text)], [0, true], `${String(what)} in ${r.text}`);
  assert.deepEqual(all(l), before);
};

test('home-setup: --dry-run shows the steps and changes nothing', mac, (t) => {
  const l = homeLab(t);
  const before = all(l);
  const r = l.run(['--dry-run', l.image]);
  assert.equal(r.status, 0, r.text);
  const steps = [
    '-addUser',
    '-secureTokenOn',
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
  // All of it is kept free: a write that finds no room would harm the disk of that Mac.
  assert.deepEqual(second.options, ['-stdinpassphrase', '-reserve', '100g', '-quota', '100g', '-nomount']);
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
  assert.match(r.text, /Now sign in as Xinu Bot, open Xinu Host/);
  assert.equal(l.steps().trimEnd().split('\n').at(-1)?.trim(), '-k', 'macOS still knows the password');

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
  // Once, at the end, in one line.
  const lines = [...first.text.matchAll(said)].map((m) => [m[1], m[2]]);
  assert.deepEqual(lines, [[String(BOTH - 1), String(BOTH)]]);
  assert.match(first.text, /Check the image and put Xinu Host in place[^]*a Mac of its own later/);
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
  assert.deepEqual([same, own?.options.slice(1, 5)], [data, ['-reserve', '64g', '-quota', '64g']]);
  assert.deepEqual(l.mac.open, { [l.at(PLACE)]: data.uuid, [l.at(MAC)]: own?.uuid });
  assert.doesNotMatch(l.steps(), /unmount/);
  assert.equal(l.restart(LABEL), 0);
  assert.equal(Object.keys(l.mac.open).length, 2);

  // What it holds by now is no reason to take it back when others fill the disk.
  // The 20 and the 64 GB that are kept for the two volumes count as used, so the others have 40.
  l.change((m) => (m.freeGb = 40 + 20 + 64));
  const full = l.mac;
  assert.equal(l.run().status, 0);
  assert.deepEqual(l.mac, full);
  assert.equal(l.run(['--remove'], YES).status, 0);
  assert.deepEqual([l.mac.volumes, l.mac.open, files(l.at('Library'))], [[], {}, EMPTY]);
});

test('home-setup: the own Mac of the bot gets a third of what is free, within its limits', mac, (t) => {
  for (const [freeGb, size] of [
    // Then the 100 GB for the others and the 40 for the data come first.
    [BOTH, 64],
    [206, 66],
    [450, 150],
    [887, 250],
  ] as const) {
    const l = homeLab(t, { freeGb });
    const r = l.run();
    assert.equal(r.status, 0, r.text);
    const [, own] = l.mac.volumes;
    assert.deepEqual(own?.options.slice(1, 5), ['-reserve', `${size}g`, '-quota', `${size}g`], `${freeGb}`);
    assert.match(r.text, new RegExp(`own Mac: ${size} GB are kept free for it, and it takes no more`));
  }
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
  stops(l, [], /is on the list and not on this Mac/);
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
  const rest = home.filter((s) => !/^(-u xinubot |\/bin\/sh -c if \[ -d |\/bin\/ls -Aq )/.test(s));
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

  // However long somebody thinks about the question, sudo does not ask again.
  rmSync(l.at('awake'));
  // Any answer but the name changes nothing at all.
  for (const answer of ['', '\n', 'yes\n']) {
    const r = l.run(['--remove'], { answer });
    assert.equal(r.status, 0, r.text);
    assert.ok(r.text.includes('letter') && r.text.includes(l.at(HOME)), r.text);
    assert.deepEqual(all(l), before);
  }
  assert.ok(existsSync(l.at('awake')), 'nothing keeps the password known');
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
  l.shut();
  l.change((m) => (m.listing = box({ Name: 'Data', APFSVolumeUUID: '0'.repeat(36) })));
  asks(l, /THE KEY OF A VOLUME THAT IS NOT ON THIS MAC NOW/);
  l.change((m) => delete m.listing);
  // Ours is gone, and another one has its name.
  l.change((m) => m.volumes.forEach((v) => (v.uuid = 'F'.repeat(36))));
  asks(l, /THE KEY OF A VOLUME THAT IS NOT ON THIS MAC NOW/);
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
  l.change((m) => (m.open = open));
  // Below the home folder and the two places, and right at one of them, over the volume.
  for (const [place, why] of [
    [l.at(HOME, 'share'), /Something else is open inside .*Users\/xinubot\./],
    [l.at(PLACE, 'image'), /Something else is open inside .*\/data\./],
    [l.at(MAC, 'image'), /Something else is open inside .*\/mac\./],
    [l.at(PLACE), /Something else is open at .*\/data\./],
    [l.at(MAC), /Something else is open at .*\/mac\./],
  ] as const) {
    l.change((m) => (m.also = [place]));
    stops(l, ['--remove'], why);
    assert.equal(l.steps(), '', 'a password was asked for');
  }
  l.change((m) => delete m.also);
  assert.equal(l.run(['--remove'], YES).status, 0);
});

test('home-setup: it begins only where it can end well', mac, (t) => {
  const foreign = { uuid: 'A'.repeat(36), name: 'XinuBot-xinubot', key: '', locked: false, options: [] };
  const cases: [Partial<FakeMac>, RegExp][] = [
    [{ fileVault: false }, /FileVault is off/],
    [{ freeGb: 139 }, /Only 139 GB .* and 140 are needed: 40 for .* and 100 that stay for the other work/],
    [{ users: { xinubot: USER } }, /a user xinubot that this script did not make/],
    [{ volumes: [foreign] }, /this script did not make it/],
    [{ ssh: 'all' }, /Every user of this Mac may sign in by SSH/],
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
  writeFileSync(l.at('scripts/verify-release.sh'), `#!/bin/bash\necho no release\nexit 1\n`);
  stops(l, [l.image], /The app of this image cannot be installed now\. This is why: no release/);
  writeFileSync(l.at('scripts/verify-release.sh'), good);
  chmodSync(l.at('Library/Application Support'), 0o775);
  stops(l, [], /Others than root may change/);
  chmodSync(l.at('Library/Application Support'), 0o755);
  writeFileSync(l.at('refused'), '');
  stops(l, [], /did not take the password of admin/);
});

test(
  'home-setup: before the app it stops where the account could read others or sign in by SSH',
  mac,
  (t) => {
    const l = homeLab(t);
    // Closed to every user by its mode, and the account can enter it all the same.
    mkdirSync(l.at('Users/other'), { mode: 0o700 });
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
    // It takes the words, looks at the image, and finds that there is nothing in it.
    else stops(l, [l.image], /cannot be installed now\. This is why: .*the image does not open/);
  },
);

test('home-setup: whatever is in the way is told at once, before the first password', mac, (t) => {
  const l = homeLab(t, { fileVault: false, freeGb: 100, ssh: 'all', me: { admin: true, token: false } });
  mkdirSync(l.at('Users/other one'));
  mkdirSync(l.at(HOME));
  mkdirSync(l.at(TCC, '..'), { recursive: true });
  writeFileSync(l.at(TCC), 'x', { mode: 0 });
  execFileSync('/bin/chmod', ['+a', 'everyone allow add_file', l.at('Library/LaunchDaemons')]);
  const before = all(l);
  const r = l.run([l.at('none.dmg')]);
  assert.equal(r.status, 1);
  const reasons = [
    /FileVault is off/,
    /admin cannot unlock this disk after a restart/,
    /Terminal may not see the whole disk yet/,
    /no such image/,
    /Others than root may change .*LaunchDaemons/,
    /Only 100 GB .*Make room for 40 GB more/,
    /may sign in by SSH/,
    /left from an earlier user/,
    /Every user of this Mac may enter these home folders/,
  ];
  const told = r.text.split('\n').filter((x) => /^ {2}\d+\. /.test(x));
  assert.equal(told.length, reasons.length, r.text);
  for (const [n, why] of reasons.entries()) assert.match(told[n] ?? '', why);
  assert.deepEqual([l.steps(), all(l)], ['', before], 'root was asked, or something was changed');
  // On a line of its own, with what it does to others and the way back.
  assert.match(r.text, /^ +sudo chmod o-x \S*Users\/other\\ one$/m);
  assert.match(r.text, /A service with an account of its own.* The way back is the same line with o\+x$/m);
  execFileSync('/bin/chmod', ['-N', l.at('Library/LaunchDaemons')]);

  stops(homeLab(t, { me: { admin: false, token: true } }), [], /admin is no administrator/);
});

test(
  'home-setup: it says which passwords come, and asks for the right to unlock the disk itself',
  mac,
  (t) => {
    const l = homeLab(t, { wrongPassword: true });
    const told = (text: string) => [...text.matchAll(/^ {2}\d+\. (.*)$/gm)].map((m) => m[1] ?? '');
    const words = [/^your own password, the one of admin/, /^a NEW password.*opens the whole disk/];
    const first = l.run([l.image]);
    const wants = [...words, /^your own once more/, /^the new one of Xinu Bot once more/];
    assert.equal(told(first.text).length, wants.length, first.text);
    for (const [n, what] of wants.entries()) assert.match(told(first.text)[n] ?? '', what);
    assert.match(first.text, /You will be asked for 4 passwords, in this order/);
    // The user is made without a word of the administrator's, so the only question there is the one for the new password.
    const steps = l.steps().split('\n');
    const userAt = steps.findIndex((x) => x.includes('-addUser'));
    assert.match(steps[userAt] ?? '', / -GID 12 -password - *$/);
    assert.match(first.text, /Make the standard user [^]*Let Xinu Bot unlock this disk/);
    // A wrong password there: nothing goes on without that right, and the next run asks for those two again.
    assert.deepEqual([first.status, l.mac.volumes, l.mac.users['xinubot']?.token], [1, [], false]);
    assert.match(first.text, /one of the two passwords was not the right one/);
    // Any other refusal is not blamed on what somebody typed, and what macOS said is there to read.
    l.change((m) => (m.refusal = 'No existing SEP credential'));
    const refused = l.run([l.image]);
    assert.equal(refused.status, 1);
    assert.match(refused.text, /No existing SEP credential[^]*it was not a password/);
    assert.doesNotMatch(refused.text, /not the right one/);
    l.change((m) => delete m.refusal);
    l.change((m) => delete m.wrongPassword);
    const second = l.run([l.image]);
    assert.equal(second.status, 0, second.text);
    assert.match(second.text, /You will be asked for 3 passwords, in this order/);
    assert.equal(l.mac.users['xinubot']?.token, true);
    // All is done, and only the administrator is asked.
    const third = l.run([l.image]);
    assert.match(third.text, /You will be asked for 1 password\. /);
    assert.doesNotMatch(l.steps(), /sysadminctl/);
  },
);

test('home-setup: the first question comes also right after sudo asked for something else', mac, (t) => {
  const l = homeLab(t);
  const question = 'Your own password, the one of admin: (typed)';
  // The line that closes the home folders was typed a moment ago, in the same window.
  writeFileSync(l.at('known'), '');
  const r = l.run([l.image]);
  assert.equal(r.status, 0, r.text);
  assert.match(r.text, /You will be asked for 4 passwords/);
  assert.doesNotMatch(r.text, /Terminated/);
  assert.equal(r.text.split(question).length, 2, r.text);
  assert.ok(r.text.indexOf(question) < r.text.indexOf('Make the standard user'));

  // Administrators of this Mac need no password: that question is not announced, and the others are.
  const free = homeLab(t);
  writeFileSync(free.at('no-password'), '');
  const first = free.run([free.image]);
  assert.equal(first.status, 0, first.text);
  assert.match(
    first.text,
    /asked for 3 passwords, in this order.*\n {2}1\. a NEW password.*\n {2}2\. your own password, the one of admin.*\n {2}3\. the new one/,
  );
  assert.ok(!first.text.includes(question));
  assert.match(free.run([free.image]).text, /You will be asked for no password$/m);
});

test('home-setup: what a stop of --remove leaves behind knows no password', mac, (t) => {
  const l = made(homeLab(t));
  l.change((m) => (m.signedIn = 'hidden'));
  stops(l, ['--remove'], /Xinu Bot is signed in/);
  assert.equal(l.steps().trimEnd().split('\n').at(-1)?.trim(), '-k', 'macOS still knows the password');
  assert.equal(existsSync(l.at('known')), false);
});

test('home-setup: what the installer started does not keep the next run out', mac, (t) => {
  const l = homeLab(t);
  writeFileSync(l.at('lingers'), '');
  const started = () => readFileSync(l.at('lingers'), 'utf8').trim().split('\n');
  try {
    made(l);
    assert.equal(started().length, 2);
    made(l);
  } finally {
    spawnSync('kill', started());
  }
});

test('home-setup: a home folder behind a link is judged by itself, and not by the link', mac, (t) => {
  const l = homeLab(t);
  mkdirSync(l.at('elsewhere'), { mode: 0o755 });
  symlinkSync(l.at('elsewhere'), l.at('Users/moved'));
  stops(l, [], /sudo chmod o-x \S*Users\/moved$/m);
  // The line that it says closes it.
  execFileSync('/bin/chmod', ['o-x', l.at('Users/moved')]);
  assert.doesNotMatch(l.run().text, /chmod o-x/);
});

test('home-setup: what only the installer would find out later is told at once as well', mac, (t) => {
  const l = homeLab(t);
  const tools = l.at('Library/PrivilegedHelperTools');
  mkdirSync(tools);
  chmodSync(tools, 0o775);
  const job = { ProgramArguments: ['x', '--app', l.at('Applications/Xinu Host.app')] };
  writeFileSync(l.at('Library/LaunchDaemons/org.example.place.501.plist'), JSON.stringify(job));
  const before = all(l);
  const r = l.run([l.image]);
  assert.match(r.text, /Looking at the image[^]*Others than root may change \S*PrivilegedHelperTools/);
  assert.match(r.text, /belongs to the account with the number 501 already.*install-mac\.sh --remove 501/);
  assert.deepEqual([r.status, l.steps(), all(l)], [1, '', before]);
  // Without an image neither is in the way.
  assert.equal(l.run().status, 0);
});

test('home-setup: without an image it says what to do next, and nothing about an app', mac, (t) => {
  const r = homeLab(t).run();
  assert.equal(r.status, 0, r.text);
  assert.match(r.text, /The app is still missing\. Run the same command again/);
  assert.doesNotMatch(r.text, /open Xinu Host/);
});

test('home-setup: --remove leaves a session of the account alone', mac, (t) => {
  const l = made(homeLab(t));
  l.change((m) => (m.signedIn = 'seen'));
  stops(l, ['--remove'], /Xinu Bot is signed in\. Choose Xinu Bot at the lock screen/);
  assert.equal(l.steps(), '', 'a password was asked for');
  l.change((m) => (m.signedIn = 'hidden'));
  stops(l, ['--remove'], /Xinu Bot is signed in/);
  // No answer is no "no".
  l.change((m) => (m.signedIn = 'unknown'));
  stops(l, ['--remove'], /launchd does not say whether a session of xinubot is there/);
  // launchd says 125 with and without a session, and the loginwindow says which it is.
  l.change((m) => (m.signedIn = 'seen by root'));
  stops(l, ['--remove'], /Xinu Bot is signed in/);
  l.change((m) => (m.signedIn = 'ran before'));
  mkdirSync(l.at(TCC, '..'), { recursive: true });
  writeFileSync(l.at(TCC), 'x', { mode: 0 });
  stops(l, ['--remove'], /Terminal may not see the whole disk yet/);
  assert.equal(l.steps(), '', 'a password was asked for');
  rmSync(l.at(TCC, '..'), { recursive: true });
  assert.equal(l.run(['--remove'], YES).status, 0);
});

test('home-setup: a folder that cannot be read is not taken for an empty one', mac, (t) => {
  const l = made(homeLab(t));
  const beside = l.at(HOME, 'Library/Application Support/XinuBot');
  mkdirSync(beside, { recursive: true });
  writeFileSync(join(beside, 'xinu.db'), 'x');
  chmodSync(beside, 0);
  const before = l.mac;
  for (const [args, why] of [
    [['--remove'], /root could not look at .*XinuBot/],
    [[], /it is not known whether .*XinuBot holds data/],
  ] as const) {
    const r = l.run([...args], YES);
    assert.deepEqual([r.status, why.test(r.text)], [1, true], r.text);
    assert.deepEqual(l.mac, before);
  }
  chmodSync(beside, 0o700);
});

test(
  'home-setup: --remove goes on without a volume that is gone, and leaves another one of its name',
  mac,
  (t) => {
    const l = made(homeLab(t));
    l.shut();
    const other = { uuid: 'F'.repeat(36), name: 'XinuBot-xinubot', key: 'k', locked: true, options: [] };
    l.change((m) => Object.assign(m, { volumes: [other], open: {} }));
    asks(l, /THE KEY OF A VOLUME .*\n.*the key of another volume that is not on this Mac now/);
    const r = l.run(['--remove'], YES);
    assert.equal(r.status, 0, r.text);
    assert.deepEqual([l.mac.volumes, l.mac.users, l.mac.jobs], [[other], {}, []]);
    assert.deepEqual(files(l.at('Library')), EMPTY);
  },
);

test('home-setup: no timetable and no mail waits for the next account of that name', mac, (t) => {
  const l = made(homeLab(t));
  const uid = String(l.mac.users['xinubot']?.uid);
  const theirs = ['at/tabs/other', 'mail/other'];
  for (const f of [...theirs, 'at/tabs/xinubot', 'mail/xinubot']) writeFileSync(l.at('var', f), 'x');
  // It says what stays, and shows no sign of a file name that could wipe a line of the question.
  mkdirSync(l.at('Library/Application Support/Xinu Bot/models'), { recursive: true });
  writeFileSync(l.at(HOME, 'a\u001B[2Kb'), 'x');
  asks(l, /In it: a\?\[2Kb/);
  asks(l, /what macOS keeps for xinubot outside of its home folder: temporary files, timetables and mail/);
  const r = l.run(['--remove'], YES);
  assert.equal(r.status, 0, r.text);
  for (const f of theirs) assert.ok(existsSync(l.at('var', f)), f);
  assert.deepEqual([readdirSync(l.at('var/at/tabs')), readdirSync(l.at('var/mail'))], [['other'], ['other']]);
  assert.match(r.text, /What stays is the reader, .*Xinu\\ Bot\/models/);
  // What macOS keeps for the account outside of its home folder goes by the number on the list, after the account.
  const steps = l.steps().split('\n');
  const gone = steps.findIndex((x) => x.includes('-deleteUser'));
  const temporary = steps.findIndex((x) => x.includes('/bin/rm -rfx'));
  assert.ok(gone > 0 && temporary > gone, l.steps());
  assert.match(steps[temporary] ?? '', new RegExp(`-user "\\$2".* ${uid} *$`));
});

test('home-setup: it stops where Time Machine would still copy, and in a second window', mac, async (t) => {
  const l = homeLab(t, { copies: true });
  assert.match(l.run().text, /Time Machine would still copy the key or the volume/);
  l.change((m) => delete m.copies);
  const window = spawn('/bin/bash', [
    '-c',
    'exec 8<"$0"; /usr/bin/lockf -s -t 0 8 && echo held; read -r _',
    l.at('Library'),
  ]);
  try {
    await once(window.stdout, 'data');
    stops(l, [], /this runs already, in another window/);
  } finally {
    window.stdin.end();
    await once(window, 'exit');
  }
  made(l);
});

test('home-setup: an empty new password gets no right to unlock the disk', mac, (t) => {
  const l = homeLab(t, { emptyPassword: true });
  const r = l.run([l.image]);
  assert.equal(r.status, 1);
  assert.match(r.text, /password of Xinu Bot is empty.*sudo passwd xinubot/);
  assert.deepEqual([l.mac.users['xinubot']?.token, l.mac.volumes], [false, []]);
  l.change((m) => delete m.emptyPassword);
  made(l);
});
