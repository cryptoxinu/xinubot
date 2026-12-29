import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { ROOT } from '../../src/lib.ts';
import { scratchDir } from '../helpers.ts';

/** What the stand-ins for the Mac's own tools remember. */
export interface FakeMac {
  users: Record<string, { uid: number; guid: string; admin?: boolean; token: boolean }>;
  volumes: { uuid: string; name: string; key: string; locked: boolean; options: string[] }[];
  /** Where a volume is open: the place, and its identity. */
  open: Record<string, string>;
  /** Places where something else is open besides. */
  also?: string[];
  /** Jobs that launchd knows. */
  jobs: string[];
  excluded: string[];
  /** Folders that are offered on the network, each with the identity of its group, and those groups. */
  shares: Record<string, { path: string; group: string }>;
  groups: Record<string, string>;
  freeGb: number;
  fileVault: boolean;
  /** Whoever runs the script. */
  me: { admin: boolean; token: boolean };
  /** The account of the bot. `hidden`: only root learns it, from launchd. `unknown`: launchd does not say, not even to root. */
  signedIn: false | 'seen' | 'hidden' | 'unknown' | 'ran before' | 'seen by root';
  /** One of the two passwords for the right to unlock the disk is a wrong one. */
  wrongPassword?: boolean;
  /** macOS refuses that right for another reason, in these words. */
  refusal?: string;
  /** Somebody only pressed Return when the new password was asked for. */
  emptyPassword?: boolean;
  /** Time Machine does not keep what it is told to leave out. */
  copies?: boolean;
  /** Numbers of users for whom something runs. */
  running: number[];
  /** `all`: Remote Login is on for every user. `some`: a group says who may. */
  ssh: 'off' | 'all' | 'some' | 'some and the bot';
  /** The Mac takes another key than it was given. */
  badKey?: boolean;
  /** What `diskutil apfs list` answers instead of the truth. */
  listing?: string;
  mountedWith?: string;
  /** The program of the job does not get this volume open. */
  stuck?: string;
}
export const OURS = '11111111-2222-3333-4444-555555555555';

