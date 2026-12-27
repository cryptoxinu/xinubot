/**
 * What a Mac sees of both signed apps (lane L33, rule 19), written down for `release-evidence.ts`:
 *
 *   node evals/update/evidence-mac.ts <files of the release> <evidence> <tag> <commit>
 *
 * It opens both images for reading only, asks Apple's own programs, and starts the daemon of the signed app once on an empty
 * folder. It judges nothing. It ends with 1 when a piece could not be made, so that its job can be started once more.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { Shelf, UpdateMac } from '../../daemon/test/support/update-lab.ts';
import { isProgram } from '../../tools/src/client-app.ts';
import { parts } from '../../tools/src/host-app.ts';
import { daemonFolder, filesIn, partsOfOthers, sha256 } from '../../tools/src/host-contents.ts';
import { fileHits, textMatches } from '../../tools/src/leak-rules.ts';
import { ROOT, isMain } from '../../tools/src/lib.ts';
import { APPS, APP_NAMES, type App, ON_THE_RUNNER, STAND_INS } from './evidence-lists.ts';
import { type Fields, fieldsOf, textOf } from './evidence-record.ts';
import { IMAGES, aboutOf, writeAll } from './evidence-write.ts';

export interface Ran {
  status: number;
  out: string;
  err: string;
}
export type Run = (program: string, args: readonly string[], input?: string) => Ran;

const run: Run = (program, args, input = '') => {
  const ran = spawnSync(program, args, { encoding: 'utf8', input, maxBuffer: 256 * 1024 * 1024 });
  if (ran.error !== undefined || ran.status === null) throw new Error('a program of this Mac did not run');
  return { status: ran.status, out: ran.stdout, err: ran.stderr };
};
/** For a program whose words are needed, and not how it ended. */
function saidBy({ status, out }: Ran): string {
  if (status !== 0) throw new Error('a program of this Mac had no answer');
  return out;
}

/** An image and the app in it, once it is open. */
export type Opened = Readonly<Record<App, { app: string; image: string }>>;
const perApp = (o: Opened, of: (at: { app: string; image: string }, app: App) => object): Fields =>
  Object.fromEntries(APPS.map((app) => [app, of(o[app], app)]));

const [CODESIGN, PLUTIL] = ['/usr/bin/codesign', '/usr/bin/plutil'];
const programsIn = (app: string): string[] => filesIn(app).filter((file) => isProgram(join(app, file)));
const perProgram = (app: string, of: (path: string) => object): Fields =>
  Object.fromEntries(programsIn(app).map((file) => [file, of(join(app, file))]));

function infoOf(ran: Run, app: string): Fields {
  const info = join(app, 'Contents/Info.plist');
  return fieldsOf(JSON.parse(saidBy(ran(PLUTIL, ['-convert', 'json', '-o', '-', info]))));
}

/** What `codesign -dvv` says of a program. It writes to the second output. */
export function signedAs(said: string): {
  identifier: string;
  team: string;
  timestamp: boolean;
  flags: string[];
} {
  const line = (name: string): string => new RegExp(`^${name}=(.*)$`, 'm').exec(said)?.[1] ?? '';
  const flags = /^CodeDirectory .*\bflags=0x[0-9a-f]+\(([^)]*)\)/m.exec(said)?.[1] ?? '';
  return {
    ...{ identifier: line('Identifier'), team: line('TeamIdentifier') },
    // Without Apple's time stamp it writes "Signed Time" in its place.
    timestamp: line('Timestamp') !== '',
    flags: flags.split(',').filter((flag) => flag !== '' && flag !== 'none'),
  };
}
function signatureOf(ran: Run, path: string): ReturnType<typeof signedAs> {
  const { status, err } = ran(CODESIGN, ['-dvv', path]);
  if (status !== 0) throw new Error('a program is not signed at all');
  return signedAs(err);
}

/** Signed with a Developer ID certificate of this team, and under this name: the words of `scripts/verify-release.sh`. */
const requirement = (team: string, id: string): string =>
  'anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists' +
  ' and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' +
  ` and certificate leaf[subject.OU] = "${team}" and identifier "${id}"`;

function rightsOf(ran: Run, path: string): Fields {
  const plist = saidBy(ran(CODESIGN, ['-d', '--entitlements', '-', '--xml', path]));
  if (plist.trim() === '') return {};
  return fieldsOf(JSON.parse(saidBy(ran(PLUTIL, ['-convert', 'json', '-o', '-', '-'], plist))));
}

