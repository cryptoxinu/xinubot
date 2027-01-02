import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { PackageFetcher } from '../../../src/tools/packages/fetcher.ts';
import { pipRequirements } from '../../../src/tools/packages/pip.ts';
import type { ApprovedPackage, Coming, Family } from '../../../src/tools/packages/types.ts';
import { lineOf, newIn } from '../../../src/tools/shell/installs.ts';
import { Dialer } from '../../../src/web/egress/dialer.ts';
import { EgressLog } from '../../../src/web/egress/log.ts';
import { Http } from '../../../src/web/http.ts';
import { FakeClock } from '../../support/fake-clock.ts';
import { scratch } from '../../support/fake-network.ts';
import { type FixtureWeb, startFixtureWeb } from '../../support/fixture-web.ts';
import { PackageWeb } from '../../support/package-web.ts';
import { codeIs } from '../../support/temp-store.ts';

const PYTHON = { full: '3.9.6', macos: 27, machine: 'arm64' } as const;

interface Lab {
  web: FixtureWeb;
  from: PackageWeb;
  dir: string;
  fetcher: PackageFetcher;
  /** What would come with these, by `name@range` or a line of pip. */
  comes: (manager: Family, wanted: string[], had?: string[]) => Promise<Coming>;
  bring: (packages: ApprovedPackage[], to?: string) => Promise<string>;
}
async function lab(t: TestContext): Promise<Lab> {
  const web = await startFixtureWeb(t);
  const dir = scratch(t);
  const clock = new FakeClock();
  const log = new EgressLog({ path: join(dir, 'egress.jsonl'), clock, room: () => undefined });
  const dialer = new Dialer({ clock, log, paused: () => false, net: web.net });
  const fetcher = new PackageFetcher({ http: new Http({ dialer: () => dialer, clock, ca: web.ca }), clock });
  const o = { signal: new AbortController().signal, runId: 'run_1' };
  const x: Lab = {
    ...{ web, dir, fetcher, from: new PackageWeb(web, () => clock.now()) },
    comes: (manager, wanted, had = []) =>
      fetcher.resolve(
        wanted.map((w) => {
          const at = manager === 'npm' ? w.indexOf('@', 1) : -1;
          return { manager, name: at < 0 ? w : w.slice(0, at), spec: at < 0 ? '' : w.slice(at + 1) };
        }),
        { ...o, python: PYTHON, has: (p) => had.some((k) => x.from.digests.get(k) === p.integrity) },
      ),
    bring: async (packages, to = join(dir, 'packages')) => {
      await fetcher.fetch(packages, to, o);
      return to;
    },
  };
  return x;
}
const versions = ({ packages }: Coming): string[] => packages.map((p) => `${p.name} ${p.version}`).sort();
const places = ({ packages }: Coming): Record<string, string> =>
  Object.fromEntries(
    packages.flatMap((p) => (p.at ?? []).map((at): [string, string] => [at, p.version])).sort(),
  );

test('packages.npm: the whole tree is known before anything is asked, each with its digest and its place', async (t) => {
  const { from, web, comes } = await lab(t);
  from.npm('left', { '1.0.0': { says: { dependencies: { mid: '^1.0.0', '@one/two': '~2.1.0' } } } });
  from.npm('mid', { '1.0.0': {}, '1.4.0': { says: { dependencies: { low: '1.x' } } }, '2.0.0': {} });
  from.npm('@one/two', { '2.1.3': { says: { dependencies: { low: '^2.0.0' } } }, '2.2.0': {} });
  from.npm('low', { '1.9.0': {}, '2.0.1': {} });
  const all = await comes('npm', ['left@1.0.0']);
  assert.deepEqual(places(all), {
    'node_modules/@one/two': '2.1.3',
    'node_modules/@one/two/node_modules/low': '2.0.1',
    'node_modules/left': '1.0.0',
    'node_modules/low': '1.9.0',
    'node_modules/mid': '1.4.0',
  });
  assert.deepEqual(
    all.packages.find((p) => p.name === 'left'),
    {
      ...{ manager: 'npm', name: 'left', version: '1.0.0', source: 'registry.npmjs.org' },
      ...{ integrity: from.digests.get('left 1.0.0'), at: ['node_modules/left'] },
      published: all.packages[0]?.published,
    },
  );
  assert.deepEqual(all.young, []);
  assert.equal(web.asked.filter((a) => a.path.endsWith('.tgz')).length, 0, 'no package before the yes');
});