/** One program for all of them. The first word says which one it is. */
const TOOLS = `
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { basename } from 'node:path';
const [name, file, users, ...a] = process.argv.slice(2);
const mac = JSON.parse(readFileSync(file, 'utf8'));
const end = (code, text = '') => { for (let b = Buffer.from(text); b.length > 0; ) b = b.subarray(writeSync(1, b)); process.exit(code); };
const keep = () => writeFileSync(file, JSON.stringify(mac));
const save = () => { keep(); end(0); };
const of = (id) => mac.volumes.find((v) => v.uuid === id);
const user = mac.users[(a[2] ?? '').replace('/Users/', '')];
if (name === 'chown') end(0);
if (name === 'id') {
  if (a[1] === undefined) end(0, { '-un': 'admin', '-u': '501', '-Gn': 'staff' + (mac.me.admin ? ' admin' : '') }[a[0]]);
  end(0, mac.users[a[1]].admin ? 'staff admin' : 'everyone');
}
if (name === 'sharing') {
  delete mac.shares[a[1]];
  save();
}
if (name === 'dscl') {
  if (a[1] === '-authonly') end(mac.emptyPassword && a[3] === '' ? 0 : 1);
  if (a[2] === '/SharePoints') end(0, Object.keys(mac.shares).map((s) => s + '\\n').join(''));
  if (a[2].startsWith('/SharePoints/')) {
    const { path, group } = mac.shares[a[2].slice(13)];
    end(0, 'dsAttrTypeNative:' + a[3] + ': ' + (a[3] === 'directory_path' ? path : group));
  }
  if (a[1] === '-search' && a[2] === '/Groups') {
    const found = Object.keys(mac.groups).find((g) => mac.groups[g] === a[4]);
    end(0, found ? found + '\\t\\tGeneratedUID = (\\n    "' + a[4] + '"\\n)' : '');
  }
  if (a[1] === '-delete') {
    delete mac.groups[a[2].replace('/Groups/', '')];
    save();
  }
  if (a[1] === '-list')
    end(0, ['root 0', ...Object.entries(mac.users).map(([n, u]) => n + '     ' + u.uid)].join('\\n') + '\\n');
  if (a[1] === '-search') {
    const found = Object.entries(mac.users).find(([, u]) => u.guid === a[4]);
    end(0, found ? found[0] + '  GeneratedUID = ( "' + a[4] + '" )' : '');
  }
  if (a[2].startsWith('/Groups/')) end(mac.ssh.startsWith('some') ? 0 : 56);
  if (user === undefined) end(56);
  end(0, a[3] === 'GeneratedUID' ? 'GeneratedUID: ' + user.guid : 'NFSHomeDirectory: ' + users + '/' + a[2].slice(7));
}
if (name === 'dsmemberutil') end(0, 'user is ' + (mac.ssh === 'some and the bot' ? '' : 'not ') + 'a member of the group');
if (name === 'tmutil') {
  if (a[0] === 'isexcluded')
    end(0, a.slice(1).map((p) => (mac.excluded.includes(p) ? '[Excluded]  ' : '[Included]  ') + p).join('\\n'));
  const adds = a[0] === 'addexclusion' && !mac.copies;
  mac.excluded = mac.excluded.filter((p) => p !== a.at(-1)).concat(adds ? [a.at(-1)] : []);
  save();
}
if (name === 'pgrep') {
  if (a.at(-1) === 'loginwindow') {
    const seen = mac.signedIn === 'seen' || (mac.signedIn === 'seen by root' && process.env.AS_ROOT);
    end(seen && a[1] === '-u' && Number(a[2]) > 20000 ? 0 : 1);
  }
  const known = a.includes('-x') ? [] : mac.running.filter((n) => String(n) === a.at(-1));
  end(known.length > 0 ? 0 : 1, a[0] === '-q' ? '' : '99 something');
}
if (name === 'pkill') {
  mac.running = mac.running.filter((n) => String(n) !== a.at(-1));
  save();
}
if (name === 'fdesetup') end(mac.fileVault ? 0 : 1, String(mac.fileVault));
if (name === 'sysadminctl') {
  const who = a[1];
  if (a[0] === '-secureTokenStatus') {
    process.stderr.write('Secure token is ' + ((who === 'admin' ? mac.me : mac.users[who]).token ? 'ENABLED' : 'DISABLED'));
    end(0);
  }
  // Only this gives the right, and only to one who is there. A wrong password shows in what it says and not in its answer.
  if (a[0] === '-secureTokenOn') {
    if (mac.refusal) process.stderr.write(mac.refusal);
    else if (mac.wrongPassword) process.stderr.write('Operation is not permitted without secure token unlock.');
    else mac.users[who].token = mac.me.token && a.join(' ').endsWith('-password - -adminUser admin -adminPassword -');
    save();
  }
  if (a[0] === '-addUser') {
    const uid = Number(a[a.indexOf('-UID') + 1]);
    mac.users[who] = { uid, guid: '${OURS}', token: false };
    mkdirSync(users + '/' + who);
    const group = String(Object.keys(mac.groups).length).padStart(36, 'B');
    mac.shares[a[3] + "'s Public Folder"] = { path: users + '/' + who + '/Public', group };
    mac.groups['com.apple.sharepoint.group.' + (Object.keys(mac.groups).length + 1)] = group;
  }
  if (a[0] === '-deleteUser') {
    delete mac.users[who];
    // The group stays, as it does on a real Mac.
    for (const s of Object.keys(mac.shares))
      if (mac.shares[s].path === users + '/' + who + '/Public') delete mac.shares[s];
    rmSync(users + '/' + who, { recursive: true, force: true });
  }
  save();
}
if (name === 'launchctl') {
  const target = a.at(-1);
  const label = basename(target, '.plist');
  const known = mac.jobs.includes(label);
  if (a[0] === 'print') {
    if (target === 'system/com.openssh.sshd') end(mac.ssh === 'off' ? 113 : 0);
    // Nobody but root learns this about another user.
    if (target.startsWith('gui/')) {
      if (!process.env.AS_ROOT || ['ran before', 'seen by root'].includes(mac.signedIn)) end(125);
      end(mac.signedIn === 'unknown' ? 5 : mac.signedIn ? 0 : 112);
    }
    end(known ? 0 : 113);
  }
  // What came from elsewhere than launchd runs on.
  if (a[0] === 'bootout' && target.startsWith('user/')) end(0);
  if (a[0] === 'bootout' && !known) end(3);
  if (a[0] === 'bootstrap' && known) end(5);
  if (a[0] === 'kickstart' && !known) end(113);
  mac.jobs = mac.jobs.filter((j) => j !== label).concat(a[0] === 'bootout' ? [] : [label]);
  keep();
  // It runs what stands in the file of the job, as the real one does.
  if (a[0] !== 'bootout') {
    const plist = readFileSync(file.replace('mac.json', 'Library/LaunchDaemons/' + label + '.plist'), 'utf8');
    spawnSync(/<array><string>(.*?)<\\/string>/.exec(plist)[1], { stdio: 'ignore' });
  }
  end(0);
}
if (name === 'mount') {
  const others = (mac.also ?? []).map((p) => [p, 'image']);
  if (a.length === 0)
    end(0, [...Object.entries(mac.open), ...others].map(([p, id]) => '/dev/' + id + ' on ' + p + ' (apfs, local)\\n').join(''));
  const [device, place] = a.slice(-2);
  const v = of(device.replace('/dev/', ''));
  if (v === undefined || v.locked || v.name === mac.stuck || !existsSync(place) || lstatSync(place).isSymbolicLink()) end(1);
  if (mac.open[place] !== undefined) end(1);
  mac.open[place] = v.uuid;
  // The folder that only root can write is covered by the volume.
  chmodSync(place, 0o755);
  mac.mountedWith = a[3];
  save();
}
if (name === 'diskutil') {
  // What is kept free for a volume counts as used, as on a real Mac.
  const kept = (v) => Number.parseInt(v.options[v.options.indexOf('-reserve') + 1], 10) * 1e9 || 0;
  const free = mac.freeGb * 1e9 - mac.volumes.reduce((n, v) => n + kept(v), 0);
  if (a[0] === 'info' && a[2] === '/System/Volumes/Data')
    end(0, JSON.stringify({ APFSContainerReference: 'disk9', APFSContainerFree: free }));
  if (a[0] === 'info') end(of(a[2]) ? 0 : 1, JSON.stringify({ DeviceNode: '/dev/' + a[2], Locked: of(a[2])?.locked }));
  if (a[0] === 'unmount') {
    const place = Object.keys(mac.open).find((p) => mac.open[p] === a[1]);
    if (place === undefined) end(1);
    delete mac.open[place];
    // macOS locks a volume when it closes it.
    of(a[1]).locked = true;
    rmSync(place + '/.metadata_never_index', { force: true });
    if (existsSync(place)) chmodSync(place, 0o555);
    save();
  }
  const system = { Name: 'Data', APFSVolumeUUID: '0'.repeat(36), CapacityInUse: 5 };
  const ours = mac.volumes.map((v) => ({ Name: v.name, APFSVolumeUUID: v.uuid, CapacityInUse: Math.max(kept(v), 7e6) }));
  const other = { ContainerReference: 'disk1', Volumes: [] };
  const all = { Containers: [other, { ContainerReference: 'disk9', Volumes: [system, ...ours] }] };
  if (a[1] === 'list') end(0, mac.listing ?? JSON.stringify(all));
  const v = of(a[2]);
  if (a[1] === 'addVolume')
    mac.volumes.push({
      uuid: '0A1B2C3D-0000-0000-0000-00000000000' + mac.volumes.length,
      name: a[4],
      key: readFileSync(0, 'utf8') + (mac.badKey ? 'x' : ''),
      locked: true,
      options: a.slice(5),
    });
  if (a[1] === 'lockVolume') {
    if (v.locked) end(1);
    v.locked = true;
  }
  if (a[1] === 'unlockVolume') {
    if (v.key !== readFileSync(0, 'utf8')) end(1);
    if (a.includes('-verify')) end(a[4] === v.uuid ? 0 : 1);
    if (!v.locked) end(1);
    v.locked = false;
  }
  if (a[1] === 'deleteVolume') mac.volumes = mac.volumes.filter((o) => o !== v);
  save();
}
end(9, 'no stand-in for ' + name);
`;

