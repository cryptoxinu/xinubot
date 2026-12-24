import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { ROOT } from '../helpers.ts';

const PACKAGE = 'apps/shared/Packages/XinuProtocol';
const COPIED = [
  'proto/schema',
  'proto/gen',
  'proto/fixtures',
  'proto/INVENTORY.md',
  'docs/plan/07-contracts.md',
  'apps/mac/Packages/HelperCore/Sources/Schema',
  `${PACKAGE}/Sources`,
  `${PACKAGE}/Tests`,
];

function copy(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'xinu-proto-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const path of COPIED) cpSync(join(ROOT, path), join(dir, path), { recursive: true });
  return dir;
}

function codegen(root: string, ...args: string[]): { status: number | null; output: string } {
  const script = join(ROOT, 'proto/src/codegen.ts');
  const run = spawnSync(process.execPath, [script, '--root', root, ...args], { encoding: 'utf8' });
  return { status: run.status, output: run.stdout + run.stderr };
}

function edit(root: string, path: string, from: string, to: string): void {
  const text = readFileSync(join(root, path), 'utf8');
  assert.ok(text.includes(from), `${path} has no ${from}`);
  writeFileSync(join(root, path), text.replace(from, to));
}

function fails(root: string, pattern: RegExp): void {
  const { status, output } = codegen(root, '--check');
  assert.equal(status, 1, output);
  assert.match(output, pattern);
}

test('codegen.stale: the committed files are the generated ones', (t) => {
  assert.deepEqual(codegen(copy(t), '--check'), { status: 0, output: 'codegen:check: clean\n' });
});

test('codegen.stale: a one-word schema edit fails, and codegen repairs it', (t) => {
  const root = copy(t);
  edit(root, 'proto/schema/signing.json', '"despite"', '"inspite"');
  fails(root, /stale proto\/gen\/ts\/index\.ts[^]*stale .*Signing\.swift/);
  assert.equal(codegen(root).status, 0);
  assert.equal(codegen(root, '--check').status, 0);
});

test('codegen.stale: an edit by hand and a file too many fail', (t) => {
  const root = copy(t);
  edit(root, `${PACKAGE}/Sources/XinuProtocol/Signing.swift`, 'public struct', 'public  struct');
  writeFileSync(join(root, 'proto/gen/ts/old.ts'), '');
  fails(root, /stale .*Signing\.swift[^]*not-generated proto\/gen\/ts\/old\.ts/);
});

test('inventory.stale: a column without a mark fails', (t) => {
  const root = copy(t);
  edit(root, 'proto/schema/store.json', '"mark": "content"', '"mark": ""');
  fails(root, /mark-missing \w+\.\w+/);
});

test('inventory.stale: a name removed from the contracts fails', (t) => {
  const root = copy(t);
  edit(root, 'docs/plan/07-contracts.md', '`GET /snapshot', '`GET /picture');
  fails(root, /route-not-in-contracts GET \/snapshot/);
});

test('inventory.stale: a name added to the contracts fails', (t) => {
  const root = copy(t);
  edit(root, 'docs/plan/07-contracts.md', '| `push_tokens` |', '| `push_tokens`, `push_topics` |');
  fails(root, /table-missing push_topics/);
});