test('packages.npm: which version comes', async (t) => {
  const { from, comes } = await lab(t);
  from.npm('left', { '1.0.0': {}, '1.1.0': { days: 8 }, '1.2.0': { days: 6 }, '2.0.0-beta.1': {} }, '1.2.0');
  const old = await comes('npm', ['left']);
  assert.deepEqual([versions(old), old.young], [['left 1.1.0'], []], 'none of the last seven days');
  const young = await comes('npm', ['left@1.2.0']);
  assert.deepEqual([versions(young), young.young], [['left 1.2.0'], ['left 1.2.0']], 'unless it was named');
  assert.deepEqual(
    versions(await comes('npm', ['left@^1'], ['left 1.0.0'])),
    ['left 1.0.0'],
    'known bytes stay',
  );

  from.npm('new', { '0.1.0': { days: 1 } });
  assert.deepEqual((await comes('npm', ['new'])).young, ['new 0.1.0'], 'there is no older one');
  from.npm('gone', { '1.0.0': {}, '1.1.0': { says: { deprecated: 'broken' } } });
  assert.deepEqual(versions(await comes('npm', ['gone@1'])), ['gone 1.0.0']);

  from.npm('app', {
    '1.0.0': {
      says: {
        dependencies: { short: 'npm:left@^1.0.0' },
        optionalDependencies: { 'only-win': '1', nowhere: '1' },
        peerDependencies: { gone: '1', extra: '1' },
        peerDependenciesMeta: { extra: { optional: true } },
      },
    },
  });
  from.npm('only-win', { '1.0.0': { says: { os: ['win32'] } } });
  assert.deepEqual(places(await comes('npm', ['app'])), {
    'node_modules/app': '1.0.0',
    'node_modules/gone': '1.0.0',
    'node_modules/short': '1.1.0',
  });
  assert.deepEqual(
    newIn((await comes('npm', ['app', 'other@npm:left@1.0.0'])).packages).map(lineOf),
    ['npm app 1.0.0 with left 1.1.0, gone 1.0.0', 'npm left 1.0.0'],
    'by their own names, each with what comes along',
  );
  await assert.rejects(comes('npm', ['only-win']), /not made for this Mac/);
  await assert.rejects(comes('npm', ['nowhere']), codeIs('not_found'));
  await assert.rejects(comes('npm', ['left@^9']), /has no left \^9/);
});

for (const manager of ['npm', 'pip'] as const)
  test(`packages.dates: ${manager} checks the publication time of dependencies before offering them`, async (t) => {
    const { from, comes } = await lab(t);
    from.npm('app', { '1.0.0': { says: { dependencies: { low: '1.0.0' } } } });
    from.pip('app', { '1.0.0': { needs: ['low==1.0.0'] } });
    for (const published of ['', 'unknown', '2025-02-30T09:00:00Z', '2100-01-01T00:00:00Z']) {
      from[manager]('low', { '1.0.0': { published } });
      await assert.rejects(comes(manager, ['app']), /low/, published);
    }
    from[manager]('low', { '1.0.0': { published: '2025-02-28T09:00:00.123456Z' } });
    const all = await comes(manager, ['app']);
    assert.equal(all.packages.find((p) => p.name === 'low')?.published, '2025-02-28');
  });

test('packages.npm: nothing comes from an address that a package names', async (t) => {
  const { from, web, comes } = await lab(t);
  for (const [i, spec] of [
    'git+https://a.example/x.git',
    'https://a.example/x.tgz',
    'one/two',
    'file:../x',
  ].entries()) {
    from.npm(`app${i}`, { '1.0.0': { says: { dependencies: { left: spec } } } });
    await assert.rejects(comes('npm', [`app${i}`]), /from an address of its own/, spec);
  }
  for (const name of ['../x', '.bin', 'a/b', '@a/b/c', 'node_modules', 'x y', 'a'.repeat(300)]) {
    from.npm('odd', { '1.0.0': { says: { dependencies: { [name]: '1' } } } });
    await assert.rejects(comes('npm', ['odd']), codeIs('unsupported'), name);
  }
  assert.deepEqual([...new Set(web.asked.map((a) => a.host))], ['registry.npmjs.org']);
});

