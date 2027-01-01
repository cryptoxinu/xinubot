import {
  closeSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { parseArgs } from 'node:util';
import { type Identity, filled, names, putKeys, readIdentity, releaseEntry, run } from './host-app.ts';
import { PACKAGE_FILES, SIGNED_FILES } from './host-contents.ts';
import { ROOT, isMain } from './lib.ts';

/**
 * Looks at a built chat app for the Mac, and signs it as `host-app.ts` signs Xinu Host:
 *
 *   node tools/src/client-app.ts check <app>                 says what an unsigned app must not hold
 *   node tools/src/client-app.ts sign <app> --profile <file>
 *   node tools/src/client-app.ts entry <app> <disk image>    prints its part of release.json
 */

export const PROGRAM = 'Contents/MacOS/Xinu Bot';
/** Every file of the signed app. */
export const CLIENT_FILES = [
  ...['Contents/Info.plist', PROGRAM, 'Contents/PkgInfo'],
  ...['Contents/Resources/AppIcon.icns', 'Contents/Resources/Assets.car'],
  ...PACKAGE_FILES,
  ...SIGNED_FILES,
];
const KNOWN = ['Info.plist', 'MacOS', 'PkgInfo', 'Resources'];
/**
 * What only a debug build has: keys in software, the daemon and the platform of the tests, the invented talks. Swift
 * writes the name of a type into the program that holds it.
 */
export const STAND_INS = ['SoftwareVault', 'FakeDaemon', 'TestSession', 'DemoConnections', 'XINU_DEMO'];
/** How a program or a library of macOS begins: for one kind of processor, and for several. */
const PROGRAMS = ['cffaedfe', 'cafebabe', 'cafebabf'];

export function isProgram(file: string): boolean {
  const start = Buffer.alloc(4);
  const open = openSync(file, 'r');
  try {
    readSync(open, start, 0, 4, 0);
  } finally {
    closeSync(open);
  }
  return PROGRAMS.includes(start.toString('hex'));
}

/** One line for each thing that is wrong with an app before it is signed. */
export function clientProblems(app: string): string[] {
  const program = join(app, PROGRAM);
  if (!existsSync(program) || !lstatSync(program).isFile()) return [`missing: ${PROGRAM}`];
  const found = readdirSync(join(app, 'Contents'))
    .filter((name) => !KNOWN.includes(name))
    .map((name) => `not known: Contents/${name}`);
  for (const one of readdirSync(app, { recursive: true, withFileTypes: true })) {
    const path = join(one.parentPath, one.name);
    const name = relative(app, path);
    if (one.isDirectory()) continue;
    if (!one.isFile()) found.push(`no plain file: ${name}`);
    else if (name !== PROGRAM && isProgram(path)) found.push(`another program: ${name}`);
  }
  const text = readFileSync(program);
  for (const word of STAND_INS) if (text.includes(word)) found.push(`only for a debug build: ${word}`);
  return found;
}

/** The keys of its `Info.plist` that carry a name of the builder, with what stands there for this one. */
export function clientKeys(o: Identity): Record<string, string> {
  const all = names(o);
  const of = (name: string): string => all[name] ?? '';
  return {
    ...{ CFBundleIdentifier: of('XINU_CLIENT_ID'), XinuTeam: o.team, XinuRepository: o.repository },
    XinuOfferService: of('XINU_OFFER_SERVICE'),
  };
}

export function signClient(
  app: string,
  o: Identity & { certificate: string; profile: string; timestamp: boolean },
): void {
  const [wrong] = clientProblems(app);
  if (wrong !== undefined) throw new Error(`this app is not for a release: ${wrong}`);
  const scratch = mkdtempSync(join(tmpdir(), 'xinu-sign-'));
  try {
    putKeys(app, clientKeys(o));
    // The Keychain group needs a profile that allows it; macOS ends an app that claims it without one.
    cpSync(o.profile, join(app, 'Contents/embedded.provisionprofile'));
    const rights = join(scratch, 'Release.entitlements');
    const text = readFileSync(join(ROOT, 'apps/mac-client/Config/Release.entitlements'), 'utf8');
    writeFileSync(rights, filled(text, o));
    run('/usr/bin/codesign', [
      ...['--force', '--options', 'runtime', '--sign', o.certificate],
      ...['--identifier', `${o.prefix}.client`, o.timestamp ? '--timestamp' : '--timestamp=none'],
      ...['--entitlements', rights, app],
    ]);
    run('/usr/bin/codesign', ['--verify', '--strict', '--deep', app]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { profile: { type: 'string' } },
  });
  const [action, app, image] = positionals;
  if (app === undefined) throw new Error('usage: client-app.ts check|sign|entry <app>');
  if (action === 'check') {
    const wrong = clientProblems(app);
    for (const line of wrong) console.error(line);
    if (wrong.length > 0) process.exitCode = 1;
    else console.log('the app holds one program, and nothing that is only for tests');
  } else if (action === 'sign') {
    const certificate = process.env['XINU_SIGN_IDENTITY'];
    if (certificate === undefined) throw new Error('XINU_SIGN_IDENTITY names no certificate');
    if (values.profile === undefined) throw new Error('--profile names no provisioning profile');
    const timestamp = !certificate.startsWith('Apple Development');
    signClient(app, { ...readIdentity(), certificate, profile: values.profile, timestamp });
  } else if (action === 'entry' && image !== undefined) {
    const commit = run('/usr/bin/git', ['-C', ROOT, 'rev-parse', 'HEAD']).trim();
    console.log(JSON.stringify({ clientMac: releaseEntry(app, image, commit) }, null, 2));
  } else throw new Error(`unknown action: ${String(action)}`);
}
