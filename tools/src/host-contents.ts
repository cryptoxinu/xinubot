import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** What lies in Xinu Host, and what is wrong with it. */

export const sha256 = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex');
export const MANIFEST = 'manifest.json';
/** The only thing in `dist/` that is no part of the daemon. */
export const CLI = 'xinu.mjs';
export const daemonFolder = (app: string): string => join(app, 'Contents', 'Resources', 'daemon');

/** The program of the embedder and the libraries that it loads, by the names it asks for (docs/plan/dependencies.md). */
export const EMBEDDER_PROGRAM = 'llama-server';
export const EMBEDDER_LIBRARIES = [
  ...['libllama-server-impl.dylib', 'libllama-common.0.dylib', 'libmtmd.0.dylib', 'libllama.0.dylib'],
  ...['libggml.0.dylib', 'libggml-cpu.0.dylib', 'libggml-blas.0.dylib', 'libggml-metal.0.dylib'],
  ...['libggml-rpc.0.dylib', 'libggml-base.0.dylib'],
];
export const EMBEDDER_MODEL = 'bekko-embedding-v1-a25m-Q8_0.gguf';

/** Where each part of the daemon's folder comes from. */
export interface Parts {
  /** The runtime, as its makers built it. */
  runtime: string;
  /** What `pnpm build --release` wrote. */
  dist: string;
  /** The program of the embedder, beside its libraries. */
  server: string;
  model: string;
  /** The licence texts of all these, by the name of the file in the app. */
  licences: Readonly<Record<string, string>>;
}

/** What the packages that both apps link bring along: what GRDB says of privacy, and the frame of `FreePage`. */
export const PACKAGE_FILES = [
  'Contents/Resources/GRDB_GRDB.bundle/Contents/Info.plist',
  'Contents/Resources/GRDB_GRDB.bundle/Contents/Resources/PrivacyInfo.xcprivacy',
  'Contents/Resources/XinuPlatform_XinuCompat.bundle/Contents/Info.plist',
  'Contents/Resources/XinuPlatform_XinuCompat.bundle/Contents/Resources/Free/frame.html',
  'Contents/Resources/XinuPlatform_XinuCompat.bundle/Contents/Resources/Free/frame.js',
];

/** What the app holds beside the daemon. A signature adds its own files. */
const APP_FILES = [
  'Contents/Info.plist',
  'Contents/Library/LaunchAgents/agent.plist',
  'Contents/MacOS/Xinu Host',
  'Contents/MacOS/xinu-docs',
  'Contents/MacOS/xinu-guest',
  'Contents/MacOS/xinu-install',
  'Contents/MacOS/xinu-link',
  'Contents/MacOS/xinu-media',
  'Contents/MacOS/xinu-place',
  'Contents/MacOS/xinu-stop',
  'Contents/MacOS/xinu-vm',
  'Contents/MacOS/xinu-warden',
  'Contents/PkgInfo',
  // The icon, as Xcode writes it: in the catalog, and as a file of its own.
  'Contents/Resources/AppIcon.icns',
  'Contents/Resources/Assets.car',
  ...PACKAGE_FILES,
  // The scripts of the disk from which the bot's Mac installs its helper.
  'Contents/Resources/GuestKit/Install.command',
  'Contents/Resources/GuestKit/install.sh',
  'Contents/Resources/GuestKit/xinu.guest.desk.plist',
  'Contents/Resources/GuestKit/xinu.guest.plist',
  // The page that the window "Print" fills in.
  'Contents/Resources/loss-export-retirement.md',
];

/** What signing and Apple's ticket add to an app. */
export const SIGNED_FILES = [
  'Contents/CodeResources',
  'Contents/_CodeSignature/CodeResources',
  'Contents/embedded.provisionprofile',
];
/** The licences of the runtime, the embedder, its model and the library of the link, as they are called in the app. */
export const LICENCE_FILES = ['bekko.txt', 'iroh.txt', 'llama.cpp.txt', 'node.txt'] as const;