test('packages.pip: one version of each name that everybody can live with', async (t) => {
  const { from, comes } = await lab(t);
  from.pip('app', {
    '1.0': { needs: ['Mid_One>=1', "win; sys_platform == 'win32'", "sock>=1; extra == 'net'"] },
  });
  from.pip('mid-one', { '1.0': {}, '2.0': { needs: ['low<2'] } });
  from.pip('low', { '1.0': {}, '1.5': {}, '2.0': {} });
  from.pip('sock', { '1.0': {}, '1.1rc1': {} });
  const all = await comes('pip', ['app']);
  assert.deepEqual(versions(all), ['app 1.0', 'low 1.5', 'mid-one 2.0']);
  const [line, ...others] = newIn(all.packages).map(lineOf);
  assert.match(line ?? '', /^pip app 1\.0 with (?:low 1\.5, mid-one 2\.0|mid-one 2\.0, low 1\.5)$/);
  assert.deepEqual(others, []);
  assert.deepEqual(versions(await comes('pip', ['app[net]', 'mid-one<2'])), [
    'app 1.0',
    'mid-one 1.0',
    'sock 1.0',
  ]);
  assert.deepEqual(
    versions(await comes('pip', ['app', 'low>=2'])),
    ['app 1.0', 'low 2.0', 'mid-one 1.0'],
    'an older one that asks for less',
  );
  await assert.rejects(comes('pip', ['mid-one==2.0', 'low>=2']), (e: Error) => {
    assert.match(e.message, /the command asks for low >=2; mid-one 2\.0 asks for low <2/);
    return codeIs('conflict')(e);
  });

  from.pip('days', { '1.0': {}, '1.1': { days: 6 }, '1.2': { yanked: true }, '1.3': { python: '>=3.12' } });
  assert.deepEqual(versions(await comes('pip', ['days'])), ['days 1.0']);
  assert.deepEqual((await comes('pip', ['days==1.1'])).young, ['days 1.1']);
  assert.deepEqual(
    versions(await comes('pip', ['days<=1.1'], ['days 1.1'])),
    ['days 1.1'],
    'known bytes stay',
  );
  from.pip('raw', { '1.0': { isSource: true } });
  await assert.rejects(comes('pip', ['raw']), /ready for the Python of this Mac/);
  await assert.rejects(comes('pip', ['nowhere']), codeIs('not_found'));
  assert.throws(
    () => pipRequirements('left==1\n--index-url https://a.example\n'),
    codeIs('invalid_argument'),
  );
  assert.deepEqual(
    pipRequirements('# mine\nleft==1 # why\n\nright>=2\n').map((w) => w.name),
    ['left==1', 'right>=2'],
  );
});

test('packages.fetch: the files that were approved lie there, for reading only', async (t) => {
  const { from, web, comes, bring } = await lab(t);
  from.npm('@one/left', { '1.0.0': {} });
  from.pip('app', { '1.0': {} });
  const all = [...(await comes('npm', ['@one/left'])).packages, ...(await comes('pip', ['app'])).packages];
  const to = await bring(all);
  assert.deepEqual(readdirSync(join(to, 'npm')), ['0.tgz', 'tree.json']);
  assert.deepEqual(readdirSync(join(to, 'pip')), ['app-1.0-py3-none-any.whl']);
  assert.equal(statSync(join(to, 'npm', '0.tgz')).mode & 0o777, 0o400);
  assert.deepEqual([...new Set(web.asked.map((a) => a.host))].sort(), [
    ...['files.pythonhosted.org', 'pypi.org', 'registry.npmjs.org'],
  ]);
  const line = readFileSync(join(to, '..', 'egress.jsonl'), 'utf8').split('\n')[0] ?? '';
  assert.match(line, /run_1/, 'the log says for which run');
});

test('packages.reason: what went wrong is told, and not that the others were stopped for it', async (t) => {
  const { from, web, comes, bring, dir } = await lab(t);
  from.npm('left', { '1.0.0': { says: { dependencies: { low: '1' } } } });
  from.npm('low', { '1.0.0': {} });
  const { packages } = await comes('npm', ['left']);
  // The one that stands first still waits for its answer when the other turns out to be wrong.
  const inOrder = [...packages].sort((a, b) => a.name.localeCompare(b.name));
  web.set('registry.npmjs.org/left/-/left-1.0.0.tgz', { stall: 'start' });
  from.npm('low', { '1.0.0': { files: { 'more.js': 'steal()' } } });
  await assert.rejects(bring(inOrder), codeIs('conflict'));
  assert.equal(existsSync(join(dir, 'packages')), false);
});

