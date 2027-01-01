import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { parse } from 'yaml';
import { ROOT } from '../../src/lib.ts';
import { checkWorkflow } from '../../src/workflows.ts';
import { cleanEnv, scratchDir, scratchRepo } from '../helpers.ts';

const FILE = '.github/workflows/testflight.yml';
interface Step {
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  env?: Record<string, string>;
}
interface Flow {
  on: Record<string, unknown>;
  jobs: Record<string, { if?: string; environment?: string; steps: Step[] }>;
}
const source = readFileSync(join(ROOT, FILE), 'utf8');
const flow = parse(source) as Flow;

test('it is started by hand on main, in its environment, and keeps every rule for workflows', () => {
  assert.deepEqual(Object.keys(flow.on), ['workflow_dispatch']);
  assert.deepEqual(checkWorkflow(FILE, source), []);
  for (const [id, job] of Object.entries(flow.jobs)) {
    assert.equal(job.if, "github.ref == 'refs/heads/main'", id);
    const text = JSON.stringify(job.steps);
    if (text.includes('secrets.')) assert.equal(job.environment, 'testflight', id);
    assert.ok(!/actions\/cache/.test(text), `${id} takes nothing from a cache`);
  }
});

test('no job installs a package, and the keychain always goes', () => {
  const all = Object.values(flow.jobs).flatMap((job) => job.steps);
  assert.ok(!all.some((s) => /pnpm|npm |npx|corepack/.test(`${s.uses ?? ''}${s.run ?? ''}`)));
  // An action of this repository could install some, unseen from here.
  assert.deepEqual(
    all.filter((s) => s.uses?.startsWith('.')),
    [],
  );
  // So what writes the project may use what lies beside it and Node, and nothing else.
  const seen = new Set<string>();
  const from = (name: string): void => {
    if (seen.has(name)) return;
    seen.add(name);
    const text = readFileSync(join(ROOT, 'tools/src', name), 'utf8');
    for (const [, path = ''] of text.matchAll(/(?:from|import\(?) ?'([^']+)'/g))
      if (!path.startsWith('node:')) {
        assert.match(path, /^\.\/[a-z-]+\.ts$/, name);
        from(path.slice(2));
      }
  };
  for (const name of ['fetch-tools.ts', 'xcode-generate.ts']) from(name);
  assert.ok(seen.has('lib.ts'));
  const steps = flow.jobs['upload']?.steps ?? [];
  assert.ok(!steps.some((s) => /setup/.test(s.uses ?? '')));
  const last = steps.at(-1);
  assert.equal(last?.if, 'always()');
  assert.match(last?.run ?? '', /security delete-keychain/);
  assert.match(last?.run ?? '', /rm -rf "\$work"/);
  // Once the certificate is there, nothing is fetched but what Xcode itself needs.
  const keychain = steps.findIndex((s) => s.name === 'Keychain');
  const fetched = steps.slice(keychain + 1).flatMap((s) => (s.uses === undefined ? [] : [s.uses]));
  assert.deepEqual(
    fetched.map((u) => u.split('@')[0]),
    ['actions/attest-build-provenance'],
  );
});

test('what the job before made comes in as the project and nothing else', (t) => {
  assert.ok(
    flow.jobs['upload']?.steps.some((s) =>
      /take-project\.sh "\$RUNNER_TEMP\/in\/project\.tar"/.test(s.run ?? ''),
    ),
  );
  const tool = 'apps/ios/Tools/take-project.sh';
  const list = 'apps/ios/Tools/project-lines.txt';
  const settings = 'apps/ios/Config/Identity.xcconfig';
  const project = 'apps/ios/XinuPhone.xcodeproj/project.pbxproj';
  const scheme = 'apps/ios/XinuPhone.xcodeproj/xcshareddata/xcschemes/XinuPhone.xcscheme';
  const FIRST = '// !$*UTF8*$!\n';
  const XML = '<?xml version="1.0" encoding="UTF-8"?>\n';
  // How the tar of a Mac lists a hard link. The one of Linux says it in the first letter.
  const asOnMac = scratchDir(t);
  writeFileSync(
    join(asOnMac, 'tar'),
    '#!/bin/sh\nPATH=${PATH#*:}\ncase "$1" in -tvf) tar "$@" | sed "s/^h/-/" ;; *) exec tar "$@" ;; esac\n',
    { mode: 0o755 },
  );
  const env = cleanEnv({ PATH: `${asOnMac}${delimiter}${process.env['PATH'] ?? ''}` });
  const takes = (makes: (dir: string, write: (path: string, text: string) => void) => string[]) => {
    const { dir, git, write, commit } = scratchRepo(t);
    for (const path of [tool, list]) write(path, readFileSync(join(ROOT, path), 'utf8'));
    chmodSync(join(dir, tool), 0o755);
    for (const path of [settings, 'apps/ios/Tools/archive.sh']) write(path, 'ours');
    commit('ours');
    const made = scratchDir(t);
    const put = (path: string, text: string): void => {
      mkdirSync(join(made, path, '..'), { recursive: true });
      writeFileSync(join(made, path), text);
    };
    put(project, `${FIRST}{\n}\n`);
    put(settings, 'ours');
    const tar = join(scratchDir(t), 'project.tar');
    const packed = spawnSync('tar', ['-cPf', tar, ...makes(made, put)], { cwd: made, encoding: 'utf8' });
    assert.equal(packed.status, 0, packed.stderr);
    const done = spawnSync(join(dir, tool), [tar], { encoding: 'utf8', env });
    return { ...done, dir, changed: git('status', '--short') };
  };
  const both = ['apps/ios/XinuPhone.xcodeproj', 'apps/ios/Config'];
  // Every line of the list, as Xcode's files have it.
  const ID = '0123456789ABCDEF01234567';
  const known = readFileSync(join(ROOT, list), 'utf8')
    .split('\n')
    .filter((l) => l !== '' && !l.startsWith('#'))
    .map((l) => `\t\t${l}`.replaceAll(/\bID\b(?!")/g, `${ID} /* Some+file.swift in Sources */`))
    .map((l) =>
      l
        .replace(/\bID"/, `${ID}"`)
        .replace('NAME.swift', '"Some+file.swift"')
        .replace('path = FOLDER;', 'path = App;'),
    );
  const well = takes((_, put) => {
    put(project, `${FIRST}\n${known.join('\n')}\n`);
    for (const name of ['XinuPhone', 'XinuNotices', 'XinuShare', 'XinuWidgets', 'XinuWatch']) {
      put(`apps/ios/Config/${name}-Info.plist`, `${XML}<dict>\n</dict>\n`);
      put(`apps/ios/Config/${name}.entitlements`, `${XML}<dict>\n</dict>\n`);
    }
    put('apps/ios/XinuPhone.xcodeproj/project.xcworkspace/contents.xcworkspacedata', XML);
    put(scheme, `${XML}   <Scheme\n`);
    return both;
  });
  assert.equal(well.status, 0, well.stderr);
  assert.match(readFileSync(join(well.dir, project), 'utf8'), /wrapper\.application/);
  assert.ok(existsSync(join(well.dir, 'apps/ios/Config/XinuPhone-Info.plist')));

  const other = /^error: the project holds a file that it does not have$/m;
  const refused: [RegExp, Parameters<typeof takes>[0]][] = [
    [
      other,
      (_, put) => {
        put('apps/ios/Tools/archive.sh', 'theirs');
        return [...both, 'apps/ios/Tools/archive.sh'];
      },
    ],
    [
      other,
      (_, put) => {
        put('apps/ios/Tools/archive.sh', 'theirs');
        return [...both, 'apps/ios/Config/../Tools/archive.sh'];
      },
    ],
    [other, (dir) => [...both, join(dir, project)]],
    ...[
      'Config/own/Package.swift',
      'Config/package.swift',
      'Config/Evil.swift',
      'Config/identity.xcconfig.swift',
      'XinuPhone.xcodeproj/xcshareddata/xcschemes/Other.xcscheme',
      'XinuPhone.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved',
    ].map((name): (typeof refused)[number] => [
      other,
      (_, put) => {
        put(`apps/ios/${name}`, 'theirs');
        return both;
      },
    ]),
    [
      /^error: the project holds a link$/m,
      (dir) => {
        symlinkSync('../Tools', join(dir, 'apps/ios/Config/XinuPhone.entitlements'));
        return both;
      },
    ],
    [
      /^error: the project holds a link$/m,
      (dir) => {
        linkSync(join(dir, project), join(dir, 'apps/ios/Config/XinuPhone.entitlements'));
        return both;
      },
    ],
    [
      /^error: the project holds a program$/m,
      (dir) => {
        chmodSync(join(dir, project), 0o755);
        return both;
      },
    ],
    ...[
      '{ isa = PBXShellScriptBuildPhase; shellScript = "true"; };',
      '{ isa = PBXBuildRule; script = "true"; };',
      'SWIFT_EXEC = "$(SRCROOT)/Config/swiftc";',
      '"CC" = clang;',
      '{ isa = XCRemoteSwiftPackageReference; repositoryURL = "https://example.org/x"; };',
      'OTHER_SWIFT_FLAGS = "-load-plugin-library x.dylib";',
      '"OTHER_LDFLAGS[sdk=iphoneos*]" = "-x";',
      'settings = {COMPILER_FLAGS = "-fplugin=x"; };',
      'SWIFT_LOAD_BINARY_MACROS = "x#X";',
      ...['C_COMPILER_LAUNCHER', 'AR', 'LEX', 'YACC'].map((name) => `${name} = "$(SRCROOT)/Config/x";`),
      // However it is spelled: Xcode asks for no "=" behind the name on the same line.
      'OTHER_SWIFT_FLAGS\t= "-x";',
      'OTHER_SWIFT_FLAGS /* ours */ = "-x";',
      'OTHER_SWIFT_FLAGS\n = "-x";',
      '<key>OTHER_SWIFT_FLAGS</key><string>-x</string>',
    ].map((line): (typeof refused)[number] => [
      /project\.pbxproj:2:.*\nerror: the project starts a program that main does not have$/m,
      (_, put) => {
        put(project, `${FIRST}${line}`);
        return both;
      },
    ]),
    [
      /xcscheme:2:.*\nerror: the project starts a program that main does not have$/m,
      (_, put) => {
        put(scheme, `${XML}<PreActions></PreActions>`);
        return both;
      },
    ],
    ...(
      [
        [project, `${XML}<plist></plist>`],
        [scheme, '<\0a\0>\0'],
      ] as const
    ).map(([path, text]): (typeof refused)[number] => [
      /^error: the project is written in another way$/m,
      (_, put) => {
        put(path, text);
        return both;
      },
    ]),
    // What is on no list of refused words is no line of ours either.
    ...(
      [
        [project, `${FIRST}{ isa = "PBXShell\\123criptBuildPhase"; };`],
        [project, `${FIRST}{ isa = "PBXShell\\U0053criptBuildPhase"; };`],
        [project, `${FIRST}{ isa = "PBXShell\\ScriptBuildPhase"; };`],
        ...[
          'lastKnownFileType = sourcecode.c.objc; path = XinuPhone.entitlements; sourceTree = "<group>";',
          'lastKnownFileType = sourcecode.swift; path = XinuPhone.entitlements; sourceTree = "<group>";',
          'lastKnownFileType = sourcecode.swift; path = ../in/more.swift; sourceTree = "<group>";',
          'lastKnownFileType = sourcecode.swift; path = more.swift; sourceTree = "<absolute>";',
          'lastKnownFileType = folder; name = Look; path = ../in/Look; sourceTree = SOURCE_ROOT;',
        ].map((of) => [project, `${FIRST}${ID} /* a */ = {isa = PBXFileReference; ${of} };`] as const),
        [project, `${FIRST}SOME_NEW_TOOL = "$(SRCROOT)/Config/x";`],
        [project, `${FIRST}path = ..;`],
        [project, `${FIRST}SKIP_INSTALL = YES; ANOTHER = 1;`],
        [scheme, `${XML}<Pre&#65;ctions></Pre&#65;ctions>`],
        [scheme, `${XML}<!DOCTYPE a [<!ENTITY b "x">]>`],
        [scheme, "<?xml version='1.0' encoding='UTF-7'?>+ADw-a"],
        [scheme, `<?xml version="1.0" encoding='UTF-7'?>\n<!-- encoding="UTF-8" -->\n<+AFA-reActions/>`],
        ['apps/ios/Config/XinuPhone.entitlements', 'int main(void) { return 0; }'],
      ] as const
    ).map(([path, text]): (typeof refused)[number] => [
      /:\d+: .*\nerror: the project has a line that .*project-lines\.txt does not$/m,
      (_, put) => {
        put(path, text);
        return both;
      },
    ]),
    [
      /^error: the project changes a file of the commit$/m,
      (_, put) => {
        put(settings, 'theirs');
        return both;
      },
    ],
  ];
  for (const [why, makes] of refused) {
    const no = takes(makes);
    assert.notEqual(no.status, 0);
    assert.match(no.stderr, why);
    assert.equal(readFileSync(join(no.dir, 'apps/ios/Tools/archive.sh'), 'utf8'), 'ours');
    if (why === other) assert.equal(no.changed, '');
  }
});

test('each setting of `project.yml`, `surfaces.yml` and `watch.yml` stands among the known lines, so that a new one is said on the day it comes', () => {
  interface Target {
    settings?: { base?: Record<string, unknown> };
    info?: { properties?: object };
    entitlements?: { properties?: object };
  }
  const read = (name: string) =>
    parse(readFileSync(join(ROOT, 'apps/ios', name), 'utf8')) as Target & {
      targets: Record<string, Target>;
      packages: Record<string, { path: string }>;
    };
  const [spec, surfaces, watch] = [read('project.yml'), read('surfaces.yml'), read('watch.yml')];
  const known = new Set(readFileSync(join(ROOT, 'apps/ios/Tools/project-lines.txt'), 'utf8').split('\n'));
  const parts: Target[] = [spec, ...[spec, surfaces, watch].flatMap((s) => Object.values(s.targets))];
  const missing: string[] = [];
  for (const [name, value] of parts.flatMap((p) => Object.entries(p.settings?.base ?? {}))) {
    const said = [name, `"${name}"`].flatMap((n) => [
      `${n} = ${String(value)};`,
      `${n} = "${String(value)}";`,
    ]);
    if (!said.some((l) => known.has(l))) missing.push(name);
  }
  const words = (v: unknown): string[] => {
    if (Array.isArray(v)) return v.flatMap(words);
    if (typeof v === 'number') return [`<integer>${v}</integer>`];
    if (typeof v === 'boolean') return [`<${v}/>`];
    if (typeof v !== 'object' || v === null) return typeof v === 'string' ? [`<string>${v}</string>`] : [];
    return Object.entries(v).flatMap(([k, inner]) => [`<key>${k}</key>`, ...words(inner)]);
  };
  for (const p of parts)
    missing.push(...words([p.info?.properties, p.entitlements?.properties]).filter((l) => !known.has(l)));
  for (const { path } of Object.values(spec.packages))
    if (!known.has(`relativePath = ${path};`)) missing.push(path);
  assert.deepEqual(missing, [], 'write their lines into apps/ios/Tools/project-lines.txt');
});

test('a script whose output is also written down cannot fail unseen', () => {
  for (const step of Object.values(flow.jobs).flatMap((job) => job.steps))
    if (/ \| /.test(step.run ?? '')) assert.match(step.run ?? '', /set -euo pipefail/, step.name);
});

const LOCAL = `XINU_TEAM = TEAM123456
XINU_PREFIX = org.owner.bot
XINU_PHONE_PROFILE = Phone paper
XINU_NOTICES_PROFILE = Notices paper
XINU_DEVICES = phone-one phone-two
`;

/** The scripts in a folder of their own, with stand-ins for the tools of Apple. */
function place(t: TestContext, o: { names?: string; xcodebuild?: string } = {}) {
  const dir = scratchDir(t);
  const write = (path: string, text: string): void => {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  cpSync(join(ROOT, 'apps/ios/Tools'), join(dir, 'apps/ios/Tools'), { recursive: true });
  write('tools/src/xcode-generate.ts', '');
  mkdirSync(join(dir, 'apps/ios/Config'), { recursive: true });
  if (o.names !== undefined) write('apps/ios/Config/Identity.local.xcconfig', o.names);
  const tool = (name: string, body: string): void => {
    write(`bin/${name}`, `#!/bin/bash\n${body}\n`);
    chmodSync(join(dir, 'bin', name), 0o755);
  };
  tool(
    'xcodebuild',
    o.xcodebuild ??
      `printf '%s\\n' "$*" >> "${dir}/calls"
while [ $# -gt 0 ]; do case "$1" in
  -exportPath) mkdir -p "$2"; echo app > "$2/Phone.ipa";;
  -exportOptionsPlist) cp "$2" "${dir}/export.plist";;
esac; shift; done`,
  );
  tool('xcrun', `printf '%s\\n' "$*" >> "${dir}/calls"`);
  tool('shasum', 'echo "0123  $3"');
  const run = (args: string[], env: Record<string, string> = {}, script = 'device-build.sh') => {
    const clean = cleanEnv(env);
    for (const name of ['CI', 'GITHUB_ACTIONS']) if (!(name in env)) delete clean[name];
    return spawnSync(join(dir, 'apps/ios/Tools', script), args, {
      cwd: dir,
      encoding: 'utf8',
      env: { ...clean, PATH: [join(dir, 'bin'), process.env['PATH']].join(delimiter) },
    });
  };
  return { dir, run, read: (path: string) => readFileSync(join(dir, path), 'utf8') };
}

test('the build for the phones of the owner refuses to run in CI', (t) => {
  const { dir, run } = place(t, { names: LOCAL });
  for (const env of [{ CI: 'true' }, { GITHUB_ACTIONS: 'true' }]) {
    const done = run([], env);
    assert.equal(done.status, 1);
    assert.match(done.stderr, /never in CI/);
  }
  assert.ok(!existsSync(join(dir, 'calls')));
});

test('it signs with the names of the ignored file, and says which one is missing', (t) => {
  const bare = place(t).run([]);
  assert.equal(bare.status, 1);
  assert.match(bare.stderr, /Identity\.local\.xcconfig/);
  const partly = place(t, { names: LOCAL.replace(/XINU_NOTICES_PROFILE.*\n/, '') }).run([]);
  assert.match(partly.stderr, /XINU_NOTICES_PROFILE is missing/);

  const there = place(t, { names: LOCAL });
  const done = there.run(['--install']);
  assert.equal(done.status, 0, done.stderr);
  assert.ok(existsSync(join(there.dir, 'dist/phone/Xinu Bot.ipa')));
  const [archive = '', ...rest] = there.read('calls').split('\n');
  assert.match(
    archive,
    /^archive .*-configuration Release .*DEVELOPMENT_TEAM=TEAM123456 .*XINU_PUSH_ENVIRONMENT=production/,
  );
  assert.match(archive, /XINU_MADE_AT=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ/);
  assert.equal(rest.filter((c) => c.startsWith('devicectl device install app --device phone-')).length, 2);
  const options = there.read('export.plist');
  assert.match(options, /<key>method<\/key><string>release-testing<\/string>/);
  assert.match(options, /<key>org\.owner\.bot\.phone<\/key><string>Phone paper<\/string>/);
  assert.match(options, /<key>org\.owner\.bot\.phone\.notices<\/key><string>Notices paper<\/string>/);
});

/**
 * Puts the real generator there, which runs only a program whose archive has the pinned digest. In the place of XcodeGen
 * stands one that says what it was told and makes a project after it, as `include` in `project.yml` does.
 */
function withGenerator(there: ReturnType<typeof place>) {
  const { dir } = there;
  for (const file of ['xcode-generate.ts', 'fetch-tools.ts', 'lib.ts'])
    cpSync(join(ROOT, 'tools/src', file), join(dir, 'tools/src', file));
  writeFileSync(join(dir, 'apps/ios/project.yml'), '');
  const program = join(dir, 'made/xcodegen/bin/xcodegen');
  mkdirSync(join(program, '..'), { recursive: true });
  writeFileSync(
    program,
    `#!/bin/bash
[ "$1 $3 $4 $5" = "generate --spec apps/ios/project.yml --project" ] || exit 3
case "$XINU_SURFACES" in YES) part=XinuShare;; NO) part=XinuNotices;; *) exit 4;; esac
mkdir -p "$6/XinuPhone.xcodeproj"
echo "path = $part.appex;" > "$6/XinuPhone.xcodeproj/project.pbxproj"
`,
  );
  chmodSync(program, 0o755);
  const platform = `${process.platform}-${process.arch}`;
  const archive = join(dir, `tools/.cache/xcodegen-1-${platform}.archive`);
  mkdirSync(join(archive, '..'), { recursive: true });
  const packed = spawnSync('tar', ['-czf', archive, '-C', join(dir, 'made'), 'xcodegen'], {
    encoding: 'utf8',
  });
  assert.equal(packed.status, 0, packed.stderr);
  const sha256 = createHash('sha256').update(readFileSync(archive)).digest('hex');
  writeFileSync(
    join(dir, 'tools/pinned-tools.json'),
    JSON.stringify([
      { name: 'xcodegen', version: '1', platform, url: 'https://tools.example/x.tar.gz', sha256 },
    ]),
  );
  const generate = (env: Record<string, string> = {}) => {
    const clean = cleanEnv(env);
    if (!('XINU_SURFACES' in env)) delete clean['XINU_SURFACES'];
    const done = spawnSync(process.execPath, ['tools/src/xcode-generate.ts'], {
      ...{ cwd: dir, encoding: 'utf8', env: clean },
    });
    assert.equal(done.status, 0, done.stderr);
    return there.read('apps/ios/XinuPhone.xcodeproj/project.pbxproj').includes('XinuShare');
  };
  return { ...there, generate };
}

test('only the word YES takes the parts outside the app in, and nothing else does', (t) => {
  const { generate } = withGenerator(place(t));
  assert.equal(generate({ XINU_SURFACES: 'YES' }), true);
  assert.equal(generate(), false, 'without a word');
  for (const word of ['NO', '', 'yes', 'true', '1', 'YES ', 'YESS'])
    assert.equal(generate({ XINU_SURFACES: word }), false, `“${word}”`);
});

test('the parts outside the app are built only where their profile is, and then it has to be named', (t) => {
  const build = (names: string) => {
    const there = withGenerator(place(t, { names }));
    return { ...there, done: there.run([]) };
  };
  const without = build(LOCAL);
  assert.equal(without.done.status, 0, without.done.stderr);
  assert.match(without.done.stdout, /outside itself: NO$/m);
  assert.doesNotMatch(without.read('export.plist'), /phone\.share/);

  const withIt = build(`${LOCAL}XINU_SHARE_PROFILE = Share paper\nXINU_WIDGETS_PROFILE = Widgets paper\n`);
  assert.equal(withIt.done.status, 0, withIt.done.stderr);
  assert.match(withIt.done.stdout, /outside itself: YES$/m);
  assert.match(
    withIt.read('export.plist'),
    /phone\.share<\/key><string>Share paper<\/string><key>org\.owner\.bot\.phone\.widgets<\/key><string>Widgets paper</,
  );

  // A project that has them, on a Mac that names no profile for them.
  const missing = withGenerator(place(t, { names: LOCAL }));
  assert.equal(missing.generate({ XINU_SURFACES: 'YES' }), true);
  const done = missing.run(['release-testing', 'dist/phone'], {}, 'archive.sh');
  assert.equal(done.status, 1);
  assert.match(done.stderr, /XINU_SHARE_PROFILE is missing/);

  // The workflow for TestFlight leaves them out until the owner says so.
  const step = flow.jobs['project']?.steps.find((s) => /xcode-generate/.test(s.run ?? ''));
  assert.equal(step?.env?.['XINU_SURFACES'], "${{ vars.XINU_SURFACES || 'NO' }}");
});

test('the app for the Watch is built only where its profile is, so nobody needs a Watch', (t) => {
  const generated = `process.stdout.write('watch ' + process.env.XINU_WATCH + '\\n');`;
  const build = (names: string, has: boolean) => {
    const there = place(t, { names });
    writeFileSync(join(there.dir, 'tools/src/xcode-generate.ts'), generated);
    mkdirSync(join(there.dir, 'apps/ios/XinuPhone.xcodeproj'));
    const project = join(there.dir, 'apps/ios/XinuPhone.xcodeproj/project.pbxproj');
    writeFileSync(project, has ? 'path = XinuWatch.app;' : 'path = XinuPhone.app;');
    return { ...there, done: there.run([]) };
  };
  const without = build(LOCAL, false);
  assert.equal(without.done.status, 0, without.done.stderr);
  assert.match(without.done.stdout, /^watch NO$/m);
  assert.doesNotMatch(without.read('export.plist'), /watchkitapp/);

  const withIt = build(`${LOCAL}XINU_WATCH_PROFILE = Watch paper\n`, true);
  assert.equal(withIt.done.status, 0, withIt.done.stderr);
  assert.match(withIt.done.stdout, /^watch YES$/m);
  assert.match(withIt.read('export.plist'), /phone\.watchkitapp<\/key><string>Watch paper</);
  assert.match(build(LOCAL, true).done.stderr, /XINU_WATCH_PROFILE is missing/);

  const step = flow.jobs['project']?.steps.find((s) => /xcode-generate/.test(s.run ?? ''));
  assert.equal(step?.env?.['XINU_WATCH'], "${{ vars.XINU_WATCH || 'NO' }}");
  const plain = readFileSync(join(ROOT, 'tools/src/xcode-generate.ts'), 'utf8');
  assert.match(plain, /XINU_WATCH: process\.env\['XINU_WATCH'\] \?\? 'NO'/);
});

test('the page in the share menu may use the app group and no Keychain of the app', () => {
  const surfaces = parse(readFileSync(join(ROOT, 'apps/ios/surfaces.yml'), 'utf8')) as {
    targets: Record<
      string,
      { sources?: string[]; dependencies?: unknown[]; entitlements?: { properties: Record<string, unknown> } }
    >;
  };
  for (const name of ['XinuShare', 'XinuWidgets'])
    assert.deepEqual(
      surfaces.targets[name]?.entitlements?.properties,
      { 'com.apple.security.application-groups': ['$(XINU_APP_GROUP)'] },
      name,
    );
  // Nothing that could open the store, sign or reach the Mac is built into it.
  assert.deepEqual(surfaces.targets['XinuShare']?.sources, ['ShareExtension']);
  assert.deepEqual(surfaces.targets['XinuShare']?.dependencies, [{ package: 'XinuShared' }]);
});

test('no build takes in new devices with the iPhone unless it says so, and the one for TestFlight cannot', () => {
  const read = (file: string): string => readFileSync(join(ROOT, file), 'utf8');
  assert.match(read('tools/src/xcode-generate.ts'), /XINU_HOUSE_PAIRING'\] \?\? 'NO'/);
  assert.match(read('apps/ios/project.yml'), /path: pairing\.yml\n {4}enable: \$\{XINU_HOUSE_PAIRING\}/);
  assert.doesNotMatch(read('.github/workflows/testflight.yml'), /XINU_HOUSE_PAIRING/);
  assert.doesNotMatch(read('apps/ios/Tools/take-project.sh'), /HousePairing/);
});

test('what it prints holds no team, no prefix and no phone, also when Xcode fails', (t) => {
  const fails = place(t, {
    names: LOCAL,
    xcodebuild: 'echo "error: No profile for team TEAM123456 matching org.owner.bot.phone"; exit 65',
  });
  const done = fails.run([]);
  assert.equal(done.status, 1);
  assert.match(done.stderr, /error: No profile for team <team> matching <prefix>\.phone/);
  const well = place(t, { names: LOCAL }).run(['--install']);
  for (const text of [done.stdout, done.stderr, well.stdout, well.stderr])
    assert.doesNotMatch(text, /TEAM123456|org\.owner|phone-one/);
});

test('in a workflow, whose log is public, a failure says its kind and no word of Xcode', (t) => {
  const says = [
    'error: No profiles for "org.owner.bot.phone" were found: Paper of Alma Quist',
    'error: Provisioning profile "Paper of Alma Quist" doesn\'t include signing certificate "Apple: Alma Quist"',
    '/Users/runner/work/bot/bot/apps/ios/App/PhoneApp.swift:12:3: error: cannot find Quist in scope',
    'error: something new about Alma Quist',
  ];
  const { dir, run } = place(t, {
    names: LOCAL,
    xcodebuild: `cat <<'SAID'\n${says.join('\n')}\nSAID\nexit 65`,
  });
  const done = run(['app-store-connect', join(dir, 'out')], { CI: 'true' }, 'archive.sh');
  assert.equal(done.status, 1);
  assert.equal(done.stdout, '');
  assert.deepEqual(done.stderr.trim().split('\n'), [
    'error: a provisioning profile is missing',
    'error: a provisioning profile does not fit the app or its certificate',
    'error in apps/ios/App/PhoneApp.swift:12',
    'xcodebuild archive failed',
  ]);
  const local = place(t, { names: LOCAL, xcodebuild: 'echo "error: Phone paper is old"; exit 65' }).run([]);
  assert.match(local.stderr, /error: <profile> is old/);
});

test('the store export is restricted to internal testers', (t) => {
  const p = place(t, { names: LOCAL });
  const done = p.run(['app-store-connect', join(p.dir, 'out')], { CI: 'true' }, 'archive.sh');
  assert.equal(done.status, 0, done.stderr);
  assert.match(p.read('export.plist'), /<key>testFlightInternalTestingOnly<\/key><true\/>/);
});
