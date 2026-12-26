import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { linkedIn, publicSymbolProblems, undeclared } from '../../src/public-symbols.ts';
import { scratchDir } from '../helpers.ts';
import { mac } from './lab.ts';

const line = (name: string, from: string): string =>
  `                 (undefined) external ${name} (from ${from})\n`;
const FRAMEWORKS = new Set(['Virtualization', 'Foundation']);
const DECLARED = new Set(['VZVirtualMachine', 'VZErrorDomain', 'NSURL']);
const problems = (...lines: string[]): string[] => undeclared(linkedIn(lines.join('')), FRAMEWORKS, DECLARED);

test('public_symbols: what the headers of Apple declare passes, with what the compiler writes itself', () => {
  assert.deepEqual(
    problems(
      line('_OBJC_CLASS_$_VZVirtualMachine', 'Virtualization'),
      line('_VZErrorDomain', 'Virtualization'),
      line('_OBJC_CLASS_$_NSURL', 'CoreFoundation'),
      line('_$s10Foundation4DataVMa', 'Foundation'),
      line('_swift_retain', 'libswiftCore'),
      line('_objc_retain_x19', 'libobjc.A'),
      line('___CFConstantStringClassReference', 'CoreFoundation'),
      '                 (undefined) weak external _OBJC_CLASS_$_VZVirtualMachine (weak from Virtualization)\n',
    ),
    [],
  );
});

test('public_symbols: a class or call that no header declares is named, and so is each way to one by its name', () => {
  assert.deepEqual(
    problems(
      line('_OBJC_CLASS_$__VZVNCServer', 'Virtualization'),
      line('_VZSomethingHidden', 'Virtualization'),
      line('_OBJC_CLASS_$_SLDisplay', 'SkyLight'),
      line('_dlsym', 'libSystem'),
      line('_NSClassFromString', 'Foundation'),
      line('_getpid', 'libSystem'),
    ),
    [
      '_OBJC_CLASS_$__VZVNCServer from Virtualization',
      '_VZSomethingHidden from Virtualization',
      '_OBJC_CLASS_$_SLDisplay from SkyLight',
      '_dlsym from libSystem',
      '_NSClassFromString from Foundation',
    ],
  );
});

test('public_symbols: four names that no header holds whole pass, from their own library only, and no others of it', () => {
  const four = [
    ['_OBJC_CLASS_$_OS_dispatch_queue', 'libSystem'],
    ['_OBJC_CLASS_$_OS_dispatch_source', 'libSystem'],
    ['_OBJC_CLASS_$__TtCs12_SwiftObject', 'libswiftCore'],
    ['_OBJC_METACLASS_$__TtCs12_SwiftObject', 'libswiftCore'],
  ] as const;
  for (const [name, from] of four) {
    assert.deepEqual(problems(line(name, from)), []);
    assert.deepEqual(problems(line(name, 'libHidden')), [`${name} from libHidden`]);
  }
  const others = [
    ['_OBJC_CLASS_$_OS_dispatch_hidden', 'libSystem'],
    ['_OBJC_CLASS_$__TtCs12_HiddenObject', 'libswiftCore'],
  ] as const;
  for (const [name, from] of others) assert.deepEqual(problems(line(name, from)), [`${name} from ${from}`]);
});

test('public_symbols: an answer of nm in another form is an error, and so is an empty one', () => {
  assert.throws(() => linkedIn('U _VZErrorDomain\n'), /nobody knows: U _VZErrorDomain/);
  assert.throws(() => linkedIn('\n'), /names no linked symbol/);
});

/** A program that uses one class of the framework by its name. */
function program(t: TestContext, name: string): string {
  const folder = scratchDir(t);
  const [source, built] = [join(folder, 'main.m'), join(folder, 'main')];
  writeFileSync(
    source,
    `#import <Foundation/Foundation.h>
@interface ${name} : NSObject
@end
int main(void) { return [${name} class] == nil; }
`,
  );
  execFileSync('/usr/bin/xcrun', [
    ...['--sdk', 'macosx', 'clang', '-framework', 'Foundation', '-framework', 'Virtualization'],
    ...['-o', built, source],
  ]);
  return built;
}

test('public_symbols: in a built program the hidden class is found and the public one is not', mac, (t) => {
  assert.deepEqual(publicSymbolProblems([program(t, 'VZVirtualMachine')]), []);
  const hidden = program(t, '_VZVNCServer');
  assert.deepEqual(publicSymbolProblems([hidden]), [
    `${hidden}: _OBJC_CLASS_$__VZVNCServer from Virtualization`,
  ]);
});