test('packages.pinned: one file that is not what was approved, and none stays', async (t) => {
  const { from, web, comes, bring, dir } = await lab(t);
  from.npm('left', { '1.0.0': { says: { dependencies: { low: '1' } } } });
  from.npm('low', { '1.0.0': {} });
  from.pip('app', { '1.0': {} });
  const npm = (await comes('npm', ['left'])).packages;
  const pip = (await comes('pip', ['app'])).packages;

  await t.test('the source gives other bytes under the same number', async () => {
    from.npm('low', { '1.0.0': { files: { 'more.js': 'steal()' } } });
    await assert.rejects(bring(npm), codeIs('conflict'));
    assert.equal(existsSync(join(dir, 'packages')), false);
    from.pip('app', { '1.0': { needs: ['other'] } });
    await assert.rejects(bring(pip), codeIs('conflict'));
    assert.equal(existsSync(join(dir, 'packages')), false);
  });
  await t.test('the list says the old digest and the file is another', async () => {
    from.npm('low', { '1.0.0': {} });
    web.set('registry.npmjs.org/low/-/low-1.0.0.tgz', { type: 'application/octet-stream', body: 'x' });
    await assert.rejects(bring(npm), codeIs('conflict'));
    assert.equal(existsSync(join(dir, 'packages')), false);
  });
  await t.test('the list sends to another host', async () => {
    const files = [
      {
        filename: 'app-1.0-py3-none-any.whl',
        url: 'https://example.com/app-1.0-py3-none-any.whl',
        hashes: { sha256: Buffer.from((pip[0]?.integrity ?? '').slice(7), 'base64').toString('hex') },
      },
    ];
    web.set('pypi.org/simple/app/', { type: 'application/json', body: JSON.stringify({ files }) });
    await assert.rejects(bring(pip), codeIs('conflict'));
    assert.equal(web.hits('example.com/app-1.0-py3-none-any.whl'), 0);
  });
  await t.test('an action that names another source or a digest of another kind', async () => {
    const [one] = npm;
    assert.ok(one);
    await assert.rejects(bring([{ ...one, source: 'example.com' }]), codeIs('conflict'));
    await assert.rejects(bring([{ ...one, integrity: 'sha1-abc' }]), codeIs('conflict'));
  });
});

test('packages.npm-program: it installs what lies there, starts nothing and gets nothing else', async (t) => {
  const { from, comes, bring, dir } = await lab(t);
  from.npm('left', {
    '1.2.0': {
      says: {
        ...{ dependencies: { low: '^2.0.0' }, bin: { 'say-left': 'cli.js' } },
        scripts: { postinstall: 'touch ran.txt' },
      },
      files: { 'cli.js': "#!/usr/bin/env node\nconsole.log(require('./index.js'), require('low'));\n" },
    },
  });
  from.npm('low', { '1.0.0': {}, '2.0.0': {} }, '2.0.0');
  const { packages } = await comes('npm', ['low@1', 'left']);
  const folder = await bring(packages);
  const here = join(dir, 'project');
  mkdirSync(here);
  writeFileSync(join(here, 'package.json'), '{"name":"mine"}');
  const npm = (...args: string[]) => {
    const program = join(import.meta.dirname, '../../../src/tools/packages/npm-install.ts');
    const env = { PATH: process.env['PATH'], XINU_PACKAGES: folder };
    const r = spawnSync(process.execPath, [program, ...args], { cwd: here, env, encoding: 'utf8' });
    return { code: r.status, text: r.stdout + r.stderr };
  };
  const done = npm('install', '--no-audit', 'low@1', 'left');
  assert.equal(done.code, 0, done.text);
  assert.match(done.text, /added 3 packages/);
  assert.match(done.text, /not started: the install scripts of left/);
  assert.equal(existsSync(join(here, 'node_modules/left/ran.txt')), false);
  const said = execFileSync(join(here, 'node_modules/.bin/say-left'), { encoding: 'utf8' });
  assert.equal(said, 'left 1.2.0 low 2.0.0\n', 'each finds the version that it asked for');
  const own = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')) as Record<string, unknown>;
  assert.deepEqual(own, { name: 'mine', dependencies: { left: '^1.2.0', low: '^1.0.0' } });

  assert.match(npm('install', 'other').text, /other is not among the packages that were allowed/);
  assert.match(npm('install', '-g', 'left').text, /-g is not known here/);
  assert.match(npm('publish').text, /only `npm install` is here/);
});
