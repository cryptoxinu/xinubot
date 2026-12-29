import { globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { ROOT, isMain } from './lib.ts';

/**
 * The tests of all shared packages in one workspace with one scheme. Asked for one after another, `xcodebuild` built the
 * packages below each of them again and started the simulator again, eleven times.
 */
const WORKSPACE = 'apps/shared/All.xcworkspace';
const PACKAGES = 'apps/shared/Packages';

export interface Target {
  package: string;
  name: string;
}

/** Every test target of every package. Throws for a package without one, so that none is left out unseen. */
export function testTargets(root: string): Target[] {
  const found = globSync(`${PACKAGES}/*/Package.swift`, { cwd: root })
    .sort()
    .flatMap((file) => {
      const text = readFileSync(join(root, file), 'utf8').replace(/^\s*\/\/.*$/gm, '');
      const targets = [...text.matchAll(/\.testTarget\(\s*name:\s*"(\w+)"/g)];
      if (targets.length === 0 || targets.length !== text.match(/\btestTarget\b/g)?.length)
        throw new Error(`${file}: a test target that cannot be read, or none`);
      return targets.map(([, name = '']) => ({ package: basename(dirname(file)), name }));
    });
  if (found.length === 0) throw new Error('no package');
  return found;
}

/**
 * On the hosted simulator the feature tests took fourteen minutes and the kit nine.
 * On a Mac the two took nine each, so the rooms and Look go beside the features.
 * New packages stay with the core, including the client used by the server check.
 */
export function sharedPart(targets: Target[], place: string | undefined): Target[] {
  if (place === undefined) return targets;
  if (!['mac', 'phone', 'mac_views', 'phone_views'].includes(place)) {
    throw new Error(`unknown shared part: ${place}`);
  }
  const views = place.startsWith('mac') ? ['XinuFeatures', 'XinuRooms', 'Look'] : ['XinuFeatures'];
  const part = targets.filter((t) => views.includes(t.package) === place.endsWith('_views'));
  if (part.length === 0) throw new Error(`empty shared part: ${place}`);
  return part;
}

/** What Xcode reads, by path. */
export function workspace(targets: readonly Target[]): Record<string, string> {
  const head = '<?xml version="1.0" encoding="UTF-8"?>\n';
  const packages = [...new Set(targets.map((t) => t.package))];
  const refs = packages.map((p) => `  <FileRef location="group:Packages/${p}"></FileRef>\n`).join('');
  const reference = (t: Target): string =>
    `<BuildableReference BuildableIdentifier="primary" BlueprintIdentifier="${t.name}" BuildableName="${t.name}" ` +
    `BlueprintName="${t.name}" ReferencedContainer="container:Packages/${t.package}"></BuildableReference>`;
  const tests = targets.map(
    (t) => `      <TestableReference skipped="NO" parallelizable="NO">${reference(t)}</TestableReference>\n`,
  );
  return {
    [`${WORKSPACE}/contents.xcworkspacedata`]: `${head}<Workspace version="1.0">\n${refs}</Workspace>\n`,
    [`${WORKSPACE}/xcshareddata/xcschemes/All.xcscheme`]: `${head}<Scheme LastUpgradeVersion="2700" version="1.7">
  <BuildAction parallelizeBuildables="YES" buildImplicitDependencies="YES"></BuildAction>
  <TestAction buildConfiguration="Debug" shouldUseLaunchSchemeArgsEnv="YES">
    <Testables>
${tests.join('')}    </Testables>
  </TestAction>
</Scheme>
`,
  };
}

interface Node {
  nodeType?: string;
  name?: string;
  result?: string;
  children?: Node[];
}

/**
 * What is missing in `xcresulttool get test-results tests`: a target in which no test passed, or one of the suites asked
 * for by name. `xcodebuild` tells a test that failed; it does not tell one that it never found or skipped.
 */
export function missing(result: { testNodes?: Node[] }, wanted: readonly string[]): string[] {
  const ran = new Set<string>();
  const walk = (node: Node, above: readonly string[]): void => {
    if (node.nodeType === 'Test Case' && node.result === 'Passed') above.forEach((name) => ran.add(name));
    for (const child of node.children ?? []) walk(child, [...above, node.name ?? '']);
  };
  for (const node of result.testNodes ?? []) walk(node, []);
  return wanted.filter((name) => !ran.has(name));
}

if (isMain(import.meta.url)) {
  const [what, file = '', ...suites] = process.argv.slice(2);
  const targets = sharedPart(testTargets(ROOT), process.env['SHARED_PART']);
  if (what === 'write') {
    for (const [path, text] of Object.entries(workspace(targets))) {
      mkdirSync(dirname(join(ROOT, path)), { recursive: true });
      writeFileSync(join(ROOT, path), text);
    }
    console.log(`${WORKSPACE}: ${targets.map((t) => t.name).join(', ')}`);
  } else if (what === 'ran') {
    const wanted = suites.length > 0 ? suites : targets.map((t) => t.name);
    const none = missing(JSON.parse(readFileSync(file, 'utf8')) as { testNodes?: Node[] }, wanted);
    if (none.length > 0) throw new Error(`no test passed in: ${none.join(', ')}`);
    console.log(`tests passed in each of: ${wanted.join(', ')}`);
  } else {
    throw new Error('write, or ran <file> [suite...]');
  }
}