const isBinary = (content: Buffer): boolean => content.includes(0);
/** What can be read in a file. In a program these are its words, one below the other. */
const wordsIn = (content: Buffer): string[] =>
  isBinary(content)
    ? (content.toString('latin1').match(/[\x20-\x7e]{6,}/g) ?? [])
    : content.toString('utf8').split(/\r\n|\n|\r/);

/** Bytes that the compiler writes into a program can read like an account: a letter, one pair of digits four times, a letter. */
const isOfTheCompiler = (content: Buffer, rule: string, value: string): boolean =>
  rule === 'account-id' && isBinary(content) && /^[A-Z](\d\d)\1{3}[A-Z]$/.test(value);

/** Every value that the rules hit, with its rule. */
function hitsIn(content: Buffer): Map<string, string> {
  const hits = new Map<string, string>();
  for (const words of new Set(wordsIn(content)))
    for (const [rule, values] of textMatches(words))
      for (const value of values) if (!isOfTheCompiler(content, rule, value)) hits.set(value, rule);
  return hits;
}

/** What somebody else published. Its own words are no secret of ours. */
export interface Known {
  /** The file as its maker gave it, for one that the app has from elsewhere. */
  original: (file: string) => string | undefined;
  /** Those of the values that stand in the commit or in a package that is installed from the lock file. */
  published: (values: readonly string[]) => ReadonlySet<string>;
}

/**
 * How a value stands in the source of a bundle. The bundler puts a number behind a name that two files have, so the field
 * of an `args`, which is code, becomes that of an `args2`.
 */
const asWritten = (file: string, value: string): string =>
  file.endsWith('.mjs') ? value.replace(/^([A-Za-z_$][\w$]*?)\d+(?=\.\w+$)/, '$1') : value;

/** The rule and the file of each finding, and never the value. */
export function privateIn(
  app: string,
  own: readonly string[],
  known: Known,
): { rule: string; file: string }[] {
  const found: { rule: string; file: string; value?: string }[] = [];
  for (const file of filesIn(app)) {
    const isProfile = file === 'Contents/embedded.provisionprofile';
    if (!isProfile) found.push(...fileHits(file).map((rule) => ({ rule, file })));
    for (const rule of textMatches(file).keys()) found.push({ rule, file });
    const original = known.original(file);
    if (original !== undefined && sha256(original) === sha256(join(app, file))) continue;
    const theirs = original === undefined ? new Map<string, string>() : hitsIn(readFileSync(original));
    for (const [value, rule] of hitsIn(readFileSync(join(app, file))))
      if (!theirs.has(value) && !ON_THE_RUNNER.test(value) && !own.some((name) => value.includes(name)))
        found.push({ rule, file, value });
  }
  const formsOf = ({ file, value }: { file: string; value?: string }): string[] =>
    value === undefined ? [] : [value, asWritten(file, value)];
  const values = [...new Set(found.flatMap(formsOf))];
  const published = values.length === 0 ? new Set<string>() : known.published(values);
  return found
    .filter((one) => !formsOf(one).some((form) => published.has(form)))
    .map(({ rule, file }) => ({ rule, file }));
}

async function knownHere(): Promise<Known> {
  const originals = partsOfOthers(await parts());
  const inDaemon = 'Contents/Resources/daemon/';
  return {
    original: (file) => (file.startsWith(inDaemon) ? originals.get(file.slice(inDaemon.length)) : undefined),
    published(values) {
      const asked = values.flatMap((value) => ['-e', value]);
      const said = [
        run('/usr/bin/git', ['-C', ROOT, 'grep', '-h', '-o', '-a', '-F', ...asked, 'HEAD']),
        run('/usr/bin/grep', ['-r', '-h', '-o', '-a', '-F', ...asked, join(ROOT, 'node_modules/.pnpm')]),
      ];
      // 1 only says that it found nothing.
      if (said.some(({ status }) => status > 1)) throw new Error('the published files could not be searched');
      return new Set(said.flatMap(({ out }) => out.split('\n')));
    },
  };
}

/** The daemon of the app makes a database out of nothing, and says which schema version it gave it. */
export async function schemaOf(app: string): Promise<number> {
  const clean: (() => unknown)[] = [];
  const t = { after: (fn: () => unknown) => void clean.push(fn) } as unknown as TestContext;
  try {
    const mac = new UpdateMac(t, await Shelf.open(t), { release: true, linked: true });
    const daemon = daemonFolder(app);
    mac.placed = {
      ...{ version: textOf(infoOf(run, app)['CFBundleShortVersionString']) },
      ...{ main: join(daemon, 'xinud.mjs'), program: join(daemon, 'xinud') },
    };
    await mac.up();
    await mac.down();
    const [version] = mac.rows("SELECT value FROM meta WHERE key = 'schema_version'");
    return Number(version);
  } finally {
    for (const fn of clean.reverse()) await fn();
  }
}

