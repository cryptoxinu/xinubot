import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { test } from 'node:test';
import { type FakeMac, homeLab } from './home-lab.ts';

const mac = { skip: process.platform !== 'darwin' && 'needs macOS' };
const files = (folder: string): string[] =>
  readdirSync(folder, { recursive: true, encoding: 'utf8' }).toSorted();
const MADE = 'Library/Application Support/XinuHome/xinubot';
const PLACE = 'Users/xinubot/Library/Application Support/XinuBot';
const LABEL = 'local.xinubot.open-volume.xinubot';
const USER = { uid: 777, token: true };
const EMPTY = ['Application Support', 'LaunchDaemons'];

test('home-setup: --dry-run shows the steps and changes nothing', mac, (t) => {
  const l = homeLab(t);
  const all = () => [l.mac, files(l.at('Library')), files(l.at('Users')), files(l.at('Applications'))];
  const before = all();
  const r = l.run(['--dry-run', l.image]);
  assert.equal(r.status, 0, r.text);
  const steps = ['-addUser', 'openssl', 'addVolume', LABEL, 'install-mac.sh', 'Nothing was changed'];
  for (const step of steps) assert.ok(r.text.includes(step), `${step} in ${r.text}`);
  assert.deepEqual(all(), before);
  assert.equal(l.steps(), '', 'root was asked for something');
});

test('home-setup: an account, a locked volume, the app, and a second run changes nothing', mac, (t) => {
  const l = homeLab(t);
  const r = l.run([l.image]);
  assert.equal(r.status, 0, r.text);
  const made = l.mac;
  assert.deepEqual(made.users, { xinubot: USER });
  const [volume, ...more] = made.volumes;
  assert.ok(volume !== undefined && more.length === 0);
  const options = ['-stdinpassphrase', '-reserve', '20g', '-quota', '70g', '-nomount'];
  assert.deepEqual(volume.options, options);
  assert.deepEqual(made.open, { [l.at(PLACE)]: volume.uuid });
  // A link in a folder of the bot leads root nowhere, and nothing on the volume can become root.
  assert.equal(made.mountedWith, 'nobrowse,nosuid,nodev,nofollow');
  assert.deepEqual(made.jobs, [LABEL]);
  assert.equal(readFileSync(l.at('install.log'), 'utf8'), `--account xinubot ${l.image}\n`);

  // The key lies in one file that only root can read. No other file, no word and no argument has it.
  assert.equal(statSync(l.at(MADE, 'volume.key')).mode & 0o777, 0o400);
  assert.match(volume.key, /^[0-9a-f]{64}$/);
  assert.equal(readFileSync(l.at(MADE, 'volume.key'), 'utf8'), volume.key);
  const others = ['open-volume', 'installed.txt'].map((f) => readFileSync(l.at(MADE, f), 'utf8'));
  assert.ok(![r.text, l.steps(), ...others].join('\n').includes(volume.key));

  const again = l.run([l.image]);
  assert.equal(again.status, 0, again.text);
  assert.deepEqual(l.mac, made);

  // The next start of the Mac: launchd runs the program, and the volume is open again.
  l.restart();
  assert.equal(l.run().status, 0);
  assert.deepEqual(l.mac, made);
});

test('home-setup: wherever it is cut off, the next run goes on', mac, (t) => {
  const l = homeLab(t);
  // Every run gets a little further than the one before.
  const untilDone = (args: string[], answer = '') => {
    for (let cut = 1; ; cut++) {
      const r = l.run(args, { cut, answer });
      if (r.signal === null) return { cuts: cut - 1, ...r };
    }
  };
  const made = untilDone([l.image]);
  assert.equal(made.status, 0, made.text);
  assert.ok(made.cuts > 10, String(made.cuts));
  const now = l.mac;
  assert.equal(now.volumes.length, 1);
  assert.equal(readFileSync(l.at(MADE, 'volume.key'), 'utf8'), now.volumes[0]?.key);
  assert.deepEqual([now.users, now.jobs], [{ xinubot: USER }, [LABEL]]);
  assert.deepEqual(Object.keys(now.open), [l.at(PLACE)]);

  const gone = untilDone(['--remove'], 'xinubot\n');
  // Cut off after the list was gone, there is nothing left to do.
  assert.ok(gone.status === 0 || gone.text.includes('nothing of Xinu Bot was set up'), gone.text);
  assert.ok(gone.cuts > 5, String(gone.cuts));
  assert.deepEqual([l.mac.volumes, l.mac.users, l.mac.jobs, l.mac.open], [[], {}, [], {}]);
  assert.equal(existsSync(l.at(MADE)), false);
});

test('home-setup: --remove takes away what is on the list and nothing else', mac, (t) => {
  const other = { uuid: '1', name: 'Other', key: 'k', locked: false, options: [] };
  const l = homeLab(t, { jobs: ['org.example.other'], volumes: [other] });
  assert.match(l.run(['--remove']).text, /nothing of Xinu Bot was set up/);
  writeFileSync(l.at('Library/LaunchDaemons/org.example.other.plist'), 'x');
  assert.equal(l.run([l.image]).status, 0);
  const before = l.mac;

  const dry = l.run(['--remove', '--dry-run']);
  assert.equal(dry.status, 0, dry.text);
  assert.ok(dry.text.includes('deleteVolume') && dry.text.includes('-deleteUser'), dry.text);
  assert.deepEqual([l.mac, l.steps()], [before, '']);

  // Any answer but the name keeps the data, and what it takes to read it.
  for (const answer of ['', '\n', 'yes\n']) {
    const r = l.run(['--remove'], { answer });
    assert.equal(r.status, 0, r.text);
    assert.match(r.text, /The volume stays, with its key/);
    assert.equal(l.mac.volumes.length, 2);
    assert.ok(existsSync(l.at(MADE, 'volume.key')) && 'xinubot' in l.mac.users);
  }
  // It can come back from there.
  assert.equal(l.run([l.image]).status, 0);
  assert.deepEqual(l.mac.open, before.open);

  const r = l.run(['--remove'], { answer: 'xinubot\n' });
  assert.equal(r.status, 0, r.text);
  assert.deepEqual([l.mac.volumes, l.mac.users, l.mac.jobs], [[other], {}, ['org.example.other']]);
  const left = [...EMPTY, 'LaunchDaemons/org.example.other.plist'];
  assert.deepEqual(files(l.at('Library')), left);
  assert.deepEqual([files(l.at('Applications')), files(l.at('Users'))], [[], []]);
});

