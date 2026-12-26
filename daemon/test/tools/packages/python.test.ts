import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitOf, markersOf, wheelOf } from '../../../src/tools/packages/python-mac.ts';
import { requirementOf } from '../../../src/tools/packages/python-requirements.ts';
import { comparePython, fitsAll, specifiersOf } from '../../../src/tools/packages/python-versions.ts';

const PYTHON = { full: '3.9.6', macos: 27, machine: 'arm64' } as const;

test('packages.python: versions stand in the order of Python', () => {
  const rising = [
    ...['1.0.dev1', '1.0a1.dev2', '1.0a1', '1.0a2', '1.0b1', '1.0rc1', '1.0', '1.0+local.1', '1.0+local.2'],
    ...['1.0.post1.dev1', '1.0.post1', '1.0.1', '1.1', '1.10', '2', '1!0.1'],
  ];
  for (const [i, a] of rising.entries())
    for (const [j, b] of rising.entries())
      assert.equal(Math.sign(comparePython(a, b)), Math.sign(i - j), `${a} and ${b}`);
  assert.equal(comparePython('1.0.0', '1'), 0);
  assert.equal(comparePython('1.0-1', '1.0.post1'), 0);
  assert.equal(comparePython('V1.0-RC.1', '1.0c1'), 0);
});

test('packages.python: a specifier lets through what pip lets through', () => {
  for (const [specifier, inside, outside] of [
    ['>=1.0,<2', ['1.0', '1.9.9', '1.0+x'], ['0.9', '2.0', '2.0rc1', '1.0rc1']],
    ['~=1.4.2', ['1.4.2', '1.4.9'], ['1.5', '1.4.1']],
    ['~=1.4', ['1.4', '1.9'], ['2.0', '1.3']],
    ['==1.1.*', ['1.1', '1.1.5', '1.1rc1'], ['1.10', '1.2']],
    ['!=1.1.*', ['1.2', '1.10'], ['1.1.3']],
    ['==1.1', ['1.1', '1.1.0', '1.1+local'], ['1.1.1', '1.1.post1']],
    ['>1.7', ['1.7.1', '1.8'], ['1.7', '1.7.post1', '1.7.0']],
    ['===1.0x', ['1.0x'], ['1.0']],
    ['', ['1'], []],
  ] as const) {
    const all = specifiersOf(specifier) ?? assert.fail(specifier);
    for (const v of inside) assert.equal(fitsAll(v, all), true, `${v} is in ${specifier}`);
    for (const v of outside) assert.equal(fitsAll(v, all), false, `${v} is not in ${specifier}`);
  }
  for (const broken of ['=1', '~=1', '>=x', '1.0', '>=1 <2'])
    assert.equal(specifiersOf(broken), null, broken);
});

test('packages.python: what a package needs, and when', () => {
  const env = markersOf(PYTHON);
  for (const [line, name, counts] of [
    ['Foo_Bar.baz>=1', 'foo-bar-baz', true],
    ['idna (>=2.5,<4)', 'idna', true],
    ["tomli>=1; python_version < '3.11'", 'tomli', true],
    ["tomli>=1; python_version < '3.9'", 'tomli', false],
    ['win; sys_platform == "win32"', 'win', false],
    ['x; (os_name == "nt" or sys_platform == "darwin") and python_full_version >= "3.9.1"', 'x', true],
    ['x; platform_machine in "arm64 aarch64"', 'x', true],
    ['x; platform_machine not in "arm64 aarch64"', 'x', false],
    ['x; extra == "socks"', 'x', false],
  ] as const) {
    const r = requirementOf(line) ?? assert.fail(line);
    assert.equal(r.name, name, line);
    assert.equal(r.counts(env, []), counts, line);
  }
  assert.equal(requirementOf('x; extra == "socks"')?.counts(env, ['socks']), true);
  assert.deepEqual(requirementOf('x[A_b, c]>1')?.extras, ['a-b', 'c']);
  for (const broken of [
    ...[
      'x @ https://a.example/x.whl',
      '-e .',
      'x; python_version',
      'x; (os_name == "a"',
      '--index-url https://a.example',
    ],
    ...['x; os_name = "a"', `x${' '.repeat(3000)}`, ''],
  ])
    assert.equal(requirementOf(broken), null, broken.slice(0, 60));
});

test('packages.python: only a file that this Python can load is taken', () => {
  const fit = (file: string): number | null => fitOf(wheelOf(file) ?? assert.fail(file), PYTHON);
  const exact = fit('a_b-1.0-cp39-cp39-macosx_11_0_arm64.whl') ?? 0;
  const stable = fit('a_b-1.0-cp37-abi3-macosx_10_9_universal2.whl') ?? 0;
  const plain = fit('a_b-1.0-2-py2.py3-none-any.whl') ?? 0;
  assert.ok(exact > stable && stable > plain && plain > 0);
  for (const file of [
    ...['a-1-cp310-cp310-macosx_11_0_arm64.whl', 'a-1-cp310-abi3-macosx_11_0_arm64.whl'],
    ...['a-1-cp39-cp39-macosx_11_0_x86_64.whl', 'a-1-cp39-cp39-macosx_99_0_arm64.whl'],
    ...['a-1-cp39-cp39-manylinux_2_17_aarch64.whl', 'a-1-py2-none-any.whl'],
  ])
    assert.equal(fit(file), null, file);
  for (const file of ['a-1.tar.gz', '../a-1-py3-none-any.whl', 'a/b-1-py3-none-any.whl', 'x.whl'])
    assert.equal(wheelOf(file), null, file);
});
