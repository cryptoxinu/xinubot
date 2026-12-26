import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { parse } from 'yaml';
import { PROGRAM, STAND_INS, clientKeys, clientProblems, signClient } from '../../src/client-app.ts';
import { ROOT } from '../../src/lib.ts';
import { scratchDir } from '../helpers.ts';
import { mac } from './lab.ts';

const OTHER = { team: 'TEAM', prefix: 'org.example', repository: 'example/bot' };
const MACH_O = Buffer.from('cffaedfe', 'hex');

/** An app as Xcode leaves it. */
function lab(t: TestContext, program?: string) {
  const app = join(scratchDir(t), 'Xinu Bot.app');
  const write = (name: string, content: string | Buffer): void => {
    const file = join(app, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  };
  const info = { CFBundleExecutable: 'Xinu Bot', CFBundlePackageType: 'APPL' };
  const keys = clientKeys({ team: '', prefix: 'dev.example.xinubot', repository: '' });
  write('Contents/Info.plist', JSON.stringify({ ...info, ...keys }));
  write('Contents/PkgInfo', 'APPL????');
  write('Contents/Resources/Assets.car', 'BOMStore');
  write('Contents/Resources/Look_Look.bundle/Contents/Resources/one.json', '{}');
  write(PROGRAM, MACH_O);
  if (program !== undefined) cpSync(program, join(app, PROGRAM));
  return { app, write };
}

interface Project {
  targets: {
    XinuMac: {
      info: { properties: Record<string, unknown> };
      entitlements: { properties: Record<string, unknown> };
    };
  };
}
const project = parse(readFileSync(join(ROOT, 'apps/mac-client/project.yml'), 'utf8')) as Project;

test('client-app: a release holds one program, and nothing that only a debug build may have', (t) => {
  const { app, write } = lab(t);
  assert.deepEqual(clientProblems(app), []);
  write('Contents/Frameworks/other.dylib', MACH_O);
  write('Contents/Resources/helper', Buffer.from('cafebabe00000002', 'hex'));
  symlinkSync('/etc/hosts', join(app, 'Contents/Resources/link'));
  write(PROGRAM, Buffer.concat([MACH_O, Buffer.from(STAND_INS.join('\0'))]));
  assert.deepEqual(
    clientProblems(app).sort(),
    [
      'another program: Contents/Frameworks/other.dylib',
      'another program: Contents/Resources/helper',
      'no plain file: Contents/Resources/link',
      'not known: Contents/Frameworks',
      ...STAND_INS.map((word) => `only for a debug build: ${word}`),
    ].sort(),
  );
  assert.throws(
    () => signClient(app, { ...OTHER, certificate: '-', profile: '', timestamp: false }),
    /this app is not for a release: not known: Contents\/Frameworks/,
  );
  assert.deepEqual(clientProblems(join(app, 'Contents')), [`missing: ${PROGRAM}`]);
});

test('client-app: what is looked for is what the debug build is made of', () => {
  const files = ['apps/shared/Packages', 'apps/mac-client/App'].flatMap((folder) =>
    execFileSync('git', ['-C', ROOT, 'ls-files', `${folder}/**.swift`], { encoding: 'utf8' }).split('\n'),
  );
  const texts = files.filter((f) => f !== '').map((f) => readFileSync(join(ROOT, f), 'utf8'));
  // A name that nobody uses any more would never be found, and the check would say nothing.
  for (const word of STAND_INS)
    assert.ok(
      texts.some((s) => new RegExp(`(class|actor|struct|enum) ${word}\\b|"${word}"`).test(s)),
      word,
    );
});

test('client-app: every name of the builder has its value when the app is signed', () => {
  assert.deepEqual(clientKeys(OTHER), {
    ...{ CFBundleIdentifier: 'org.example.client', XinuTeam: 'TEAM' },
    ...{ XinuRepository: 'example/bot', XinuOfferService: 'TEAM.org.example.offer' },
  });
  const asking = Object.entries(project.targets.XinuMac.info.properties)
    .filter(([, value]) => JSON.stringify(value).includes('$(XINU_'))
    .map(([key]) => key);
  assert.deepEqual(['CFBundleIdentifier', ...asking].sort(), Object.keys(clientKeys(OTHER)).sort());
});

/** What the file says, in the words of `project.yml`. */
function rights(): Record<string, unknown> {
  const text = readFileSync(join(ROOT, 'apps/mac-client/Config/Release.entitlements'), 'utf8');
  const strings = (s: string): string[] =>
    [...s.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1] ?? '');
  const each = /<key>([^<]+)<\/key>\s*(<true\/>|<string>[^<]*<\/string>|<array>[^]*?<\/array>)/g;
  return Object.fromEntries(
    [...text.matchAll(each)].map(([, key = '', value = '']): [string, unknown] => {
      if (value === '<true/>') return [key, true];
      return [key, value.startsWith('<array>') ? strings(value) : strings(value)[0]];
    }),
  );
}

test('client-app: the release asks macOS for what the project says, and for nothing else', () => {
  assert.deepEqual(rights(), {
    ...project.targets.XinuMac.entitlements.properties,
    // Xcode adds these two by itself where it signs.
    'com.apple.application-identifier': '$(XINU_TEAM).$(XINU_CLIENT_ID)',
    'com.apple.developer.team-identifier': '$(XINU_TEAM)',
  });
});

test('client-app: it is signed whole, with its names, its profile and its sandbox', mac, (t) => {
  const { app } = lab(t, '/usr/bin/true');
  const profile = join(scratchDir(t), 'client.provisionprofile');
  writeFileSync(profile, 'the profile');
  signClient(app, { ...OTHER, certificate: '-', profile, timestamp: false });
  assert.equal(readFileSync(join(app, 'Contents/embedded.provisionprofile'), 'utf8'), 'the profile');
  const said = execFileSync(
    '/bin/sh',
    ['-c', '/usr/bin/codesign -dv --entitlements - --xml "$1" 2>&1', 'sh', app],
    { encoding: 'utf8' },
  );
  assert.match(said, /^Identifier=org\.example\.client$/m);
  assert.match(said, /flags=0x\w+\(adhoc,runtime\)/);
  assert.match(said, /com\.apple\.security\.app-sandbox<\/key>\s*<true\/>/);
  assert.match(said, /TEAM\.org\.example\.client/);
  assert.doesNotMatch(said, /\$\(XINU_/);
});
