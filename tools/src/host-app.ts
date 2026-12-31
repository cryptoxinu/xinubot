import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { fetchTool, pinnedFile, pinnedTools, toolPath } from './fetch-tools.ts';
import {
  EMBEDDER_LIBRARIES,
  EMBEDDER_PROGRAM,
  type LICENCE_FILES,
  MANIFEST,
  type Parts,
  contentsProblems,
  daemonFolder,
  daemonParts,
  filesIn,
  manifestProblems,
  schemaIn,
  sha256,
} from './host-contents.ts';
import { MAC_HANDS } from '../../daemon/src/desk/hands-open.ts';
import { ROOT, isMain } from './lib.ts';
import { publicSymbolProblems } from './public-symbols.ts';
import { nameOf, safetyOf, toldBefore, wordsOf } from './release/notes.ts';

/**
 * Puts the daemon and the embedder of memory into a built Xinu Host and signs the app from the inside out:
 *
 *   node tools/src/host-app.ts bundle <app>
 *   node tools/src/host-app.ts check <app>                   says what is too few, too many or another in an unsigned app,
 *                                                            and what the bot's Mac links that Apple does not declare
 *   node tools/src/host-app.ts sign <app> [--profile <file>]
 *   node tools/src/host-app.ts sign <app> --trial            with a certificate of nobody, to try the app out
 *   node tools/src/host-app.ts entry <app> <disk image>      prints its part of release.json
 *
 * `sign` reads the names from `apps/mac/Config/Identity.local.xcconfig`, and the certificate from `XINU_SIGN_IDENTITY`.
 * It writes the names into the app, so the build before it needs none and has none.
 */

export { sha256 };
export const run = (program: string, args: string[]): string =>
  execFileSync(program, args, { encoding: 'utf8' });

export interface Identity {
  team: string;
  prefix: string;
  /** Where releases lie on GitHub, as owner/name. Empty: the app looks for none. */
  repository: string;
}

export function readIdentity(file = join(ROOT, 'apps/mac/Config/Identity.local.xcconfig')): Identity {
  const text = readFileSync(file, 'utf8');
  const value = (name: string): string =>
    new RegExp(`^${name}\\s*=\\s*([\\w./-]+)\\s*$`, 'm').exec(text)?.[1] ?? '';
  const identity = {
    ...{ team: value('XINU_TEAM'), prefix: value('XINU_PREFIX') },
    repository: value('XINU_REPOSITORY'),
  };
  if (identity.team === '' || identity.prefix === '')
    throw new Error('XINU_TEAM and XINU_PREFIX are missing');
  return identity;
}

/** The names in `Identity.xcconfig` that follow from these. The build leaves places for them, and signing fills them. */
export function names({ team, prefix, repository }: Identity): Record<string, string> {
  const group = `${team}.${prefix}`;
  return {
    ...{ XINU_TEAM: team, XINU_PREFIX: prefix, XINU_GROUP: group, XINU_OFFER_SERVICE: `${group}.offer` },
    ...{ XINU_HOST_ID: `${prefix}.host`, XINU_DAEMON_ID: `${prefix}.daemon` },
    ...{ XINU_CLIENT_ID: `${prefix}.client`, XINU_AGENT_LABEL: `${prefix}.host.agent` },
    ...{ XINU_PLACE_ID: `${prefix}.place`, XINU_REPOSITORY: repository },
  };
}

/** Fills the places `$(NAME)` or `@NAME@` of ours. A name that nobody knows here stops the signing. */
export const filled = (text: string, o: Identity): string =>
  text.replace(/\$\((XINU_\w+)\)|@(XINU_\w+)@/g, (_, a?: string, b?: string) => {
    const [name, value] = [a ?? b ?? '', names(o)[a ?? b ?? '']];
    if (value === undefined) throw new Error(`host-app.ts does not know the name ${name}`);
    return value;
  });

