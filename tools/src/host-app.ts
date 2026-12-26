import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { fetchTool, pinnedTools, toolPath } from './fetch-tools.ts';
import { ROOT, isMain } from './lib.ts';

/**
 * Puts the daemon into a built Xinu Host and signs the app from the inside out:
 *
 *   node tools/src/host-app.ts bundle <app>
 *   node tools/src/host-app.ts sign <app> [--profile <file>]
 *   node tools/src/host-app.ts entry <app> <disk image>      prints its part of release.json
 *
 * `sign` reads the names from `apps/mac/Config/Identity.local.xcconfig`, and the certificate from `XINU_SIGN_IDENTITY`.
 */

export const sha256 = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex');
const MANIFEST = 'manifest.json';
/** The only thing in `dist/` that is no part of the daemon. */
const CLI = 'xinu.mjs';
const daemonFolder = (app: string): string => join(app, 'Contents', 'Resources', 'daemon');
const run = (program: string, args: string[]): string => execFileSync(program, args, { encoding: 'utf8' });

export interface Identity {
  team: string;
  prefix: string;
}

export function readIdentity(file = join(ROOT, 'apps/mac/Config/Identity.local.xcconfig')): Identity {
  const text = readFileSync(file, 'utf8');
  const value = (name: string): string =>
    new RegExp(`^${name}\\s*=\\s*([\\w.-]+)\\s*$`, 'm').exec(text)?.[1] ?? '';
  const identity = { team: value('XINU_TEAM'), prefix: value('XINU_PREFIX') };
  if (identity.team === '' || identity.prefix === '')
    throw new Error('XINU_TEAM and XINU_PREFIX are missing');
  return identity;
}

/** The runtime, the program and all files that it reads, and nothing that was there before. */
export function placeDaemon(app: string, from: { runtime: string; dist: string }): void {
  const folder = daemonFolder(app);
  rmSync(folder, { recursive: true, force: true });
  cpSync(from.runtime, join(folder, 'xinud'));
  for (const name of readdirSync(from.dist))
    if (name !== CLI) cpSync(join(from.dist, name), join(folder, name), { recursive: true });
}

/** The digest of every file of the daemon. Written after the runtime was signed; the signature of the app seals it. */
export function writeManifest(app: string): void {
  const folder = daemonFolder(app);
  const paths = readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .filter((p) => p !== MANIFEST && statSync(join(folder, p)).isFile())
    .sort();
  const files = Object.fromEntries(paths.map((p) => [p, sha256(join(folder, p))]));
  writeFileSync(join(folder, MANIFEST), JSON.stringify({ files }, null, 2) + '\n');
}

export function signApp(
  app: string,
  o: Identity & { certificate: string; profile?: string | undefined; timestamp: boolean },
): void {
  const scratch = mkdtempSync(join(tmpdir(), 'xinu-sign-'));
  try {
    const sign = (path: string, identifier: string, entitlements?: string): void => {
      const args = ['--force', '--options', 'runtime', '--sign', o.certificate, '--identifier', identifier];
      args.push(o.timestamp ? '--timestamp' : '--timestamp=none');
      if (entitlements !== undefined) {
        const text = readFileSync(join(ROOT, 'apps/mac/Config', entitlements), 'utf8');
        const file = join(scratch, entitlements);
        const names = {
          XINU_TEAM: o.team,
          XINU_HOST_ID: `${o.prefix}.host`,
          XINU_GROUP: `${o.team}.${o.prefix}`,
        };
        writeFileSync(
          file,
          Object.entries(names).reduce((t, [k, v]) => t.replaceAll(`$(${k})`, v), text),
        );
        args.push('--entitlements', file);
      }
      run('/usr/bin/codesign', [...args, path]);
    };
    // The Keychain group needs a profile that allows it; macOS ends an app that claims it without one.
    if (o.profile !== undefined) cpSync(o.profile, join(app, 'Contents/embedded.provisionprofile'));
    sign(join(daemonFolder(app), 'xinud'), `${o.prefix}.daemon`, 'Daemon.entitlements');
    writeManifest(app);
    sign(join(app, 'Contents/MacOS/xinu-stop'), `${o.prefix}.stop`);
    sign(join(app, 'Contents/MacOS/xinu-place'), `${o.prefix}.place`);
    sign(join(app, 'Contents/MacOS/xinu-link'), `${o.prefix}.link`);
    sign(app, `${o.prefix}.host`, o.profile === undefined ? undefined : 'XinuHost.entitlements');
    run('/usr/bin/codesign', ['--verify', '--strict', '--deep', app]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** What `release.json` says of the app (the shape is L33's `ReleaseManifest`). */
export function releaseEntry(app: string, image: string, commit: string): Record<string, string | number> {
  const info = JSON.parse(
    run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(app, 'Contents/Info.plist')]),
  ) as Record<string, string>;
  const text = (key: string): string => {
    const value = info[key];
    if (value === undefined) throw new Error(`the app has no ${key}`);
    return value;
  };
  return {
    bundleId: text('CFBundleIdentifier'),
    version: text('CFBundleShortVersionString'),
    build: Number(text('CFBundleVersion')),
    commit,
    sha256: sha256(image),
    size: statSync(image).size,
    minMacos: text('LSMinimumSystemVersion'),
  };
}

if (isMain(import.meta.url)) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { profile: { type: 'string' } },
  });
  const [action, app, image] = positionals;
  if (app === undefined) throw new Error('usage: host-app.ts bundle|sign|entry <app>');
  if (action === 'bundle') {
    const platform = 'host-app';
    const node = pinnedTools().find((t) => t.name === 'node' && t.platform === platform);
    if (node === undefined) throw new Error('the runtime is not pinned');
    await fetchTool(node);
    placeDaemon(app, { runtime: toolPath('node', { platform }), dist: join(ROOT, 'dist') });
    writeManifest(app);
  } else if (action === 'sign') {
    const certificate = process.env['XINU_SIGN_IDENTITY'];
    if (certificate === undefined) throw new Error('XINU_SIGN_IDENTITY names no certificate');
    const timestamp = !certificate.startsWith('Apple Development');
    signApp(app, { ...readIdentity(), certificate, profile: values.profile, timestamp });
  } else if (action === 'entry' && image !== undefined) {
    const commit = run('/usr/bin/git', ['-C', ROOT, 'rev-parse', 'HEAD']).trim();
    console.log(JSON.stringify({ host: releaseEntry(app, image, commit) }, null, 2));
  } else throw new Error(`unknown action: ${String(action)}`);
}
