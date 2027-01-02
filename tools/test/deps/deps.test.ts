import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { checkDeps } from '../../src/deps.ts';
import { type PinnedTool, fetchTool, pinnedTools, toolPath } from '../../src/fetch-tools.ts';
import { ROOT } from '../../src/lib.ts';
import { checkAudit, checkMaker, linkVersions, makersAnswers, relayVersion } from '../../src/vulns.ts';
import { type Run, cleanEnv, runAsync, scratchDir } from '../helpers.ts';

const DAY = 86_400_000;

interface Fixture {
  name: string;
  ageDays: number;
  scripts?: Record<string, string>;
}

/** A package registry on this machine that serves these packages, each at version 1.0.0. */
async function registry(t: TestContext, dir: string, list: readonly Fixture[]): Promise<string> {
  const files = new Map<string, Buffer>();
  const server = createServer((request, response) => {
    const found = files.get(request.url ?? '');
    response.writeHead(found === undefined ? 404 : 200).end(found ?? '{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const { name, ageDays, scripts } of list) {
    const source = join(dir, 'packages', name);
    mkdirSync(join(source, 'package'), { recursive: true });
    const manifest = {
      name,
      version: '1.0.0',
      license: 'MIT',
      ...(scripts === undefined ? {} : { scripts }),
    };
    writeFileSync(join(source, 'package/package.json'), JSON.stringify(manifest));
    const archive = execFileSync('tar', ['-czf', '-', '-C', source, 'package'], {
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    });
    const integrity = `sha512-${createHash('sha512').update(archive).digest('base64')}`;
    const time = new Date(Date.now() - ageDays * DAY).toISOString();
    files.set(`/${name}/-/${name}-1.0.0.tgz`, archive);
    files.set(
      `/${name}`,
      Buffer.from(
        JSON.stringify({
          name,
          'dist-tags': { latest: '1.0.0' },
          time: { created: time, modified: time, '1.0.0': time },
          versions: {
            '1.0.0': {
              ...manifest,
              hasInstallScript: scripts !== undefined,
              dist: { tarball: `${url}/${name}/-/${name}-1.0.0.tgz`, integrity },
            },
          },
        }),
      ),
    );
  }
  return url;
}

/** Installs one package under the settings of this repository, with a home, a store and a cache of its own. */
async function install(
  t: TestContext,
  fixture: Fixture,
  engines = {},
  wanted = '1.0.0',
): Promise<Run & { project: string }> {
  const dir = scratchDir(t);
  const url = await registry(t, dir, [fixture]);
  const project = join(dir, 'project');
  mkdirSync(project);
  // Without the packages of this repository and its patches of others, which this project does not have.
  const settings = readFileSync(join(ROOT, 'pnpm-workspace.yaml'), 'utf8')
    .replace(/^packages:\n( {2}- .*\n)+/m, '')
    .replace(/^patchedDependencies:\n( {2}.*\n)+/m, '');
  assert.match(settings, /^minimumReleaseAge: 10080$/m);
  writeFileSync(join(project, 'pnpm-workspace.yaml'), settings);
  writeFileSync(
    join(project, 'package.json'),
    JSON.stringify({ name: 'project', version: '1.0.0', engines, dependencies: { [fixture.name]: wanted } }),
  );
  const home = join(dir, 'home');
  mkdirSync(home);
  const env = cleanEnv({
    HOME: home,
    XDG_CACHE_HOME: home,
    XDG_DATA_HOME: home,
    XDG_STATE_HOME: home,
    CI: 'true',
  });
  for (const key of Object.keys(env)) if (/^(npm_|pnpm_)/i.test(key)) delete env[key];
  const args = ['install', '--no-frozen-lockfile', `--registry=${url}`, `--store-dir=${join(dir, 'store')}`];
  return { ...(await runAsync('pnpm', args, project, env)), project };
}

test('deps.policy: an old package without an install script installs', async (t) => {
  const run = await install(t, { name: 'plain', ageDays: 30 });
  assert.equal(run.status, 0, run.output);
});

test('deps.policy: an install script does not run, and its package is named', async (t) => {
  const run = await install(t, {
    name: 'scripted',
    ageDays: 30,
    scripts: { postinstall: 'echo x > ran.txt' },
  });
  assert.notEqual(run.status, 0);
  assert.match(run.output, /scripted/);
  assert.match(run.output, /IGNORED_BUILDS|build scripts/i);
  assert.ok(!existsSync(join(run.project, 'node_modules/scripted/ran.txt')));
});

test('deps.policy: a version that is one day old does not resolve', async (t) => {
  const run = await install(t, { name: 'young', ageDays: 1 });
  assert.notEqual(run.status, 0);
  assert.match(run.output, /young/);
  assert.match(run.output, /minimumReleaseAge|release age|MATURE/i);
});

test('deps.policy: another Node version stops the install and names the expected one', async (t) => {
  const run = await install(t, { name: 'plain', ageDays: 30 }, { node: '26.0.1' });
  assert.notEqual(run.status, 0);
  assert.match(run.output, /26\.0\.1/);
});

test('deps.policy: a range is refused although it installs', async (t) => {
  for (const [wanted, rules] of [
    ['1.0.0', []],
    ['^1.0.0', ['version-range']],
  ] as const) {
    const run = await install(t, { name: 'plain', ageDays: 30 }, { node: '26.15.0' }, wanted);
    assert.equal(run.status, 0, run.output);
    writeFileSync(join(run.project, '.node-version'), '26.15.0\n');
    writeFileSync(join(run.project, 'pnpm-workspace.yaml'), 'packages: []\n');
    assert.deepEqual(
      checkDeps(run.project, `| \`plain\` | ${wanted} |`).map((f) => f.rule),
      rules,
    );
  }
});

test('deps.policy: this repository has exact versions, all recorded', () => {
  assert.deepEqual(checkDeps(ROOT, readFileSync(join(ROOT, 'docs/plan/dependencies.md'), 'utf8')), []);
});

test('deps.policy: a range, an unrecorded package and a Node pin that differs are refused', (t) => {
  const dir = scratchDir(t);
  const put = (engines: string, version: string): void => {
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ engines: { node: engines }, dependencies: { a: version } }),
    );
  };
  writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'packages: []\n');
  writeFileSync(join(dir, '.node-version'), '26.15.0\n');
  const rules = (record: string): string[] => checkDeps(dir, record).map((f) => f.rule);
  put('26.15.0', '1.2.3');
  assert.deepEqual(rules('| `a` | 1.2.3 |'), []);
  assert.deepEqual(rules('| `a` | 1.2.4 |'), ['not-recorded']);
  put('26.x', '1.2.3');
  assert.deepEqual(rules('| `a` | 1.2.3 |'), ['node-pin']);
  for (const range of [
    '^1.2.3',
    '~1.2.3',
    '1.x',
    '*',
    'latest',
    '>=1.2.3',
    'github:a/b',
    'https://example.com/a.tgz',
  ]) {
    put('26.15.0', range);
    assert.ok(rules(`| \`a\` | ${range} |`).includes('version-range'), range);
  }
});