export interface Asked {
  ran?: Run;
  known?: () => Promise<Known>;
  schema?: (app: string) => Promise<number>;
}
/** One maker for each requirement that only a Mac can look at. */
export function makersOf(at: Opened, o: Asked = {}): Record<string, () => Fields | Promise<Fields>> {
  const ran = o.ran ?? run;
  const ends = (program: string, ...args: string[]): number => ran(program, args).status;
  const idOf = (app: string): string => textOf(infoOf(ran, app)['CFBundleIdentifier']);
  const team = (): string => textOf(infoOf(ran, at.host.app)['XinuTeam']);
  const looked = (look: (path: string) => number): Fields => ({
    apps: perApp(at, ({ app, image }) => ({ app: look(app), image: look(image) })),
  });
  return {
    signature: () => ({
      apps: perApp(at, ({ app }) => ({
        valid: ends(CODESIGN, '--verify', '--strict', '--deep', app),
        developerId: ends(CODESIGN, '--verify', `-R=${requirement(team(), idOf(app))}`, app),
        programs: perProgram(app, (path) => {
          const { identifier, team: signer, timestamp } = signatureOf(ran, path);
          return { identifier, team: signer, timestamp };
        }),
      })),
    }),
    'hardened-runtime': () => ({
      apps: perApp(at, ({ app }) => ({
        programs: perProgram(app, (path) => ({ flags: signatureOf(ran, path).flags })),
      })),
    }),
    notarisation: () =>
      looked((path) => ends(CODESIGN, '--verify', '--check-notarization', '-R=notarized', path)),
    ticket: () => looked((path) => ends('/usr/bin/xcrun', 'stapler', 'validate', path)),
    entitlements: () => ({
      team: team(),
      apps: perApp(at, ({ app }) => ({ programs: perProgram(app, (path) => rightsOf(ran, path)) })),
    }),
    'permission-texts': () => ({
      apps: perApp(at, ({ app }) => ({
        texts: Object.fromEntries(
          Object.entries(infoOf(ran, app)).filter(([key]) => key.endsWith('UsageDescription')),
        ),
      })),
    }),
    'stand-ins': () => ({
      apps: perApp(at, ({ app }) => {
        const files = filesIn(app);
        const found = Object.fromEntries(
          Object.values(STAND_INS)
            .flat()
            .map((word) => [word, 0]),
        );
        for (const file of files) {
          const content = readFileSync(join(app, file));
          for (const word of Object.keys(found))
            if (content.includes(word)) found[word] = (found[word] ?? 0) + 1;
        }
        return { files, found };
      }),
    }),
    'schema-version': async () => ({ schemaVersion: await (o.schema ?? schemaOf)(at.host.app) }),
    leaks: async () => {
      const known = await (o.known ?? knownHere)();
      const own = [team(), idOf(at.host.app).replace(/\.host$/, '')];
      return {
        apps: perApp(at, ({ app }, which) => {
          const found = privateIn(app, own, known);
          for (const { rule, file } of found) console.error(`${APP_NAMES[which]}: ${rule} in ${file}`);
          return { files: filesIn(app), findings: found.length };
        }),
      };
    },
  };
}

if (isMain(import.meta.url)) {
  const usage = 'usage: evidence-mac.ts <files of the release> <evidence> <tag> <commit>';
  const { about, more } = aboutOf(process.argv.slice(2), usage);
  if (more.length > 0) throw new Error(usage);
  const scratch = mkdtempSync(join(tmpdir(), 'xinu-evidence-'));
  const mounted: string[] = [];
  try {
    const open = (app: App): { app: string; image: string } => {
      const [image, mount] = [join(about.release, IMAGES[app]), join(scratch, app)];
      mkdirSync(mount);
      saidBy(
        run('/usr/bin/hdiutil', [
          ...['attach', '-quiet', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount, image],
        ]),
      );
      mounted.push(mount);
      return { app: join(mount, `${APP_NAMES[app]}.app`), image };
    };
    const missing = await writeAll(about, makersOf({ host: open('host'), client: open('client') }));
    if (missing.length > 0) process.exitCode = 1;
  } finally {
    const isShut = mounted.map(
      (mount) => run('/usr/bin/hdiutil', ['detach', '-quiet', '-force', mount]).status === 0,
    );
    // A folder that is still an image is left alone.
    if (isShut.every(Boolean)) rmSync(scratch, { recursive: true, force: true });
  }
}
