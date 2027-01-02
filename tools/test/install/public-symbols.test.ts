import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { parse as parseYaml } from 'yaml';
import { ROOT } from '../../src/lib.ts';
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

/** Builds a program out of these lines, with the frameworks that it asks for. */
function built(t: TestContext, source: string, ...frameworks: string[]): string {
  const folder = scratchDir(t);
  const [file, program] = [join(folder, 'main.m'), join(folder, 'main')];
  writeFileSync(file, source);
  execFileSync('/usr/bin/xcrun', [
    ...['--sdk', 'macosx', 'clang', ...frameworks.flatMap((name) => ['-framework', name])],
    ...['-o', program, file],
  ]);
  return program;
}

test('public_symbols: in a built program the hidden class is found and the public one is not', mac, (t) => {
  const using = (name: string): string =>
    built(
      t,
      `#import <Foundation/Foundation.h>
@interface ${name} : NSObject
@end
int main(void) { return [${name} class] == nil; }
`,
      ...['Foundation', 'Virtualization'],
    );
  assert.deepEqual(publicSymbolProblems([using('VZVirtualMachine')]), []);
  const hidden = using('_VZVNCServer');
  assert.deepEqual(publicSymbolProblems([hidden]), [
    `${hidden}: _OBJC_CLASS_$__VZVNCServer from Virtualization`,
  ]);
});

test(
  'public_symbols: a call that a framework inside another one declares passes, and a hidden one of the same does not',
  mac,
  (t) => {
    // The headers of Spotlight lie in Metadata, which lies in CoreServices. The program takes the calls from CoreServices.
    const using = (more: string, call: string): string =>
      built(
        t,
        `#include <CoreServices/CoreServices.h>
${more}
int main(void) { return ${call} == NULL; }
`,
        'CoreServices',
      );
    assert.deepEqual(publicSymbolProblems([using('', 'MDItemCreate(NULL, CFSTR("/"))')]), []);
    const hidden = using('extern void *MDItemCopyAttributesBulk(void);', 'MDItemCopyAttributesBulk()');
    assert.deepEqual(publicSymbolProblems([hidden]), [
      `${hidden}: _MDItemCopyAttributesBulk from CoreServices`,
    ]);
  },
);

test('public_symbols: the programs of the bot’s Mac have the line and the clock of HelperCore, and no other part of it', () => {
  const read = (path: string): string => readFileSync(join(ROOT, 'apps/mac', path), 'utf8');
  const { targets } = parseYaml(read('project.yml')) as {
    targets: Record<string, { dependencies?: { package?: string; product?: string }[] }>;
  };
  for (const name of ['XinuVM', 'XinuGuest'])
    assert.deepEqual(
      targets[name]?.dependencies?.filter((d) => d.package !== 'OwnMac'),
      [{ package: 'HelperCore', product: 'HostLine' }],
      name,
    );
  const swift = read('Packages/OwnMac/Package.swift');
  const parts = swift.slice(swift.indexOf('targets: ['), swift.indexOf('.testTarget('));
  assert.deepEqual(
    new Set(parts.match(/\.product\([^)]*\)/g)),
    new Set(['.product(name: "HostLine", package: "HelperCore")']),
  );
  assert.match(read('Packages/HelperCore/Package.swift'), /\.target\(name: "HostLine", path: "HostLine"\)/);
});
