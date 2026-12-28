import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { ROOT } from '../../../tools/src/lib.ts';
import { checkLicences } from '../../../tools/src/licences.ts';
import { ROUNDS } from '../../../tools/src/owner-setup/finish.ts';
import { type Ask, gatesSeen, logSeen, logsSeen } from '../../update/evidence-asked.ts';
import { dependencyList } from '../../update/evidence-list.ts';
import {
  APPS,
  APP_NAMES,
  type App,
  BUILDS,
  PLACES,
  PROGRAMS,
  STAND_INS,
  TRIES,
} from '../../update/evidence-lists.ts';
import { type Known, type Run, makersOf, privateIn, signedAs } from '../../update/evidence-mac.ts';
import { ourTree, swiftParts } from '../../update/evidence-tree.ts';
import { aboutOf, writeAll } from '../../update/evidence-write.ts';
import { LOGS, PREFIX, TEAM, stepsOf } from './evidence-fixture.ts';

const MACHO = Buffer.from('cffaedfe', 'hex');
const COMMIT = 'c0'.repeat(20);
const scratch = (t: TestContext): string => {
  const dir = mkdtempSync(join(tmpdir(), 'xinu-makers-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const put = (file: string, content: string | Buffer): void => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
};
/** Both apps with a file for each of their programs, and nothing that a Mac has to understand. */
function apps(t: TestContext): Record<App, { app: string; image: string }> {
  const root = scratch(t);
  const of = (app: App): { app: string; image: string } => {
    const at = join(root, `${APP_NAMES[app]}.app`);
    for (const path of Object.keys(PROGRAMS[app]))
      put(join(at, path), Buffer.concat([MACHO, Buffer.alloc(9)]));
    put(join(at, 'Contents/Info.plist'), app);
    put(join(root, `${app}.dmg`), app);
    return { app: at, image: join(root, `${app}.dmg`) };
  };
  return { host: of('host'), client: of('client') };
}
const nothing = (): Promise<Known> =>
  Promise.resolve({ original: () => undefined, published: () => new Set<string>() });

/** What `codesign -dvv` wrote about a program of a release, with other names. */
const SIGNED = `Executable=/x/xinu-vm
Identifier=${PREFIX}.vm
Format=Mach-O thin (arm64)
CodeDirectory v=20500 size=1234 flags=0x10000(runtime) hashes=30+7 location=embedded
Signature size=9000
Authority=Developer ID Application: Example (${TEAM})
Timestamp=10 Jan 2027 at 09:00:00
Info.plist=not bound
TeamIdentifier=${TEAM}
Sealed Resources=none
`;

test('evidence_mac: the words of codesign are read as they are', () => {
  assert.deepEqual(signedAs(SIGNED), {
    ...{ identifier: `${PREFIX}.vm`, team: TEAM, timestamp: true, flags: ['runtime'] },
  });
  const trial = SIGNED.replace('0x10000(runtime)', '0x10002(adhoc,runtime)').replace(
    'Timestamp=',
    'Signed Time=',
  );
  assert.deepEqual([signedAs(trial).timestamp, signedAs(trial).flags], [false, ['adhoc', 'runtime']]);
  assert.deepEqual(signedAs(SIGNED.replace('0x10000(runtime)', '0x0(none)')).flags, []);
});

test('evidence_mac: each piece says what was seen, and one bad answer is not lost', async (t) => {
  const at = apps(t);
  let bad: string | undefined;
  const asked: string[] = [];
  const ran: Run = (program, args) => {
    const line = [program, ...args].join(' ');
    asked.push(line);
    if (bad !== undefined && line.includes(bad)) return { status: 3, out: '', err: '' };
    if (line.includes('-convert json') && line.endsWith('Info.plist')) {
      const app = line.includes('Host.app') ? 'host' : 'client';
      const info = {
        CFBundleIdentifier: `${PREFIX}.${app}`,
        XinuTeam: TEAM,
        NSContactsUsageDescription: 'Why.',
      };
      return { status: 0, out: JSON.stringify(info), err: '' };
    }
    if (line.includes('-convert json')) return { status: 0, out: '{"a.right":true}', err: '' };
    if (line.includes('--entitlements'))
      return { status: 0, out: line.endsWith('xinu-vm') ? '<plist/>' : '', err: '' };
    return { status: 0, out: '', err: line.includes('-dvv') ? SIGNED : '' };
  };
  const made = makersOf(at, { ran, known: nothing, schema: () => Promise.resolve(41) });
  const seen = async (id: string): Promise<Record<string, unknown>> =>
    JSON.parse(JSON.stringify(await made[id]?.())) as Record<string, unknown>;
  const perApp = (v: unknown): unknown => ({ apps: { host: v, client: v } });

  assert.deepEqual(await seen('notarisation'), perApp({ app: 0, image: 0 }));
  assert.deepEqual(await seen('ticket'), perApp({ app: 0, image: 0 }));
  bad = `validate ${at.client.image}`;
  assert.deepEqual(await seen('ticket'), {
    apps: { host: { app: 0, image: 0 }, client: { app: 0, image: 3 } },
  });
  bad = undefined;
  assert.deepEqual(await seen('permission-texts'), perApp({ texts: { NSContactsUsageDescription: 'Why.' } }));
  assert.deepEqual(await seen('schema-version'), { schemaVersion: 41 });

  const signature = (await seen('signature'))['apps'] as Record<App, { programs: object; valid: number }>;
  for (const app of ['host', 'client'] as const)
    assert.deepEqual(Object.keys(signature[app].programs).sort(), Object.keys(PROGRAMS[app]).sort());
  assert.ok(asked.some((l) => l.includes(`subject.OU] = "${TEAM}" and identifier "${PREFIX}.host"`)));
  const rights = (await seen('entitlements'))['apps'] as Record<App, { programs: Record<string, object> }>;
  assert.deepEqual(rights.host.programs['Contents/MacOS/xinu-vm'], { 'a.right': true });
  assert.deepEqual(rights.host.programs['Contents/MacOS/xinu-link'], {});

  // The same words that a release is signed with are asked of it here.
  const script = readFileSync(join(ROOT, 'scripts/verify-release.sh'), 'utf8');
  for (const words of ['certificate 1[field.1.2.840.113635.100.6.2.6]', '--check-notarization -R=notarized'])
    assert.ok(script.includes(words) && asked.some((l) => l.includes(words)), words);
});

test('evidence_mac: every file is searched, and what is only for tests or private is counted', async (t) => {
  const at = apps(t);
  const known: Known = {
    original: () => undefined,
    published: (values) => new Set(values.filter((v) => v.includes('kept'))),
  };
  const made = makersOf(at, {
    ran: () => ({
      status: 0,
      out: '{"XinuTeam":"ABCDE12345","CFBundleIdentifier":"org.example.host"}',
      err: '',
    }),
    known: () => Promise.resolve(known),
  });
  interface Read {
    apps: Record<App, { files: string[]; findings: number; found: Record<string, number> }>;
  }
  const seen = async (id: string): Promise<Read['apps']> => ((await made[id]?.()) as unknown as Read).apps;
  const [word = ''] = STAND_INS['scripted data'];
  assert.equal((await seen('stand-ins')).host.found[word], 0);
  assert.equal((await seen('leaks')).host.findings, 0);

  // Put together here, so that the check of this repository finds no address in it.
  const [address, published] = ['somebody', 'kept'].map((name) => [name, 'real-name.org'].join('@'));
  const program = join(at.host.app, 'Contents/MacOS/xinu-vm');
  writeFileSync(
    program,
    Buffer.concat([MACHO, Buffer.from(`\0${address ?? ''}\0${published ?? ''}\0${word}\0`)]),
  );
  put(join(at.host.app, 'Contents/Resources/one.db'), 'a database');
  const [words, leaks] = [await seen('stand-ins'), await seen('leaks')];
  assert.deepEqual([words.host.found[word], words.client.found[word]], [1, 0]);
  assert.ok(words.host.files.includes('Contents/Resources/one.db'));
  assert.deepEqual(leaks.host.files, words.host.files);
  assert.deepEqual([leaks.host.findings, leaks.client.findings], [2, 0]);
  const found = privateIn(at.host.app, [TEAM], known);
  assert.deepEqual(found, [
    { rule: 'email', file: 'Contents/MacOS/xinu-vm' },
    { rule: 'database-file', file: 'Contents/Resources/one.db' },
  ]);
  // The linker writes the scratch folder of the runner into each program, and the bundler numbers a name that it has twice.
  // Another folder and another name stay a finding.
  const bundle = join(at.host.app, 'Contents/Resources/daemon/xinud.mjs');
  const field = (name: string): string => [name, 'local'].join('.');
  const code: Known = { ...known, published: () => new Set([field('args')]) };
  const more = (): unknown[] =>
    privateIn(at.host.app, [TEAM], code).filter(({ file }) => file !== 'Contents/Resources/one.db');
  writeFileSync(
    program,
    Buffer.concat([MACHO, Buffer.from(`\0/var/folders/5n/${'x1'.repeat(14)}/T/one.o\0`)]),
  );
  put(bundle, `if (${field('args2')}) go();`);
  assert.deepEqual(more(), []);
  writeFileSync(
    program,
    Buffer.concat([
      MACHO,
      Buffer.from(`\0${['', 'Users', 'somebody', 'one.o'].join('/')}\0${field('args2')}\0`),
    ]),
  );
  put(bundle, `const at = '${field('studio2')}';`);
  assert.deepEqual(more(), [
    { rule: 'home-path', file: 'Contents/MacOS/xinu-vm' },
    { rule: 'private-host', file: 'Contents/MacOS/xinu-vm' },
    { rule: 'private-host', file: 'Contents/Resources/daemon/xinud.mjs' },
  ]);
  // Bytes of the compiler that read like an account are none, but they are one in a text, and so is any other in a program.
  const [bytes, account] = ['04040404', '04040405'].map((digits) => `D${digits}H`);
  writeFileSync(program, Buffer.concat([MACHO, Buffer.from(`\0${bytes ?? ''}\0`)]));
  put(bundle, '');
  assert.deepEqual(more(), []);
  writeFileSync(program, Buffer.concat([MACHO, Buffer.from(`\0${account ?? ''}\0`)]));
  put(bundle, bytes ?? '');
  assert.deepEqual(more(), [
    { rule: 'account-id', file: 'Contents/MacOS/xinu-vm' },
    { rule: 'account-id', file: 'Contents/Resources/daemon/xinud.mjs' },
  ]);
  writeFileSync(program, Buffer.concat([MACHO, Buffer.from(`\0${address ?? ''}\0`)]));
  rmSync(bundle);
  // What its maker published is no secret of ours, and the name of the builder stands in every signature.
  assert.equal(privateIn(at.host.app, ['real-name.org'], known).length, 1);
});

const STAMP = '2027-01-10T09:00:00.0000000Z ';
const logOf = (steps: readonly string[], ...more: string[]): string =>
  [...steps.flatMap((s) => [`##[group]Run ${s}`, 'some words', '##[endgroup]']), ...more]
    .map((l) => `${STAMP}${l}`)
    .join('\n');
const END = 'Cleaning up orphan processes';

test('evidence_asked: a log says which steps it has, whether it is whole, and how much is private', () => {
  const whole = logOf(['actions/checkout@abc', 'pnpm test'], END);
  assert.deepEqual(logSeen(`\ufeff${whole}`), {
    steps: ['actions/checkout@abc', 'pnpm test'],
    ended: true,
    findings: 0,
  });
  assert.equal(logSeen(logOf(['pnpm test']))['ended'], false);
  // A program that writes the last words of the runner does not end the log.
  assert.equal(logSeen(`${logOf(['one'], END)}\n${logOf(['two'])}`)['ended'], false);
  const address = ['somebody', 'real-name.org'].join('@');
  assert.equal(logSeen(logOf(['one'], `mail to ${address}`, END))['findings'], 1);
  assert.equal(logSeen(logOf(['one'], `/var/folders/ab/${'c'.repeat(30)}/T/x`, END))['findings'], 0);
});

test('evidence_asked: the gates and the logs are those that GitHub names, and a job that is missing is an error', async () => {
  const flow = readFileSync(join(ROOT, '.github/workflows/release-mac.yml'), 'utf8');
  const jobs = LOGS.map((name, id) => ({ id, name, conclusion: 'success' }));
  const asked: string[] = [];
  const ask =
    (there: readonly object[]): Ask =>
    (path) => {
      asked.push(path);
      const id = /^actions\/jobs\/(\d+)\/logs$/.exec(path)?.[1];
      if (id !== undefined) return Promise.resolve(logOf(stepsOf(flow, LOGS[Number(id)] ?? ''), END));
      if (path.startsWith('actions/runs/77/')) return Promise.resolve(JSON.stringify({ jobs: there }));
      const one = {
        name: 'ci',
        head_sha: COMMIT,
        status: 'completed',
        conclusion: 'success',
        started_at: null,
      };
      return Promise.resolve(
        JSON.stringify({ check_runs: [{ ...one, app: { slug: 'x', id: 1 }, output: {} }] }),
      );
    };
  const { logs } = (await logsSeen(ask(jobs), '77', LOGS)) as { logs: Record<string, object> };
  assert.deepEqual(Object.keys(logs), [...LOGS]);
  assert.deepEqual(logs['host_app'], { steps: stepsOf(flow, 'host_app'), ended: true, findings: 0 });
  await assert.rejects(logsSeen(ask(jobs.slice(1)), '77', LOGS), /the run has no job host_app_build/);

  const { checks } = (await gatesSeen(ask([]), COMMIT)) as { checks: Record<string, object[]> };
  assert.deepEqual(checks['ci'], [
    ...[
      {
        name: 'ci',
        head_sha: COMMIT,
        status: 'completed',
        conclusion: 'success',
        started_at: null,
        app: { slug: 'x' },
      },
    ],
  ]);
  assert.ok(asked.includes(`commits/${COMMIT}/check-runs?check_name=mac&per_page=100`));
});

test('evidence_write: each piece has its head, and one that cannot be made leaves the others', async (t) => {
  const root = scratch(t);
  for (const name of ['Xinu-Host.dmg', 'Xinu-Bot.dmg']) put(join(root, 'out', name), name);
  const said: string[] = [];
  t.mock.method(console, 'error', (line: string) => said.push(line));
  t.mock.method(console, 'log', () => undefined);
  const { about } = aboutOf([join(root, 'out'), join(root, 'evidence'), 'mac-v1.2.0', COMMIT], 'usage');
  const missing = await writeAll(about, {
    one: () => ({ seen: 1 }),
    two: () => Promise.reject(new Error(`no ${join(root, 'x')} here\nand more`)),
  });
  assert.deepEqual([missing, readdirSync(join(root, 'evidence'))], [['two'], ['one.json']]);
  const one = JSON.parse(readFileSync(join(root, 'evidence/one.json'), 'utf8')) as Record<string, unknown>;
  assert.deepEqual([one['v'], one['tag'], one['commit'], one['seen']], [1, 'mac-v1.2.0', COMMIT, 1]);
  // The log is public, so it names no folder.
  assert.deepEqual(said, ['NOT MADE  two: no … here']);
  for (const args of [[], ['a', 'b', 'main', COMMIT], ['a', 'b', 'mac-v1.2.0', 'HEAD']])
    assert.throws(() => aboutOf(args, 'usage'), /^Error: usage$/);
});

test('evidence_list: it names every package and part of this commit, each with a licence that is allowed', () => {
  const { packages } = dependencyList(ourTree);
  const keys = new Set(packages.map((p) => `${p.name}@${p.version}`));
  assert.equal(keys.size, packages.length);
  for (const { name, version } of [...ourTree.packages(), ...ourTree.parts()])
    assert.ok(keys.has(`${name}@${version}`), name);
  const today = new Date().toISOString().slice(0, 10);
  assert.deepEqual(checkLicences(packages, ourTree.licenceExceptions(), today), []);
});

test('evidence_list: a part of others has its source and digest, and one that no lock file has is an error', (t) => {
  for (const { name, source, digest } of ourTree.parts()) {
    assert.match(source, /^https:\/\//, name);
    assert.match(digest, /^[0-9a-f]{40}([0-9a-f]{24})?$/, name);
  }
  const root = scratch(t);
  const url = 'https://example.com/one.git';
  const manifest = (...lines: string[]): void =>
    put(
      join(root, 'apps/a/Package.swift'),
      ['// .package(url: "https://example.com/not")', ...lines].join('\n'),
    );
  const wrong = (words: RegExp): void => assert.throws(() => swiftParts(root), words);
  manifest(`.package(url: "${url}", exact: "1.0.0"),`);
  wrong(/no Swift package is locked/);
  const pin = { identity: 'one', location: url, state: { version: '1.0.0', revision: 'c1' } };
  put(join(root, 'apps/a/Package.resolved'), JSON.stringify({ pins: [pin] }));
  assert.deepEqual(swiftParts(root), [{ name: 'one', version: '1.0.0', source: url, digest: 'c1' }]);
  manifest('.package(name: "two", url: "https://example.com/two.git", exact: "1.0.0"),');
  wrong(/named and not locked/);
  manifest('.binaryTarget(name: "Two", url: "https://example.com/two.zip", checksum: "d2"),');
  wrong(/an archive that no list names/);
});

test('evidence_list: a Swift dependency needs a literal source even beside a locked one', (t) => {
  const root = scratch(t);
  const url = 'https://example.com/one.git';
  const pin = { identity: 'one', location: url, state: { version: '1.0.0', revision: 'c1' } };
  put(join(root, 'apps/a/Package.resolved'), JSON.stringify({ pins: [pin] }));
  const sources = [
    'url: dependencyURL',
    'name: "two", url : makeURL()',
    'id: packageID',
    `url: "${url}" + suffix`,
  ];
  for (const source of sources) {
    put(
      join(root, 'apps/a/Package.swift'),
      `.package(url: "${url}", exact: "1.0.0"),\n.package(\n  ${source}, exact: "1.0.0"),`,
    );
    assert.throws(() => swiftParts(root), /literal/, source);
  }
});

test('evidence_list: an interpolated Swift URL cannot hide a dependency after its quotes', (t) => {
  const root = scratch(t);
  const pin = {
    identity: 'one',
    location: 'https://example.com/one.git',
    state: { version: '1.0.0', revision: 'c1' },
  };
  put(join(root, 'apps/a/Package.resolved'), JSON.stringify({ pins: [pin] }));
  for (const url of [
    '"\\(mirror ?? "https://example.org")/a.git"',
    '#"\\#(mirror ?? "https://example.org")/a.git"#',
    '"""\n\\(mirror ?? "https://example.org")/a.git\n"""',
  ]) {
    put(
      join(root, 'apps/a/Package.swift'),
      `let deps: [Package.Dependency] = [${url}].map { .package /* source */ (url: $0, from: "1.0.0") }`,
    );
    assert.throws(() => swiftParts(root), /literal/, url);
  }
  put(
    join(root, 'apps/a/Package.swift'),
    `let text = "\\\\(literal)" // "\\(mirror ?? "https://example.org")"\n` +
      `.package(url: "${pin.location}", from: "1.0.0")`,
  );
  assert.equal(swiftParts(root).length, 1);
});

test('evidence_list: Swift comments cannot hide a source beside a locked one', (t) => {
  const root = scratch(t);
  const url = 'https://example.com/one.git';
  const pin = { identity: 'one', location: url, state: { version: '1.0.0', revision: 'c1' } };
  put(join(root, 'apps/a/Package.resolved'), JSON.stringify({ pins: [pin] }));
  const manifest = (call: string): void =>
    put(join(root, 'apps/a/Package.swift'), `.package(url: "${url}", exact: "1.0.0"), ${call}`);
  for (const comment of ['/* source */', '// source\n', '/* outer /* inner */ end */']) {
    manifest(`.package ${comment} (url: dependencyURL, exact: "1.0.0")`);
    assert.throws(() => swiftParts(root), /literal/, comment);
  }
  manifest('.package /* source */ (url: "https://example.com/two.git", exact: "1.0.0")');
  assert.throws(() => swiftParts(root), /named and not locked/);
  manifest(`.package /* source */ (url: /* lock */ "${url}", exact: "1.0.0") // .package(url: other)`);
  assert.equal(swiftParts(root).length, 1);
  manifest('/* .package(url: other) /* nested */ .binaryTarget() */');
  assert.equal(swiftParts(root).length, 1);
});

test('evidence_list: the sheet of the owner has the words that the check asks for', () => {
  assert.deepEqual(ROUNDS, { apps: APPS, places: PLACES, builds: BUILDS, tries: TRIES });
});
