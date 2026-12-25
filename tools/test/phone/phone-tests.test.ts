import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { phoneParts, suites } from '../../src/phone-tests.ts';
import { ROOT } from '../../src/lib.ts';

const source = (name: string, tests: number, more = ''): string =>
  `import XCTest\nfinal class ${name}: DemoCase {\n${'  func testOne() {}\n'.repeat(tests)}}\n${more}`;

/** The parts that the jobs of a workflow run. */
function partsOf(file: string): unknown {
  const flow = parse(readFileSync(join(ROOT, '.github/workflows', file), 'utf8')) as {
    jobs: { phone: { strategy: { matrix: { part: unknown } }; steps: { run?: string }[] } };
  };
  const { strategy, steps } = flow.jobs.phone;
  assert.ok(
    steps.some((s) => s.run?.includes('node tools/src/phone-tests.ts "$PART"')),
    `${file} asks for its part`,
  );
  return strategy.matrix.part;
}

test('the parts that the workflows run hold every test of the phone once', () => {
  const all = suites(ROOT).map((s) => `XinuPhoneUITests/${s.name}`);
  assert.ok(all.length >= 10);
  for (const file of ['lane.yml', 'mac.yml']) {
    const parts = partsOf(file) as string[];
    const ran = parts.flatMap((part) => phoneParts(ROOT, part));
    assert.deepEqual([...ran].sort(), ['XinuPhoneTests', ...all].sort(), file);
  }
});

test('the project has no other tests than these two bundles', () => {
  const project = parse(readFileSync(join(ROOT, 'apps/ios/project.yml'), 'utf8')) as {
    schemes: { XinuPhone: { test: { targets: string[] } } };
  };
  assert.deepEqual(project.schemes.XinuPhone.test.targets, ['XinuPhoneTests', 'XinuPhoneUITests']);
});

test('each job with a simulator starts it before anything else, so that nothing waits for it later', () => {
  type Steps = { uses?: string }[];
  const steps = (file: string, job: string): Steps =>
    (
      parse(readFileSync(join(ROOT, '.github/workflows', file), 'utf8')) as {
        jobs: Record<string, { steps: Steps }>;
      }
    ).jobs[job]?.steps ?? [];
  for (const [file, job] of [
    ['lane.yml', 'phone'],
    ['mac.yml', 'phone'],
    ['mac.yml', 'shared'],
  ] as const)
    assert.equal(steps(file, job)[1]?.uses, './.github/actions/simulator', `${file} ${job}`);
});

test('no part takes much longer than another', () => {
  const seconds = new Map(suites(ROOT).map((s) => [`XinuPhoneUITests/${s.name}`, s.seconds]));
  const parts = (partsOf('lane.yml') as string[]).map((part) =>
    phoneParts(ROOT, part).reduce((sum, name) => sum + (seconds.get(name) ?? 0), 0),
  );
  assert.ok(Math.max(...parts) <= 1.5 * Math.min(...parts), `${parts.join(', ')} seconds`);
});

test('a test that no part would run stops the check', () => {
  const read = (files: Record<string, string>) => () => suites(ROOT, files);
  assert.deepEqual(
    read({ 'A.swift': source('AUITests', 2) })().map((s) => [s.name, s.tests]),
    [['AUITests', 2]],
  );
  // Tests outside of a class that is found, a second class in the file and a class without a test.
  assert.throws(read({ 'A.swift': source('AUITests', 1).replace('final class', 'struct') }), /A\.swift/);
  assert.throws(read({ 'A.swift': source('AUITests', 1, source('BUITests', 1)) }), /A\.swift/);
  assert.throws(
    read({ 'A.swift': source('AUITests', 1, 'extension AUITests { func testB() {} }') }),
    /A\.swift/,
  );
  assert.throws(read({ 'A.swift': source('AUITests', 0) }), /A\.swift/);
  assert.throws(read({}), /no test/);
});

test('a part is one of a few', () => {
  for (const part of ['0/2', '3/2', '2', '', '1/99']) assert.throws(() => phoneParts(ROOT, part));
});
