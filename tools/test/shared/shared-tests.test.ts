import assert from 'node:assert/strict';
import { globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { parse } from 'yaml';
import { ROOT } from '../../src/lib.ts';
import { missing, sharedPart, testTargets, workspace } from '../../src/shared-tests.ts';
import { NO_LANE_FILE, scratchDir } from '../helpers.ts';

/** A tree with these packages, each with the text of its `Package.swift`. */
function packages(t: TestContext, texts: Record<string, string>): string {
  const root = scratchDir(t);
  for (const [name, text] of Object.entries(texts)) {
    mkdirSync(join(root, 'apps/shared/Packages', name), { recursive: true });
    writeFileSync(join(root, 'apps/shared/Packages', name, 'Package.swift'), text);
  }
  return root;
}

test('shared: the scheme holds every folder of tests of every shared package', () => {
  const targets = testTargets(ROOT);
  const folders = globSync('apps/shared/Packages/*/Tests/*/', { cwd: ROOT })
    .filter((f) => globSync('**/*.swift', { cwd: join(ROOT, f) }).length > 0)
    .map((f) => `${basename(dirname(dirname(f)))}/${basename(f)}`);
  assert.ok(folders.length >= 11);
  assert.deepEqual(targets.map((t) => `${t.package}/${t.name}`).sort(), folders.sort());
  const [list = '', scheme = ''] = Object.values(workspace(targets));
  for (const { package: name, name: target } of targets) {
    assert.ok(list.includes(`"group:Packages/${name}"`), name);
    assert.match(
      scheme,
      new RegExp(`skipped="NO"[^\\n]*BlueprintIdentifier="${target}"[^\\n]*"container:Packages/${name}"`),
    );
  }
});

test('shared: each platform runs every target once and builds the server tests on the Mac', () => {
  const targets = [...testTargets(ROOT), { package: 'Next', name: 'NextTests' }];
  for (const place of ['mac', 'phone']) {
    const core = sharedPart(targets, place);
    const views = sharedPart(targets, place + '_views');
    assert.deepEqual([...core, ...views].map((t) => t.name).sort(), targets.map((t) => t.name).sort());
    assert.ok(core.some((t) => t.name === 'XinuSyncTests'));
    assert.ok(core.some((t) => t.name === 'NextTests'));
    assert.ok(views.some((t) => t.package === 'XinuFeatures'));
    assert.ok(core.some((t) => t.package === 'XinuKit'));
  }
  assert.deepEqual(sharedPart(targets, undefined), targets);
  assert.throws(() => sharedPart(targets, 'other'), /unknown/);
  assert.throws(() => sharedPart([], 'phone'), /empty/);
});

test('shared: a package without tests, or with one that cannot be read, stops the check', (t) => {
  const good = '.testTarget(name: "ATests", dependencies: ["A"])';
  assert.deepEqual(testTargets(packages(t, { A: good })), [{ package: 'A', name: 'ATests' }]);
  assert.throws(() => testTargets(packages(t, { A: good, B: '.target(name: "B")' })), /B\/Package\.swift/);
  assert.throws(() => testTargets(packages(t, { A: `// ${good}` })), /A\/Package\.swift/);
  assert.throws(() => testTargets(packages(t, { A: `${good}, .testTarget(name: named)` })), /A\/Package/);
  assert.throws(() => testTargets(packages(t, {})), /no package/);
});

test('shared: a target or a suite in which no test passed is named', () => {
  const one = (name: string, suite: string, result: string): object => ({
    name,
    nodeType: 'Unit test bundle',
    children: [
      { name: suite, nodeType: 'Test Suite', children: [{ name: 'a()', nodeType: 'Test Case', result }] },
    ],
  });
  const testNodes = [one('ATests', 'First', 'Passed'), one('BTests', 'Second', 'Skipped')];
  const result = { testNodes: [{ name: 'All', nodeType: 'Test Plan', children: testNodes }] };
  assert.deepEqual(missing(result, ['ATests', 'First']), []);
  assert.deepEqual(missing(result, ['ATests', 'BTests', 'Second', 'CTests']), ['BTests', 'Second', 'CTests']);
  assert.deepEqual(missing({}, ['ATests']), ['ATests']);
});

test(
  'shared: both workflows run the one scheme, try the client against the server and look what ran',
  { skip: NO_LANE_FILE },
  () => {
    for (const file of ['lane.yml', 'mac.yml']) {
      const flow = parse(readFileSync(join(ROOT, '.github/workflows', file), 'utf8')) as {
        jobs: { shared: { steps: { run?: string; env?: Record<string, string> }[] } };
      };
      const { steps } = flow.jobs.shared;
      const all = steps.findIndex((s) => s.run?.includes('shared-tests.ts write'));
      assert.match(
        steps[all]?.run ?? '',
        /xcodebuild test [\s\S]*-scheme All[\s\S]*shared-tests\.ts ran "\S+"\n?$/,
        file,
      );
      if (file === 'mac.yml') {
        assert.match(steps[all]?.run ?? '', /export SHARED_PART="\$PLACE"/);
        assert.match(steps[all]?.run ?? '', /\[\[ \$PLACE == mac\* \]\]/);
        assert.match(
          steps[all]?.run ?? '',
          /\*_views \]\] \|\| export TEST_RUNNER_SWT_EXPERIMENTAL_MAXIMUM_PARALLELIZATION_WIDTH=1/,
        );
      }
      const server = steps[all + 1];
      assert.match(
        server?.run ?? '',
        /-only-testing:XinuSyncTests\/AgainstAServer[\s\S]*ran "\S+" AgainstAServer/,
        file,
      );
      assert.match(server?.env?.['TEST_RUNNER_XINU_SERVER'] ?? '', /mac-server\.ts$/, file);
    }
  },
);
