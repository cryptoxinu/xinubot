import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { phoneParts, pieces, suites } from '../../src/phone-tests.ts';
import { ROOT } from '../../src/lib.ts';
import { NO_LANE_FILE, runTool, scratchDir } from '../helpers.ts';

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

test('the parts that the workflows run hold every test of the phone once', { skip: NO_LANE_FILE }, () => {
  const all = pieces(ROOT).map((piece) => piece.name);
  const ids = suites(ROOT).flatMap(({ name, tests }) => {
    const whole = `XinuPhoneUITests/${name}`;
    const each = tests.map((one) => `${whole}/${one}`);
    // Whole, or every single test of it, and never both.
    assert.equal(Number(all.includes(whole)) + Number(each.every((id) => all.includes(id))), 1, name);
    return each;
  });
  assert.ok(all.length >= 10 && ids.length >= all.length);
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

test('no part takes much longer than another', { skip: NO_LANE_FILE }, () => {
  const seconds = new Map(pieces(ROOT).map((piece) => [piece.name, piece.seconds]));
  const parts = (partsOf('lane.yml') as string[]).map((part) =>
    phoneParts(ROOT, part).reduce((sum, name) => sum + (seconds.get(name) ?? 0), 0),
  );
  assert.ok(Math.max(...parts) <= 1.2 * Math.min(...parts), `${parts.join(', ')} seconds`);
  // A job may take an hour. A quarter of it goes before the first test, and a red test takes a minute more.
  assert.ok(Math.max(...parts) <= 32 * 60, `${parts.join(', ')} seconds: one more part is needed`);
});

test('a test that no part would run stops the check', () => {
  const read = (files: Record<string, string>) => () => suites(ROOT, files);
  assert.deepEqual(
    read({ 'A.swift': source('AUITests', 2) })().map((s) => [s.name, s.tests.length]),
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

test('a part has run only when a test passed in each of its classes', (t) => {
  const file = join(scratchDir(t), 'phone.json');
  const classes = [...new Set(phoneParts(ROOT, '1/9').map((name) => name.split('/')[1] ?? name))];
  const ran = (results: Record<string, string>) => {
    const suite = ([name, result]: [string, string]): object => ({
      name,
      nodeType: 'Test Suite',
      children: [{ name: 'testOne()', nodeType: 'Test Case', result }],
    });
    writeFileSync(file, JSON.stringify({ testNodes: Object.entries(results).map(suite) }));
    return runTool('src/phone-tests.ts', ['1/9', file]);
  };
  const all = Object.fromEntries(classes.map((name) => [name, 'Passed']));
  assert.equal(ran(all).status, 0);
  const [, one = ''] = classes;
  for (const others of [{ ...all, [one]: 'Skipped' }, Object.fromEntries(Object.entries(all).slice(2))]) {
    const { status, output } = ran(others);
    assert.notEqual(status, 0);
    assert.match(output, new RegExp(`no test passed in: .*${one}`));
  }
});
