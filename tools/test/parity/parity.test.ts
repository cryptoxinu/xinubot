import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { ROOT } from '../../src/lib.ts';
import { runTool, scratchDir } from '../helpers.ts';

const BRIEF = 'docs/plan/lanes/L35-mac-app.md';
const EXCEPTIONS = 'apps/shared/parity-exceptions.json';
const VIEW = 'apps/shared/Packages/XinuCards/Sources/XinuCards/View.swift';
const COMPAT = 'apps/shared/Packages/XinuPlatform/Sources/Compat/Compat.swift';

function tree(t: TestContext, files: Record<string, string>): string {
  const dir = scratchDir(t);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
}

test('parity.repo: both checks pass on this repository', () => {
  for (const script of ['check-seams.ts', 'check-parity.ts']) {
    const run = runTool(script);
    assert.equal(run.status, 0, run.output);
  }
});

test('parity.seams: a platform is named only in Compat and in tests', (t) => {
  const lines = [
    '#if os(macOS)',
    '#elseif canImport(UIKit)',
    'import AppKit',
    '  @preconcurrency import UIKit',
  ];
  for (const line of lines) {
    const run = runTool('check-seams.ts', [tree(t, { [VIEW]: `import SwiftUI\n${line}\n` })]);
    assert.equal(run.status, 1, line);
    assert.match(run.output, /platform .*View\.swift:2/);
    const allowed = tree(t, {
      [COMPAT]: `${line}\n`,
      'apps/shared/Packages/XinuSync/Tests/XinuSyncTests/ServerTests.swift': `${line}\n`,
      [VIEW]: `// ${line}\n#if DEBUG\n#endif\n`,
    });
    assert.equal(runTool('check-seams.ts', [allowed]).status, 0, line);
  }
});

test('parity.seams: no shared package waits for a connection, Compat neither', (t) => {
  for (const file of [VIEW, COMPAT]) {
    const run = runTool('check-seams.ts', [tree(t, { [file]: 'let door = try NWListener(using: .tcp)\n' })]);
    assert.equal(run.status, 1);
    assert.match(run.output, /listener/);
  }
});

test('parity.seams: only the way back of a sign-in listens, and only on this device', (t) => {
  const way = 'apps/shared/Packages/XinuFeatures/Sources/Connections/Loopback.swift';
  const own = 'ways.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: place)\n';
  const door = 'let door = try NWListener(using: ways)\n';
  assert.equal(runTool('check-seams.ts', [tree(t, { [way]: own + door })]).status, 0);
  assert.equal(runTool('check-seams.ts', [tree(t, { [way]: door })]).status, 1, 'open to every device');
  assert.equal(runTool('check-seams.ts', [tree(t, { [VIEW]: own + door })]).status, 1, 'another file');
});

test('parity.exceptions: the list is the table of the brief, row by row', (t) => {
  const brief = readFileSync(join(ROOT, BRIEF), 'utf8');
  const list = readFileSync(join(ROOT, EXCEPTIONS), 'utf8');
  assert.equal(runTool('check-parity.ts', [tree(t, { [BRIEF]: brief, [EXCEPTIONS]: list })]).status, 0);
  const rows = JSON.parse(list) as { why: string }[];
  const changed = [
    rows.slice(1),
    [...rows, rows[0]],
    rows.map((row, i) => (i === 0 ? { ...row, why: 'because' } : row)),
  ];
  for (const other of changed) {
    const dir = tree(t, { [BRIEF]: brief, [EXCEPTIONS]: JSON.stringify(other) });
    assert.equal(runTool('check-parity.ts', [dir]).status, 1);
  }
  assert.equal(
    runTool('check-parity.ts', [tree(t, { [BRIEF]: '# No table\n', [EXCEPTIONS]: '[]' })]).status,
    1,
  );
});

test('parity.registry: an app registers nothing of its own', (t) => {
  const files = { [BRIEF]: readFileSync(join(ROOT, BRIEF), 'utf8'), [EXCEPTIONS]: '' };
  files[EXCEPTIONS] = readFileSync(join(ROOT, EXCEPTIONS), 'utf8');
  for (const app of ['apps/ios', 'apps/mac-client']) {
    const run = runTool('check-parity.ts', [
      tree(t, { ...files, [`${app}/App/Own.swift`]: 'let own = [\n  .card(OwnModule.self)\n]\n' }),
    ]);
    assert.equal(run.status, 1);
    assert.match(run.output, /own-registration .*Own\.swift:2/);
  }
});