/** Every file of the signed app, by what the build puts into it: `dist` names what `pnpm build --release` writes. */
export const hostFiles = (dist: readonly string[]): string[] =>
  [
    ...APP_FILES,
    ...SIGNED_FILES,
    ...[
      ...['xinud', MANIFEST, `embedder/${EMBEDDER_PROGRAM}`, `embedder/${EMBEDDER_MODEL}`],
      ...EMBEDDER_LIBRARIES.map((name) => `embedder/${name}`),
      ...LICENCE_FILES.map((name) => `licences/${name}`),
      ...dist.filter((name) => name !== CLI),
    ].map((name) => `Contents/Resources/daemon/${name}`),
  ].sort();

/** The newest migration that lies in the app: the schema version that its daemon gives a database. */
export function schemaIn(app: string): number {
  const found = readdirSync(join(daemonFolder(app), 'migrations')).flatMap((name) => {
    const number = /^(\d{4})\D.*\.sql$/.exec(name)?.[1];
    return number === undefined ? [] : [Number(number)];
  });
  if (found.length === 0) throw new Error('the app holds no migration');
  return Math.max(...found);
}

/** Every file under a folder. A link stands for itself, whatever it leads to. */
export function filesIn(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .filter((p) => !lstatSync(join(folder, p)).isDirectory())
    .sort();
}

/** What differs between the files that must be there, each with its digest, and those that are. */
function differences(
  folder: string,
  wanted: ReadonlyMap<string, string>,
  there: readonly string[],
): string[] {
  return [
    ...[...wanted.keys()].filter((p) => !there.includes(p)).map((p) => `missing: ${p}`),
    ...there.filter((p) => !wanted.has(p)).map((p) => `not known: ${p}`),
    ...there.filter((p) => !lstatSync(join(folder, p)).isFile()).map((p) => `no plain file: ${p}`),
    ...there
      .filter((p) => wanted.has(p) && lstatSync(join(folder, p)).isFile())
      .filter((p) => sha256(join(folder, p)) !== wanted.get(p))
      .map((p) => `changed: ${p}`),
  ];
}

/** Whether the daemon's folder holds what its own list says, and nothing else. */
export function manifestProblems(app: string): string[] {
  const folder = daemonFolder(app);
  const { files } = JSON.parse(readFileSync(join(folder, MANIFEST), 'utf8')) as {
    files: Record<string, string>;
  };
  return differences(
    folder,
    new Map(Object.entries(files)),
    filesIn(folder).filter((p) => p !== MANIFEST),
  );
}

/** What somebody else made: each such file of the daemon by its place in the app, and the file it is a copy of. */
export function partsOfOthers(from: Omit<Parts, 'dist'>): Map<string, string> {
  const beside = (name: string): string => join(from.server, '..', name);
  return new Map([
    ['xinud', from.runtime],
    [`embedder/${EMBEDDER_PROGRAM}`, from.server],
    ...EMBEDDER_LIBRARIES.map((name): [string, string] => [`embedder/${name}`, beside(name)]),
    [`embedder/${EMBEDDER_MODEL}`, from.model],
    ...Object.entries(from.licences).map(([name, file]): [string, string] => [`licences/${name}`, file]),
  ]);
}

/** Every file of the daemon by its place in the app, and the file it is a copy of. */
export const daemonParts = (from: Parts): Map<string, string> =>
  new Map([
    ...filesIn(from.dist)
      .filter((p) => p !== CLI)
      .map((p): [string, string] => [p, join(from.dist, p)]),
    ...partsOfOthers(from),
  ]);

/** What is wrong with an app that is built and not yet signed. Empty: every file is there, and it is the right one. */
export function contentsProblems(app: string, from: Parts): string[] {
  const daemon = daemonFolder(app);
  const inDaemon = 'Contents/Resources/daemon/';
  const wanted = new Map([...daemonParts(from)].map(([place, file]) => [place, sha256(file)]));
  const outside = filesIn(app).filter((p) => !p.startsWith(inDaemon));
  return [
    ...APP_FILES.filter((p) => !outside.includes(p)).map((p) => `missing: ${p}`),
    ...outside.filter((p) => !APP_FILES.includes(p)).map((p) => `not known: ${p}`),
    ...outside.filter((p) => !lstatSync(join(app, p)).isFile()).map((p) => `no plain file: ${p}`),
    ...differences(
      daemon,
      wanted,
      filesIn(daemon).filter((p) => p !== MANIFEST),
    ),
    ...manifestProblems(app).map((p) => `against the list of the daemon: ${p}`),
  ];
}