/** The real script in a folder of the test, on a Mac that is one file. */
export function homeLab(t: TestContext, o: Partial<FakeMac> = {}) {
  const root = scratchDir(t);
  const at = (...p: string[]) => join(root, ...p);
  const folders = [
    ...['scripts', 'bin', 'tmp', 'Applications', 'Users'],
    ...['var/at/tabs', 'var/at/jobs', 'var/mail', 'var/folders'],
    ...['Library/LaunchDaemons', 'Library/Application Support'],
  ];
  for (const d of folders) mkdirSync(at(d), { recursive: true });
  const state = at('mac.json');
  const read = () => JSON.parse(readFileSync(state, 'utf8')) as FakeMac;
  const write = (mac: FakeMac) => {
    writeFileSync(state, JSON.stringify(mac));
  };
  const empty: FakeMac = {
    ...{ users: {}, volumes: [], open: {}, jobs: [], excluded: [], running: [] },
    ...{ shares: {}, groups: {} },
    ...{ freeGb: 300, fileVault: true, signedIn: false, ssh: 'some', me: { admin: true, token: true } },
  };
  write({ ...empty, ...o });
  const program = (path: string, text: string) => {
    writeFileSync(path, `#!/bin/bash\n${text}\n`);
    chmodSync(path, 0o755);
    return path;
  };
  writeFileSync(at('bin/tools.mjs'), TOOLS);
  const variables: Record<string, string> = {
    // Nothing in a test belongs to root. The script can end right before one of its steps, without a word, or be refused it.
    SUDO: program(
      at('bin/sudo'),
      `[ ! -e '${at('refused')}' ] || exit 1
# Whether it would ask at all: not where administrators need no password.
if [ "$*" = '-k -n -v' ]; then [ -e '${at('no-password')}' ]; exit; fi
# What keeps the password known while the app comes runs beside the steps, and is none of them.
if [ "$1" = -n ]; then
  touch '${at('awake')}'
  exit 0
fi
tr '\\n' ' ' <<< "$*" >> '${at('sudo.log')}'
echo >> '${at('sudo.log')}'
nr=$(grep -c '' '${at('sudo.log')}')
[ "$(cat '${at('refuse')}')" != "$nr" ] || exit 1
if [ "$(cat '${at('cut')}')" = "$nr" ]; then
  kill -9 $PPID
  exit 1
fi
if [ "$1" = -u ]; then shift 2; else export AS_ROOT=1; fi
# It asks only when it has to, as the real one does: not for some minutes after the last time.
case "$1" in
  -k) rm -f '${at('known')}'; exit 0 ;;
  -p)
    [ -e '${at('known')}' ] || [ -e '${at('no-password')}' ] || echo "$2(typed)"
    touch '${at('known')}'
    exit 0
    ;;
esac
exec "$@"`,
    ),
    LIBRARY: at('Library'),
    APPLICATIONS: at('Applications'),
    USERS: at('Users'),
    VAR: at('var'),
  };
  const tools = {
    ...{ DISKUTIL: 'diskutil', SYSADMINCTL: 'sysadminctl', FDESETUP: 'fdesetup' },
    ...{ LAUNCHCTL: 'launchctl', MOUNT: 'mount', PGREP: 'pgrep', PKILL: 'pkill' },
    ...{
      SHARING: 'sharing',
      ID: 'id',
      DSCL: 'dscl',
      MEMBER: 'dsmemberutil',
      TMUTIL: 'tmutil',
      CHOWN: 'chown',
    },
  };
  for (const [variable, name] of Object.entries(tools))
    variables[variable] = program(
      at('bin', name),
      `exec '${process.execPath}' '${at('bin/tools.mjs')}' ${name} '${state}' '${at('Users')}' "$@"`,
    );
  // It also installs what puts later builds in place, and takes that away again. The number of the user is on the list.
  program(
    at('scripts/install-mac.sh'),
    `# --account <name>, --remove <account>
# A program that lives longer, as the one that opens an image does.
if [ -e '${at('lingers')}' ]; then sleep 60 </dev/null >/dev/null 2>&1 & echo $! >> '${at('lingers')}'; fi
if [ "$1" = --dry-run ]; then exec '${at('scripts/verify-release.sh')}' "$2"; fi
echo "$*" >> '${at('install.log')}'
if [ "$1" = --remove ]; then exec rm '${at('Library/LaunchDaemons')}/org.example.place.'"$2".plist; fi
mkdir -p '${at('Applications/Xinu Host.app/Contents')}'
echo '{"XinuPlaceId":"org.example.place"}' > '${at('Applications/Xinu Host.app/Contents/Info.plist')}'
touch '${at('Library/LaunchDaemons')}/org.example.place.'"$(sed -n 's/^uid.//p' '${at('Library/Application Support/XinuHome')}'/"$2"/installed.txt)".plist`,
  );
  program(at('scripts/verify-release.sh'), '');
  const script = readFileSync(join(ROOT, 'scripts/home-setup.sh'), 'utf8')
    // A path of the real Mac that no stand-in replaces ends the test before anything runs.
    .replace(/^([A-Z]+)=\/.*$/gm, (line, name: string) => {
      const mine = variables[name];
      if (mine === undefined) throw new Error(`the lab has nothing for ${line}`);
      return `${name}='${mine}'`;
    })
    .replace(/^ROOT=.*$/m, `ROOT=${String(process.getuid?.())}`)
    // Nothing here needs time.
    .replaceAll(/sleep [12]$/gm, 'true')
    .replace('sleep 50', 'sleep 1')
    .replace('[ "$n" -le 30 ]', '[ "$n" -le 2 ]')
    .replace('[ "$n" -le 40 ]', '[ "$n" -le 1 ]');
  writeFileSync(at('scripts/home-setup.sh'), script, { mode: 0o755 });
  writeFileSync(at('host.dmg'), '');
  writeFileSync(at('release.json'), '');
  const shut = () => {
    const mac = read();
    for (const place of Object.keys(mac.open)) {
      rmSync(join(place, '.metadata_never_index'), { force: true });
      chmodSync(place, 0o555);
    }
    write({ ...mac, open: {}, volumes: mac.volumes.map((v) => ({ ...v, locked: true })) });
  };
  return {
    at,
    image: at('host.dmg'),
    get mac() {
      return read();
    },
    change(fn: (mac: FakeMac) => void) {
      const mac = read();
      fn(mac);
      write(mac);
    },
    /** Nothing is open, and what was on a volume cannot be seen. */
    shut,
    /** The Mac was switched off and on: all is shut, and launchd runs the jobs. */
    restart(label: string) {
      shut();
      const plist = readFileSync(at('Library/LaunchDaemons', `${label}.plist`), 'utf8');
      return spawnSync(/<array><string>(.*?)<\/string>/.exec(plist)?.[1] ?? '').status;
    },
    /** What ran as root in the last run. */
    steps: () => (existsSync(at('sudo.log')) ? readFileSync(at('sudo.log'), 'utf8') : ''),
    /** `cut` ends the script right before that step as root, `refuse` refuses it, and `mask` is the umask of its account. */
    run(args: string[] = [], how: { answer?: string; cut?: number; refuse?: number; mask?: string } = {}) {
      writeFileSync(at('sudo.log'), '');
      writeFileSync(at('cut'), String(how.cut ?? ''));
      writeFileSync(at('refuse'), String(how.refuse ?? ''));
      const begin = ['-c', `umask ${how.mask ?? '022'}; exec "$0" "$@"`, at('scripts/home-setup.sh')];
      const r = spawnSync('/bin/bash', [...begin, ...args], {
        encoding: 'utf8',
        input: how.answer ?? '',
        env: { ...process.env, TMPDIR: at('tmp') },
      });
      return { status: r.status, signal: r.signal, text: r.stdout + r.stderr };
    },
  };
}