test('home-setup: a volume with another name is still ours, and its key does not go without it', mac, (t) => {
  const l = homeLab(t);
  assert.equal(l.run().status, 0);
  l.change((m) => m.volumes.forEach((v) => (v.name = 'My bot')));
  assert.equal(l.run().status, 0);
  assert.equal(l.mac.volumes.length, 1);
  assert.match(l.run(['--remove']).text, /The volume stays, with its key/);
  assert.ok(existsSync(l.at(MADE, 'volume.key')));
  assert.equal(l.run(['--remove'], { answer: 'xinubot\n' }).status, 0);
  assert.deepEqual([l.mac.volumes, existsSync(l.at(MADE))], [[], false]);
});

test('home-setup: an account and an app that were there before stay', mac, (t) => {
  const l = homeLab(t, { users: { xinubot: USER } });
  mkdirSync(l.at('Users/xinubot'));
  mkdirSync(l.at('Applications/Xinu Host.app'));
  assert.equal(l.run([l.image]).status, 0);
  const r = l.run(['--remove'], { answer: 'xinubot\n' });
  assert.equal(r.status, 0, r.text);
  assert.deepEqual([l.mac.users, l.mac.volumes], [{ xinubot: USER }, []]);
  assert.ok(existsSync(l.at('Applications/Xinu Host.app')));
  assert.deepEqual(files(l.at('Library')), EMPTY);
  assert.equal(existsSync(l.at(PLACE)), false);
});

test('home-setup: it begins only where it can end well', mac, (t) => {
  const foreign = { uuid: 'A'.repeat(36), name: 'XinuBot-xinubot', key: '', locked: false, options: [] };
  const cases: [Partial<FakeMac>, RegExp][] = [
    [{ fileVault: false }, /FileVault is off/],
    [{ freeGb: 119 }, /only 119 GB/],
    [{ users: { xinubot: { ...USER, admin: true } } }, /is an administrator/],
    [{ users: { xinubot: USER }, signedIn: true }, /is signed in/],
    [{ users: { xinubot: { ...USER, uid: 88 } } }, /an account of macOS/],
    [{ volumes: [foreign] }, /this script did not make it/],
  ];
  for (const [state, why] of cases) {
    const l = homeLab(t, state);
    const before = l.mac;
    const r = l.run();
    assert.equal(r.status, 1, String(why));
    assert.match(r.text, why);
    assert.deepEqual([l.mac, files(l.at('Library'))], [before, EMPTY], String(why));
  }
  const l = homeLab(t);
  const wrong = [
    ...[['--account', '-x'], ['--account', 'A b'], ['--account'], ['--other']],
    ...[
      ['a', 'b', 'c'],
      ['--remove', 'x'],
    ],
  ];
  for (const args of wrong) assert.equal(l.run(args).status, 1, args.join(' '));
  assert.match(l.run([l.at('none.dmg')]).text, /no such image/);
  writeFileSync(l.at('refused'), '');
  assert.match(l.run().text, /not an administrator/);
  assert.deepEqual(files(l.at('Library')), EMPTY);
});

test('home-setup: data in the way, a link, a wrong key and a lost key stop it', mac, (t) => {
  const full = homeLab(t, { users: { xinubot: USER } });
  mkdirSync(full.at(PLACE), { recursive: true });
  writeFileSync(full.at(PLACE, 'xinu.db'), 'x');
  assert.match(full.run().text, /holds data already/);
  assert.deepEqual([full.mac.volumes, readdirSync(full.at(PLACE))], [[], ['xinu.db']]);

  const linked = homeLab(t, { users: { xinubot: USER } });
  mkdirSync(linked.at('Users/xinubot/Library/Application Support'), { recursive: true });
  symlinkSync(linked.at('Applications'), linked.at(PLACE));
  assert.match(linked.run().text, /is a link/);
  assert.deepEqual(linked.mac.volumes, []);

  // The bot moved a folder away while the volume was open, and put a link in its place.
  const moved = homeLab(t);
  assert.equal(moved.run().status, 0);
  renameSync(moved.at('Users/xinubot/Library'), moved.at('Users/xinubot/old'));
  symlinkSync(moved.at('Applications'), moved.at('Users/xinubot/Library'));
  for (const args of [[], ['--remove']]) {
    assert.match(moved.run(args, { answer: 'xinubot\n' }).text, /is a link/);
    assert.ok(!/chown|chmod|\/rm|unmount/.test(moved.steps()), moved.steps());
  }

  // This is found out now, and not after the next restart.
  const wrong = homeLab(t, { badKey: true });
  const r = wrong.run();
  assert.equal(r.status, 1, r.text);
  assert.match(r.text, /could not be opened/);

  const lost = homeLab(t);
  assert.equal(lost.run().status, 0);
  lost.restart();
  rmSync(lost.at(MADE, 'volume.key'));
  assert.match(lost.run().text, /the key of the volume .* is gone/);
  assert.equal(lost.mac.volumes.length, 1);
});
