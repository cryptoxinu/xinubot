import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { ROOT } from '../../src/lib.ts';
import { scratchDir } from '../helpers.ts';

/** What the stand-ins for the Mac's own tools remember. */
export interface FakeMac {
  users: Record<string, { uid: number; admin?: boolean; token: boolean }>;
  volumes: { uuid: string; name: string; key: string; locked: boolean; options: string[] }[];
  /** Where a volume is open: the place, and its identity. */
  open: Record<string, string>;
  /** Jobs that launchd knows. */
  jobs: string[];
  freeGb: number;
  fileVault: boolean;
  signedIn: boolean;
  /** The Mac takes another key than it was given. */
  badKey?: boolean;
  mountedWith?: string;
}

/** One program for all of them. The first word says which one it is. */
const TOOLS = `
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
const [name, file, users, ...a] = process.argv.slice(2);
const mac = JSON.parse(readFileSync(file, 'utf8'));
const end = (code, text = '') => { process.stdout.write(text); process.exit(code); };
const save = () => { writeFileSync(file, JSON.stringify(mac)); end(0); };
const of = (id) => mac.volumes.find((v) => v.uuid === id);
if (name === 'id') {
  if (a[1] === undefined) end(0, a[0] === '-un' ? 'admin' : '501');
  const user = mac.users[a[1]];
  if (user === undefined) end(1);
  end(0, a[0] === '-Gn' ? (user.admin ? 'staff admin' : 'staff') : String(user.uid));
}
if (name === 'pgrep') end(mac.signedIn ? 0 : 1);
if (name === 'mdutil') end(0);
if (name === 'fdesetup') end(0, 'FileVault is ' + (mac.fileVault ? 'On.' : 'Off.'));
if (name === 'createhomedir') { mkdirSync(users + '/' + a[2]); end(0); }
if (name === 'sysadminctl') {
  const user = a[1];
  if (a[0] === '-secureTokenStatus') {
    process.stderr.write('Secure token is ' + (mac.users[user].token ? 'ENABLED' : 'DISABLED'));
    end(0);
  }
  if (a[0] === '-addUser') {
    mac.users[user] = { uid: 777, token: a.includes('-adminUser') };
    mkdirSync(users + '/' + user);
  }
  if (a[0] === '-deleteUser') {
    delete mac.users[user];
    rmSync(users + '/' + user, { recursive: true, force: true });
  }
  save();
}
if (name === 'launchctl') {
  const label = basename(a.at(-1), '.plist');
  const known = mac.jobs.includes(label);
  if (a[0] === 'print') end(known ? 0 : 1);
  if (a[0] === 'bootout' && !known) end(3);
  if (a[0] === 'bootstrap' && known) end(5);
  mac.jobs = mac.jobs.filter((j) => j !== label).concat(a[0] === 'bootstrap' ? [label] : []);
  save();
}
if (name === 'mount') {
  if (a.length === 0)
    end(0, Object.keys(mac.open).map((p) => '/dev/fake on ' + p + ' (apfs, local)\\n').join(''));
  const [device, place] = a.slice(-2);
  const v = of(device.replace('/dev/', ''));
  if (v === undefined || v.locked || !existsSync(place) || lstatSync(place).isSymbolicLink()) end(1);
  mac.open[place] = v.uuid;
  mac.mountedWith = a[3];
  save();
}
if (name === 'diskutil') {
  if (a[0] === 'info' && a[2] === '/System/Volumes/Data')
    end(0, JSON.stringify({ APFSContainerReference: 'disk9', APFSContainerFree: mac.freeGb * 1e9 }));
  if (a[0] === 'info') end(of(a[2]) ? 0 : 1, JSON.stringify({ DeviceNode: '/dev/' + a[2] }));
  if (a[0] === 'unmount') {
    delete mac.open[a[1]];
    rmSync(a[1] + '/.metadata_never_index', { force: true });
    save();
  }
  const ours = mac.volumes.map((v) => ({ Name: v.name, APFSVolumeUUID: v.uuid }));
  if (a[1] === 'list')
    end(0, JSON.stringify({ Containers: [{ Volumes: [{ Name: 'Data', APFSVolumeUUID: 'x' }, ...ours] }] }));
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
    if (!v.locked || v.key !== readFileSync(0, 'utf8')) end(1);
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
    ...['Library/LaunchDaemons', 'Library/Application Support'],
  ];
  for (const d of folders) mkdirSync(at(d), { recursive: true });
  const state = at('mac.json');
  const read = () => JSON.parse(readFileSync(state, 'utf8')) as FakeMac;
  const write = (mac: FakeMac) => {
    writeFileSync(state, JSON.stringify(mac));
  };
  const empty: FakeMac = {
    ...{ users: {}, volumes: [], open: {}, jobs: [] },
    ...{ freeGb: 200, fileVault: true, signedIn: false },
  };
  write({ ...empty, ...o });
  const program = (path: string, text: string) => {
    writeFileSync(path, `#!/bin/bash\n${text}\n`);
    chmodSync(path, 0o755);
    return path;
  };
  writeFileSync(at('bin/tools.mjs'), TOOLS);
  const variables: Record<string, string> = {
    // Nothing in a test belongs to root. The script can end right before one of its steps, without a word.
    SUDO: program(
      at('bin/sudo'),
      `[ ! -e '${at('refused')}' ] || exit 1
tr '\\n' ' ' <<< "$*" >> '${at('sudo.log')}'
echo >> '${at('sudo.log')}'
if [ "$(cat '${at('cut')}')" = "$(grep -c '' '${at('sudo.log')}')" ]; then
  kill -9 $PPID
  exit 1
fi
if [ "$1" = -u ]; then shift 2; fi
case "$1" in
  -v | */chown) exit 0 ;;
  */install)
    args=()
    while [ $# -gt 0 ]; do
      case "$1" in
        -o | -g) shift ;;
        *) args+=("$1") ;;
      esac
      shift
    done
    exec "\${args[@]}"
    ;;
esac
exec "$@"`,
    ),
    LIBRARY: at('Library'),
    APPLICATIONS: at('Applications'),
    USERS: at('Users'),
  };
  const tools = {
    ...{ DISKUTIL: 'diskutil', SYSADMINCTL: 'sysadminctl', FDESETUP: 'fdesetup' },
    ...{ LAUNCHCTL: 'launchctl', MOUNT: 'mount', MDUTIL: 'mdutil', PGREP: 'pgrep' },
    ...{ ID: 'id', HOMEDIR: 'createhomedir' },
  };
  for (const [variable, name] of Object.entries(tools))
    variables[variable] = program(
      at('bin', name),
      `exec '${process.execPath}' '${at('bin/tools.mjs')}' ${name} '${state}' '${at('Users')}' "$@"`,
    );
  // It also installs what puts later builds in place, and takes that away again.
  const placer = at('Library/LaunchDaemons/org.example.place.777.plist');
  program(
    at('scripts/install-mac.sh'),
    `echo "$*" >> '${at('install.log')}'
if [ "$1" = --remove ]; then exec rm '${placer}'; fi
mkdir -p '${at('Applications/Xinu Host.app')}'
touch '${placer}'`,
  );
  const script = readFileSync(join(ROOT, 'scripts/home-setup.sh'), 'utf8')
    // A path of the real Mac that no stand-in replaces ends the test before anything runs.
    .replace(/^([A-Z]+)=\/.*$/gm, (line, name: string) => {
      const mine = variables[name];
      if (mine === undefined) throw new Error(`the lab has nothing for ${line}`);
      return `${name}='${mine}'`;
    })
    .replace('|| sleep 2', '|| true')
    .replace('[ "$n" -le 30 ]', '[ "$n" -le 2 ]');
  writeFileSync(at('scripts/home-setup.sh'), script, { mode: 0o755 });
  writeFileSync(at('host.dmg'), '');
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
    /** The Mac was switched off and on: what was on the volume cannot be seen, and nothing is open. */
    restart() {
      const mac = read();
      for (const place of Object.keys(mac.open))
        rmSync(join(place, '.metadata_never_index'), { force: true });
      write({ ...mac, open: {}, volumes: mac.volumes.map((v) => ({ ...v, locked: true })) });
    },
    /** What ran as root in the last run. */
    steps: () => (existsSync(at('sudo.log')) ? readFileSync(at('sudo.log'), 'utf8') : ''),
    /** `cut` ends the script right before that step as root. */
    run(args: string[] = [], how: { answer?: string; cut?: number } = {}) {
      writeFileSync(at('sudo.log'), '');
      writeFileSync(at('cut'), String(how.cut ?? ''));
      const r = spawnSync(at('scripts/home-setup.sh'), args, {
        encoding: 'utf8',
        input: how.answer ?? '',
        env: { ...process.env, TMPDIR: at('tmp') },
      });
      return { status: r.status, signal: r.signal, text: r.stdout + r.stderr };
    },
  };
}