/** The keys of `Info.plist` that carry a name of the builder, with what stands there for this one. */
export function namedKeys(o: Identity): Record<string, string> {
  const source = readFileSync(join(ROOT, 'apps/mac/Config/Info.plist'), 'utf8');
  const keys = [...source.matchAll(/<key>(\w+)<\/key>\s*<string>([^<]*\$\(XINU_[^<]*)<\/string>/g)];
  return {
    CFBundleIdentifier: `${o.prefix}.host`,
    ...Object.fromEntries(keys.map(([, key = '', value = '']) => [key, filled(value, o)])),
  };
}

export function putKeys(app: string, keys: Record<string, string>): void {
  for (const [key, value] of Object.entries(keys))
    run('/usr/bin/plutil', ['-replace', key, '-string', value, join(app, 'Contents/Info.plist')]);
}

/** Writes the names of the builder into the app and into the job of launchd. */
export function nameApp(app: string, o: Identity): void {
  putKeys(app, namedKeys(o));
  const job = readFileSync(join(ROOT, 'apps/mac/LaunchAgents/agent.plist.in'), 'utf8');
  writeFileSync(join(app, 'Contents/Library/LaunchAgents/agent.plist'), filled(job, o));
}

/** The daemon, its runtime, the embedder and all files that they read, and nothing that was there before. */
export function placeDaemon(app: string, from: Parts): void {
  const install = readFileSync(join(ROOT, 'apps/mac/GuestKit/install.sh'), 'utf8');
  writeFileSync(
    join(app, 'Contents/Resources/GuestKit/install.sh'),
    MAC_HANDS.open ? install.replace(/^hands=off$/m, 'hands=on') : install,
  );
  const folder = daemonFolder(app);
  rmSync(folder, { recursive: true, force: true });
  for (const [place, file] of daemonParts(from)) {
    mkdirSync(dirname(join(folder, place)), { recursive: true });
    // It follows a link, and Xinu Host starts nothing from a folder that holds one.
    copyFileSync(file, join(folder, place));
  }
}

/** The digest of every file of the daemon. Written after the runtime was signed; the signature of the app seals it. */
export function writeManifest(app: string): void {
  const folder = daemonFolder(app);
  const paths = filesIn(folder).filter((p) => p !== MANIFEST);
  const files = Object.fromEntries(paths.map((p) => [p, sha256(join(folder, p))]));
  writeFileSync(join(folder, MANIFEST), JSON.stringify({ files }, null, 2) + '\n');
}

export function signApp(
  app: string,
  o: Identity & { certificate: string; profile?: string | undefined; timestamp: boolean; trial?: boolean },
): void {
  const wrong = manifestProblems(app);
  if (wrong.length > 0) throw new Error(`the daemon in the app is not the one that was built: ${wrong[0]}`);
  const scratch = mkdtempSync(join(tmpdir(), 'xinu-sign-'));
  try {
    const sign = (path: string, identifier: string, entitlements?: string): void => {
      const args = ['--force', '--options', 'runtime', '--sign', o.certificate, '--identifier', identifier];
      args.push(o.timestamp ? '--timestamp' : '--timestamp=none');
      if (entitlements !== undefined) {
        const text = readFileSync(join(ROOT, 'apps/mac/Config', entitlements), 'utf8');
        const file = join(scratch, entitlements);
        writeFileSync(file, filled(text, o));
        args.push('--entitlements', file);
      }
      run('/usr/bin/codesign', [...args, path]);
    };
    nameApp(app, o);
    // The Keychain group needs a profile that allows it; macOS ends an app that claims it without one.
    if (o.profile !== undefined) cpSync(o.profile, join(app, 'Contents/embedded.provisionprofile'));
    sign(join(daemonFolder(app), 'xinud'), `${o.prefix}.daemon`, 'Daemon.entitlements');
    const embedder = join(daemonFolder(app), 'embedder');
    for (const name of EMBEDDER_LIBRARIES)
      sign(join(embedder, name), `${o.prefix}.embedder.${name.replace(/(\.0)?\.dylib$/, '')}`);
    // macOS lets a program load the libraries of its own team. A certificate of nobody has none.
    sign(
      join(embedder, EMBEDDER_PROGRAM),
      `${o.prefix}.embedder`,
      o.trial === true ? 'Trial.entitlements' : undefined,
    );
    writeManifest(app);
    sign(join(app, 'Contents/MacOS/xinu-stop'), `${o.prefix}.stop`);
    sign(join(app, 'Contents/MacOS/xinu-docs'), `${o.prefix}.docs`);
    sign(join(app, 'Contents/MacOS/xinu-media'), `${o.prefix}.media`);
    sign(join(app, 'Contents/MacOS/xinu-place'), `${o.prefix}.place`);
    sign(join(app, 'Contents/MacOS/xinu-link'), `${o.prefix}.link`);
    sign(join(app, 'Contents/MacOS/xinu-guest'), `${o.prefix}.guest`);
    sign(join(app, 'Contents/MacOS/xinu-install'), `${o.prefix}.install`);
    sign(join(app, 'Contents/MacOS/xinu-warden'), `${o.prefix}.warden`);
    sign(join(app, 'Contents/MacOS/xinu-vm'), `${o.prefix}.vm`, 'VM.entitlements');
    sign(app, `${o.prefix}.host`, o.profile === undefined ? undefined : 'XinuHost.entitlements');
    run('/usr/bin/codesign', ['--verify', '--strict', '--deep', app]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** What `release.json` says of the app (the shape is L33's `ReleaseManifest`). */
export function releaseEntry(
  app: string,
  image: string,
  commit: string,
  root = ROOT,
): Record<string, string | number> {
  const info = JSON.parse(
    run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(app, 'Contents/Info.plist')]),
  ) as Record<string, string>;
  const text = (key: string): string => {
    const value = info[key];
    if (value === undefined) throw new Error(`the app has no ${key}`);
    return value;
  };
  // What is new in it, for the page of the owner. Those of the releases that somebody has skipped follow.
  const told = toldBefore(root);
  const [notes, safety] = [wordsOf(told, (who) => nameOf(root, who)), safetyOf(told)];
  return {
    bundleId: text('CFBundleIdentifier'),
    version: text('CFBundleShortVersionString'),
    build: Number(text('CFBundleVersion')),
    commit,
    sha256: sha256(image),
    size: statSync(image).size,
    minMacos: text('LSMinimumSystemVersion'),
    ...(notes === '' ? {} : { notes }),
    ...(safety === undefined ? {} : { safety }),
  };
}

/** That of Xinu Host says too how new the database is that it makes, so that nobody goes back past it unknowing. */
export const hostEntry = (
  app: string,
  image: string,
  commit: string,
  root = ROOT,
): Record<string, string | number> => ({
  ...releaseEntry(app, image, commit, root),
  schemaVersion: schemaIn(app),
});

/** The files that are pinned for the app and those that were built, fetched and looked at. */
export async function parts(): Promise<Parts> {
  const pins = { platform: 'host-app' };
  const names = ['node', EMBEDDER_PROGRAM, 'bekko-embedding'];
  for (const tool of pinnedTools())
    if (tool.platform === pins.platform && names.includes(tool.name)) await fetchTool(tool);
  const [runtime, server] = [toolPath('node', pins), toolPath(EMBEDDER_PROGRAM, pins)];
  return {
    ...{ runtime, server, model: pinnedFile('bekko-embedding', pins), dist: join(ROOT, 'dist') },
    licences: {
      'bekko.txt': join(ROOT, 'tools/licences/bekko.txt'),
      'iroh.txt': join(ROOT, 'tools/licences/iroh.txt'),
      'llama.cpp.txt': join(dirname(server), 'LICENSE'),
      'node.txt': join(dirname(runtime), '..', 'LICENSE'),
    } satisfies Record<(typeof LICENCE_FILES)[number], string>,
  };
}

/** Who a try-out is signed by: nobody. `scripts/trial-sign.sh` makes the certificate and throws it away. */
export const TRIAL = {
  ...{ team: 'TRIAL', prefix: 'dev.example.xinubot', repository: '', certificate: 'Xinu Trial' },
  ...{ timestamp: false, trial: true },
};

if (isMain(import.meta.url)) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { profile: { type: 'string' }, trial: { type: 'boolean', default: false } },
  });
  const [action, app, image] = positionals;
  if (app === undefined) throw new Error('usage: host-app.ts bundle|check|sign|entry <app>');
  if (action === 'bundle') {
    placeDaemon(app, await parts());
    writeManifest(app);
  } else if (action === 'check') {
    // The program that runs the bot's Mac and the one inside that Mac.
    const programs = ['xinu-vm', 'xinu-guest'].map((name) => join(app, 'Contents/MacOS', name));
    const wrong = [...contentsProblems(app, await parts()), ...publicSymbolProblems(programs)];
    for (const line of wrong) console.error(line);
    if (wrong.length > 0) process.exitCode = 1;
    else
      console.log(
        'the app holds every file that it needs and nothing else, and the bot’s Mac uses public calls alone',
      );
  } else if (action === 'sign' && values.trial) {
    signApp(app, TRIAL);
  } else if (action === 'sign') {
    const certificate = process.env['XINU_SIGN_IDENTITY'];
    if (certificate === undefined) throw new Error('XINU_SIGN_IDENTITY names no certificate');
    const timestamp = !certificate.startsWith('Apple Development');
    signApp(app, { ...readIdentity(), certificate, profile: values.profile, timestamp });
  } else if (action === 'entry' && image !== undefined) {
    const commit = run('/usr/bin/git', ['-C', ROOT, 'rev-parse', 'HEAD']).trim();
    console.log(JSON.stringify({ host: hostEntry(app, image, commit) }, null, 2));
  } else throw new Error(`unknown action: ${String(action)}`);
}
