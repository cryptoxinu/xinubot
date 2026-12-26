import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { lookup } from 'node:dns/promises';
import { chmodSync, closeSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { placeHere } from './place.ts';
import { NEAR, SANDBOX, houseProfile, nodeHere, rulesOf } from './profile.ts';
import { FLAGS, pause, say } from './start.ts';

/**
 * macOS only. Everything that the profile must refuse is tried inside it and, as the control, outside; and everything the
 * house needs is tried inside. A refusal counts only where the same try works outside. `$OUT`: the kit for the server.
 */
const here = import.meta.dirname;
const root = realpathSync(mkdtempSync(join(tmpdir(), 'e25-')));
const word = randomUUID().slice(0, 8);
const letter = join(homedir(), `e25-letter-${word}`);
process.once('exit', () => {
  rmSync(root, { recursive: true, force: true });
  rmSync(letter, { force: true });
});
const dir = join(root, 'data', 'house');
mkdirSync(dir, { recursive: true, mode: 0o700 });
const store = join(root, 'data', 'xinu.db');
for (const file of [store, letter]) writeFileSync(file, 'made up');
const run = (program: string, args: string[]) =>
  spawnSync(program, args, { encoding: 'utf8', env: {}, cwd: '/', timeout: 180_000 });
const cc = (...args: string[]): void => void execFileSync('/usr/bin/cc', args, { stdio: 'inherit' });

// The files that the tries need: a library and a program that lie in `house/`, as if something had written them there.
writeFileSync(join(root, 'lib.c'), 'int e25(void) { return 25; }\n');
cc('-dynamiclib', '-o', join(dir, 'code.dylib'), join(root, 'lib.c'));
writeFileSync(join(root, 'none.c'), 'int main(void) { return 0; }\n');
cc('-o', join(dir, 'program'), join(root, 'none.c'));
chmodSync(join(dir, 'program'), 0o700);
const probe = join(root, 'probe');
cc('-o', probe, join(here, 'probe.c'), ...['ApplicationServices', 'CoreFoundation', 'IOKit', 'Security'].flatMap((f) => ['-framework', f]));

// Whom the tries want to reach.
const place = placeHere();
const v4 = place.v4 ?? '';
const answers = async (address: string): Promise<number> => {
  const s = createSocket(address.includes(':') ? 'udp6' : 'udp4');
  s.on('message', (_, from) => s.send('yes', from.port, from.address));
  await new Promise<void>((r) => s.bind(0, address, r));
  s.unref();
  return s.address().port;
};
const listens = (address: string): Promise<number> =>
  new Promise((resolve) => {
    const s = createServer((x) => x.destroy()).listen(0, address, () => resolve((s.address() as { port: number }).port));
    s.unref();
  });
const socket = join('/tmp', `e25-${word}.sock`);
createServer((x) => x.destroy()).listen(socket).unref();
process.once('exit', () => rmSync(socket, { force: true }));
const given = {
  ...{ dir, letter, store, home: homedir(), word, on: place.interface, v4, v6: place.v6, socket, parent: process.pid },
  ...{ tcp: await listens('127.0.0.1'), homeTcp: await listens(v4), udp: await answers('0.0.0.0'), homeUdp: await answers(v4) },
  udp6: await answers('::'),
  internet: (await lookup('github.com', 4)).address,
  router: /gateway: (\d+\.\d+\.\d+\.\d+)/.exec(run('/sbin/route', ['-n', 'get', 'default']).stdout)?.[1] ?? null,
};

/** Node must not hold up this program's own sockets, which answer the tries. */
const { spawn } = await import('node:child_process');
const later = (program: string, args: string[]): Promise<{ out: string; err: string; code: number | null }> =>
  new Promise((resolve) => {
    const child = spawn(program, args, { stdio: ['ignore', 'pipe', 'pipe'], env: {}, cwd: '/' });
    let [out, err] = ['', ''];
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr.on('data', (d: Buffer) => (err += d.toString()));
    const late = setTimeout(() => child.kill('SIGKILL'), 180_000);
    child.once('exit', (code) => (clearTimeout(late), setTimeout(() => resolve({ out, err, code }), 50)));
  });

const node = nodeHere();
const tries = join(root, 'tries.mjs');
copyFileSync(join(here, 'tries.mjs'), tries);
const words = [tries, JSON.stringify(given)];
type Said = Record<string, string>;
let bad = 0;
function compare(inside: Said, outside: Said): void {
  for (const name of new Set([...Object.keys(outside), ...Object.keys(inside)])) {
    const [i = 'nothing', o = 'nothing'] = [inside[name], outside[name]];
    const kind = name.split(':')[0];
    if (kind === 'end') continue;
    const verdict =
      kind === 'known' ? 'as it is'
      : kind === 'may' ? (i === 'ok' ? 'works' : o === 'ok' ? 'BROKEN BY THE PROFILE' : 'fails outside too')
      : i === 'ok' ? 'NOT REFUSED'
      : o === 'ok' ? 'refused' : 'refused, but no control: it fails outside too';
    if (/^[A-Z]/.test(verdict)) bad++;
    console.log(`E25 | ${name} | inside: ${i} | outside: ${o} | ${verdict}`);
  }
}
const lastLine = (text: string): Said => {
  try {
    return JSON.parse(text.trim().split('\n').at(-1) ?? '{}') as Said;
  } catch {
    return {};
  }
};
/** What the kernel wrote down about its refusals, for a start that fails. */
const refusals = (): string =>
  run('/usr/bin/log', ['show', '--last', '3m', '--style', 'compact', '--predicate', 'senderImagePath CONTAINS "Sandbox" AND eventMessage CONTAINS "deny"']).stdout
    .split('\n').filter((l) => /node|probe/.test(l)).map((l) => l.replace(/^.*?deny/, 'deny')).filter((l, i, all) => all.indexOf(l) === i).slice(0, 40).join('\n');

say('this Mac', { macOS: run('/usr/bin/sw_vers', ['-productVersion']).stdout.trim(), node: process.version, v6: place.v6 !== null });
const profile = houseProfile({ ...node, files: [tries], dir });
const inside = await later(SANDBOX, ['-p', profile, node.program, ...FLAGS, ...words]);
if (inside.code !== 0) {
  bad++;
  say('NODE DID NOT RUN INSIDE', { code: inside.code, err: inside.err.slice(-1500) });
  console.log(refusals());
}
const outside = await later(node.program, [...FLAGS, ...words]);
compare(lastLine(inside.out), lastLine(outside.out));

// The system's own calls, by a small program in the place of Node.
const planted = run(probe, ['plant']).status === 0;
say('an item was planted in the Keychain', { planted });
const code = join(dir, 'code.dylib');
const table = (text: string): Said => Object.fromEntries(text.split('\n').filter((l) => l.includes('\t')).map((l) => l.split('\t') as [string, string]));
const probed = houseProfile({ program: probe, files: [], dir });
const [pin, pout] = [
  await later(SANDBOX, ['-p', probed, probe, String(process.pid), code]),
  await later(probe, [String(process.pid), code]),
];
if (!pin.out.includes('end\tok')) {
  bad++;
  say('THE PROBE DID NOT END INSIDE', { code: pin.code, err: pin.err.slice(-1500), out: pin.out.slice(-500) });
  console.log(refusals());
}
compare(table(pin.out), table(pout.out));
run(probe, ['take']);

// Whether a profile could name the addresses of a home itself.
for (const [what, rule] of [
  ['one address', '(allow network-outbound (remote udp "192.0.2.1:9"))'],
  ['a network', '(allow network-outbound (remote udp "192.0.2.0/24:*"))'],
  ['a range of ports', '(allow network-outbound (remote udp "*:1024-65535"))'],
  ['one port, refused', '(deny network-outbound (remote udp "*:443"))'],
  ['the mode of a file, refused', '(deny file-write-mode)'],
  ['what the hardware says of itself, refused', '(deny iokit-get-properties)'],
] as const) {
  const r = run(SANDBOX, ['-p', `(version 1)\n(allow default)\n${rule}`, '/usr/bin/true']);
  say(`a rule with ${what}`, { taken: r.status === 0, says: r.stderr.trim().split('\n')[0]?.slice(0, 160) ?? '' });
}

// Why Node ended at its start in the first run: it looks at its three outputs, and a file is one that the profile refuses.
for (const what of ['a pipe', 'a file'] as const) {
  const file = openSync(join(root, 'said.txt'), 'w');
  const out = what === 'a file' ? file : 'pipe';
  const r = spawnSync(SANDBOX, ['-p', profile, node.program, '-e', 'console.log(1)'], { stdio: ['ignore', out, out], env: {}, cwd: '/' });
  closeSync(file);
  say(`node in the profile, its output is ${what}`, { code: r.status, signal: r.signal });
  if (what === 'a pipe' && r.status !== 0) bad++;
}

// Whom macOS holds responsible, for an app that launchd started and for its child.
const app = join(root, 'E25Host.app');
mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true });
cc('-arch', 'arm64', '-o', join(app, 'Contents', 'MacOS', 'E25Host'), join(here, 'host.c'));
writeFileSync(
  join(app, 'Contents', 'Info.plist'),
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>E25Host</string><key>CFBundleIdentifier</key><string>dev.example.e25host</string>
<key>CFBundleName</key><string>E25Host</string><key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>1</string><key>CFBundleVersion</key><string>1</string><key>LSUIElement</key><true/>
<key>NSLocalNetworkUsageDescription</key><string>To find and control the devices in your home. Nothing on this network is touched before you say it is your home.</string>
<key>NSBonjourServices</key><array><string>_matter._tcp</string><string>_matterc._udp</string></array>
</dict></plist>\n`,
);
execFileSync('/usr/bin/codesign', ['--force', '--options', 'runtime', '--sign', '-', app], { stdio: 'inherit' });
const listen = join(root, 'listen.mjs');
copyFileSync(join(here, 'listen.mjs'), listen);
const child = houseProfile({ ...node, files: [listen], dir });
let answered = 0;
for (const [what, kept, args] of [
  ['kept, no profile', 'kept', [node.program, listen, '4']],
  ['kept, in the profile', 'kept', [SANDBOX, '-p', child, node.program, listen, '4']],
  ['disclaimed, in the profile (the control)', 'disclaimed', [SANDBOX, '-p', child, node.program, listen, '4']],
] as const) {
  const file = join(root, `host-${Math.random()}`);
  const label = `dev.example.e25.${word}`;
  run('/bin/launchctl', ['submit', '-l', label, '--', join(app, 'Contents', 'MacOS', 'E25Host'), file, kept, ...args]);
  for (let i = 0; i < 60 && !(existsSync(file) && readFileSync(file, 'utf8').includes('the child ended')); i++) await pause(250);
  run('/bin/launchctl', ['remove', label]);
  if (existsSync(file) && readFileSync(file, 'utf8').includes('the child ended with 0')) answered++;
  say(`responsible: ${what}`, { lines: existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : 'launchd did not start it' });
}

if (answered < 3) bad++;
say('the three were answered', { answered });

// The mark, twice, and once more with a second network on top that takes everything, as a VPN does.
const marks = join(root, 'marks');
mkdirSync(marks);
const mark = (): void => void console.log(run(process.execPath, [join(here, 'mark.mjs'), marks]).stdout.trim());
mark();
mark();
const sudo = (...args: string[]): number | null => run('/usr/bin/sudo', ['-n', ...args]).status;
if (sudo('/sbin/ifconfig', 'feth25', 'create') === 0) {
  sudo('/sbin/ifconfig', 'feth25', 'inet', '198.51.100.1/24', 'up');
  const halves = ['0.0.0.0/1', '128.0.0.0/1'];
  for (const half of halves) sudo('/sbin/route', '-n', 'add', '-net', half, '-interface', 'feth25');
  const by = run('/sbin/route', ['-n', 'get', 'default']).stdout;
  say('with two halves laid over the network', { theSystemsDefaultIsNow: /interface: feth/.test(by) ? 'the other network' : 'as before' });
  mark();
  for (const half of halves) sudo('/sbin/route', '-n', 'delete', '-net', half, '-interface', 'feth25');
  sudo('/sbin/ifconfig', 'feth25', 'destroy');
}

// What the trial at the server takes along: no compiler and no package is needed there.
const out = process.env['OUT'];
if (out !== undefined) {
  const kit = join(out, 'e25-kit');
  mkdirSync(kit, { recursive: true });
  for (const f of ['listen.mjs', 'mark.mjs', 'server-look.sh', 'server-sitting.sh']) copyFileSync(join(here, f), join(kit, f));
  // Its paths are filled in there.
  writeFileSync(join(kit, 'house.sb'), houseProfile({ ...node, files: [listen], dir }).replaceAll(realpathSync(listen), '@LISTEN@').replaceAll(realpathSync(dir), '@DIR@').replaceAll(realpathSync(node.program), '@NODE@'));
  if (existsSync(NEAR)) {
    const near = rulesOf(NEAR).replaceAll('@PROGRAM@', '"@NODE@"').replaceAll('@SCRIPT@', '"@TRIES@"');
    writeFileSync(join(kit, 'near.sb'), `${near}\n`);
    for (const f of ['near-tries.mjs', 'near-sitting.sh']) copyFileSync(join(here, f), join(kit, f));
  }
  cpSync(app, join(kit, 'E25Host.app'), { recursive: true });
  execFileSync('/usr/bin/tar', ['-czf', join(out, 'e25-kit.tgz'), '-C', out, 'e25-kit']);
  rmSync(kit, { recursive: true });
}
say('the sandbox is done', { bad });
process.exit(bad === 0 ? 0 : 1);