/** A pinned program for this machine whose archive a local server gives out. */
interface FakeTool {
  tool: PinnedTool;
  change: () => void;
  /** What the server answers in the place of the file, one after another. */
  refusals: number[];
  asked: () => number;
}

async function fakeTool(t: TestContext, dir: string): Promise<FakeTool> {
  const source = join(dir, 'source');
  mkdirSync(source);
  writeFileSync(join(source, 'gitleaks'), '#!/bin/sh\necho ran\n');
  chmodSync(join(source, 'gitleaks'), 0o755);
  let archive = execFileSync('tar', ['-czf', '-', '-C', source, 'gitleaks']);
  const sha256 = createHash('sha256').update(archive).digest('hex');
  const refusals: number[] = [];
  let asked = 0;
  const server = createServer((_, response) => {
    asked += 1;
    const status = refusals.shift();
    if (status === undefined) response.end(archive);
    else response.writeHead(status).end('no');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/gitleaks.tar.gz`;
  const platform = `${process.platform}-${process.arch}`;
  return {
    tool: { name: 'gitleaks', version: '0.0.1', platform, url, sha256 },
    change: () => (archive = Buffer.concat([archive, Buffer.from('x')])),
    refusals,
    asked: () => asked,
  };
}

test('deps.policy: a pinned program with a wrong digest is neither kept nor run', async (t) => {
  const dir = scratchDir(t);
  const cache = join(dir, 'cache');
  const { tool, change } = await fakeTool(t, dir);
  const options = { tools: [tool], cache };
  assert.throws(() => toolPath('gitleaks', options), /missing/);
  await fetchTool(tool, cache);
  assert.equal(execFileSync(toolPath('gitleaks', options), { encoding: 'utf8' }), 'ran\n');

  const archive = join(cache, `gitleaks-0.0.1-${tool.platform}.archive`);
  writeFileSync(archive, 'changed');
  assert.throws(() => toolPath('gitleaks', options), /wrong SHA-256, not run/);
  change();
  await assert.rejects(fetchTool(tool, cache), /wrong SHA-256, not kept/);
  assert.equal(readFileSync(archive, 'utf8'), 'changed');
});

test('deps.policy: a download is tried again when the server has no answer, and never for another file', async (t) => {
  const dir = scratchDir(t);
  const { tool, change, refusals, asked } = await fakeTool(t, dir);
  let from = 0;
  const asks = (): number => {
    const more = asked() - from;
    from = asked();
    return more;
  };
  refusals.push(403, 429, 503);
  await fetchTool(tool, join(dir, 'later'), [0, 0, 0]);
  assert.equal(asks(), 4, 'the fourth try brings it');
  assert.match(toolPath('gitleaks', { tools: [tool], cache: join(dir, 'later') }), /gitleaks$/);

  const cache = join(dir, 'never');
  refusals.push(403, 403, 403, 403);
  await assert.rejects(fetchTool(tool, cache, [0, 0]), /answered 403/);
  assert.equal(asks(), 3, 'not for ever');
  refusals.length = 0;
  refusals.push(404);
  await assert.rejects(fetchTool(tool, cache, [0, 0]), /answered 404/);
  assert.equal(asks(), 1, 'what is not there does not come by asking');
  change();
  await assert.rejects(fetchTool(tool, cache, [0, 0]), /wrong SHA-256, not kept/);
  assert.equal(asks(), 1, 'another file is refused at once');
  const nobody = { ...tool, url: 'http://127.0.0.1:1/gitleaks.tar.gz' };
  await assert.rejects(fetchTool(nobody, cache, [0]), /127\.0\.0\.1:1\/gitleaks\.tar\.gz: /);
  assert.ok(!existsSync(cache), 'nothing is kept of any of them');
});

test('deps.policy: every pinned program has an https address and a digest for each platform', () => {
  for (const tool of pinnedTools()) {
    assert.match(tool.url, /^https:\/\/(github\.com|nodejs\.org|huggingface\.co)\//);
    assert.match(tool.sha256, /^[0-9a-f]{64}$/);
    assert.ok(tool.url.includes(tool.version));
  }
});

test('deps.vulns: high and critical count, a live exception lifts one version, a broken answer is no pass', () => {
  const advisory = (severity: string) => ({ module_name: 'a', severity, findings: [{ version: '1.0.0' }] });
  const audit = JSON.stringify({
    advisories: { 1: advisory('high'), 2: advisory('moderate'), 3: advisory('critical') },
  });
  const exception = { package: 'a', version: '1.0.0', reason: 'not reachable', expires: '2026-12-31' };
  assert.equal(checkAudit(audit, [], '2026-12-23').length, 2);
  assert.equal(checkAudit(audit, [exception], '2026-12-23').length, 0);
  assert.equal(checkAudit(audit, [exception], '2027-01-01').length, 2);
  assert.equal(checkAudit(audit, [{ ...exception, version: '1.0.1' }], '2026-12-23').length, 2);
  assert.throws(() => checkAudit('{"error":{"code":"x"}}', [], '2026-12-23'));
});

test('deps.vulns: a fault that the maker published about our relay counts for the versions that have it', () => {
  const advisory = (range: string, patched: string, severity: string | null = 'high') => ({
    ghsa_id: 'GHSA-x',
    severity,
    vulnerabilities: [
      { package: { name: 'iroh-relay' }, vulnerable_version_range: range, patched_versions: patched },
    ],
  });
  const finds = (version: string, ...list: object[]) =>
    checkMaker('iroh-relay', JSON.stringify(list), version, [], '2026-12-25').length;
  const older = advisory('>= 0.91.0, <= 1.4.1', '1.4.2');
  for (const [version, count] of [
    ['1.4.1', 1],
    ['1.4.2', 0],
    ['1.10.0', 0],
    ['0.90.9', 0],
  ] as const)
    assert.equal(finds(version, older), count, version);
  assert.equal(finds('1.5.9', advisory('< 1.6.0', '1.6.0')), 1);
  assert.equal(finds('1.6.0', advisory('< 1.6.0', '1.6.0')), 0);
  // As the maker wrote one: no end, but the version that repaired it.
  assert.equal(finds('1.7.0', advisory('>= 1.4.2', '1.5')), 0);
  assert.equal(finds('1.4.9', advisory('>= 1.4.2', '1.5')), 1);
  assert.equal(finds('1.7.0', advisory('>= 1.4.2', '')), 1);
  assert.equal(finds('1.7.0', advisory('every one', '')), 1);
  assert.equal(finds('1.4.1', { ...older, severity: 'medium' }), 0);
  assert.equal(finds('1.4.1', { ...older, severity: null }), 1);
  assert.equal(finds('1.7.0', { ...older, vulnerabilities: null }), 0);
  const exception = {
    package: 'iroh-relay',
    version: '1.4.1',
    reason: 'not reachable',
    expires: '2026-12-31',
  };
  assert.equal(
    checkMaker('iroh-relay', JSON.stringify([older]), '1.4.1', [exception], '2026-12-25').length,
    0,
  );
  assert.throws(() => checkMaker('iroh-relay', '{"message":"limit"}', '1.7.0', [], '2026-12-25'), /no list/);
});

test('deps.vulns: the version of the relay is read from its image', () => {
  assert.match(relayVersion(readFileSync(join(ROOT, 'relay/Dockerfile'), 'utf8')), /^\d+\.\d+\.\d+$/);
  assert.throws(() => relayVersion('FROM scratch\n'), /names no version/);
});

const resolvedLink = readFileSync(join(ROOT, 'apps/shared/Packages/XinuLink/Package.resolved'), 'utf8');

test('deps.vulns: the link versions agree with the pinned inputs', () => {
  const manifest = readFileSync(join(ROOT, 'apps/shared/Packages/XinuLink/Package.swift'), 'utf8');
  assert.match(manifest, /iroh-ffi\.git",\s+revision: "[0-9a-f]{40}"/);
  const { ffi, iroh, noq } = linkVersions(manifest, resolvedLink);
  // Up to these any stranger can end a program that listens (GHSA-58v7-prvq-5462).
  for (const [version, last] of [
    [ffi, '1.2.0'],
    [noq, '1.5.9'],
  ] as const)
    assert.ok(version.localeCompare(last, 'en', { numeric: true }) > 0, version);
  // Both ends of one relay are of one version of the maker.
  assert.equal(iroh, relayVersion(readFileSync(join(ROOT, 'relay/Dockerfile'), 'utf8')));
  // `relay/test/sealed.sh` proves with the program of the spike what holds for the apps.
  const spike = readFileSync(join(ROOT, 'spikes/E22/link/Package.swift'), 'utf8');
  assert.ok(spike.includes(`iroh-ffi.git", exact: "${ffi}"`));
  assert.throws(() => linkVersions('let package = Package()', resolvedLink), /does not say which version/);
});

test('deps.vulns: changing a comment cannot change the pinned versions', () => {
  const manifest = readFileSync(join(ROOT, 'apps/shared/Packages/XinuLink/Package.swift'), 'utf8');
  assert.throws(() => linkVersions(manifest, '{"pins":[]}'));
  const misleading = '// iroh-ffi 9.8.7 (iroh 9.8.7, noq 9.8.7)\n' + manifest;
  assert.deepEqual(linkVersions(misleading, resolvedLink), { ffi: '2.0.0', iroh: '1.7.0', noq: '1.7.0' });
  assert.throws(() =>
    linkVersions(
      manifest.replace(/revision: "[a-f0-9]{40}"/, 'revision: "' + '0'.repeat(40) + '"'),
      resolvedLink,
    ),
  );
});

test('deps.vulns: notices continue past the first page for each maker', async (t) => {
  t.mock.method(globalThis, 'fetch', (input: string) => {
    const page = Number(new URL(input).searchParams.get('page') ?? '1');
    return Promise.resolve(
      Response.json([{ page }], {
        headers: page === 1 ? { link: '<' + input + '&page=2>; rel="next"' } : {},
      }),
    );
  });
  const answers = await makersAnswers();
  for (const answer of Object.values(answers))
    assert.deepEqual(JSON.parse(answer), [{ page: 1 }, { page: 2 }]);
});
