import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** What a program takes from Apple that no header of Apple declares (`public_symbols`, docs/plan/lanes/L60-own-mac.md). */

/** One name that a program links, and the library it takes it from. */
interface Linked {
  name: string;
  from: string;
}

/** Ways to a class or a call by its name alone. A program with one of them could use anything unseen. */
const BY_NAME = [
  ...['_dlopen', '_dlsym', '_NSClassFromString', '_NSSelectorFromString', '_objc_getClass'],
  ...['_objc_getRequiredClass', '_objc_lookUpClass', '_sel_registerName'],
];
const LINKED = /^\s*\(undefined\) (?:weak )?external (\S+) \((?:weak )?from (.+)\)$/;
const CLASS = /^_OBJC_(?:CLASS|METACLASS|EHTYPE)_\$_/;
/** What Swift brings along. Its compiler sees only what an interface of Apple declares. */
const SWIFT = /^_+(?:\$[sS]|swift_)/;
/** What the compiler writes for a constant text, list or number. */
const CONSTANT = /^_(?:__CFConstantStringClassReference|__NS\w+0__struct|OBJC_CLASS_\$_NSConstant\w+)$/;
/**
 * Names that stand whole in no header, each from its one library. Apple's headers put `OS_dispatch_queue` and
 * `OS_dispatch_source` together with a macro (dispatch/queue.h and source.h, os/object.h), and the last is the class that
 * the compiler of Swift sets above each class without another one above it.
 */
const PUT_TOGETHER: readonly string[] = [
  '_OBJC_CLASS_$_OS_dispatch_queue from libSystem',
  '_OBJC_CLASS_$_OS_dispatch_source from libSystem',
  '_OBJC_CLASS_$__TtCs12_SwiftObject from libswiftCore',
  '_OBJC_METACLASS_$__TtCs12_SwiftObject from libswiftCore',
];

/** The answer of `nm -u -m`, read strictly: a line of another form is an error, not one symbol less. */
export function linkedIn(text: string): Linked[] {
  const lines = text.split('\n').filter((line) => line.trim() !== '');
  if (lines.length === 0) throw new Error('nm names no linked symbol');
  return lines.map((line) => {
    const [, name, from] = LINKED.exec(line) ?? [];
    if (name === undefined || from === undefined) throw new Error(`a line of nm that nobody knows: ${line}`);
    return { name, from };
  });
}

/**
 * The names of `linked` that `declared` does not hold. The names of the C library and of the Objective-C runtime are
 * left out, because the compiler itself writes calls into them that stand in no header.
 */
export function undeclared(
  linked: readonly Linked[],
  frameworks: ReadonlySet<string>,
  declared: ReadonlySet<string>,
): string[] {
  return linked
    .filter(({ name, from }) => {
      if (BY_NAME.includes(name)) return true;
      if (SWIFT.test(name) || CONSTANT.test(name) || PUT_TOGETHER.includes(`${name} from ${from}`))
        return false;
      const word = CLASS.test(name) ? name.replace(CLASS, '') : name.slice(1);
      return (CLASS.test(name) || frameworks.has(from)) && !declared.has(word);
    })
    .map(({ name, from }) => `${name} from ${from}`);
}

/** Every word in the headers of a folder. */
function wordsIn(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.h'))
    .flatMap((file) => readFileSync(join(folder, file), 'utf8').match(/\w+/g) ?? []);
}

/** The folders of a framework's public headers, with those of each framework inside it: CoreServices holds Metadata. */
function headersOf(framework: string): string[] {
  const inside = join(framework, 'Frameworks');
  const nested = existsSync(inside) ? readdirSync(inside).filter((name) => name.endsWith('.framework')) : [];
  const own = join(framework, 'Headers');
  return [...(existsSync(own) ? [own] : []), ...nested.flatMap((name) => headersOf(join(inside, name)))];
}

/** Looks at built programs with the tools and the headers of Xcode. Empty: they use only what Apple declares. */
export function publicSymbolProblems(programs: readonly string[]): string[] {
  const run = (...args: string[]): string =>
    execFileSync('/usr/bin/xcrun', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const sdk = run('--sdk', 'macosx', '--show-sdk-path').trim();
  const place = join(sdk, 'System/Library/Frameworks');
  return programs.flatMap((program) => {
    const linked = linkedIn(run('nm', '-u', '-m', program));
    const libraries = run('otool', '-L', program).split('\n').slice(1);
    // The classes of Foundation lie in CoreFoundation, so its headers always count.
    const names = [...new Set([...linked.map((o) => o.from), 'Foundation'])];
    const frameworks = new Set(names.filter((name) => existsSync(join(place, `${name}.framework`))));
    const headers = [...frameworks].flatMap((name) => headersOf(join(place, `${name}.framework`)));
    const words = [...headers, join(sdk, 'usr/include/objc')];
    const declared = new Set(words.flatMap(wordsIn));
    return [
      ...libraries.filter((line) => line.includes('/PrivateFrameworks/')).map((line) => line.trim()),
      ...undeclared(linked, frameworks, declared),
    ].map((line) => `${program}: ${line}`);
  });
}
