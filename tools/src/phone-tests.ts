import { globSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { ROOT, isMain } from './lib.ts';
import { missing } from './shared-tests.ts';

/**
 * The tests of the phone in parts, so that several computers share them: the screen tests start the app once for each
 * test, and on a hosted computer all of them together take longer than a job may. A part is made of whole classes.
 */
interface Suite {
  name: string;
  tests: number;
  /** How long it takes on a hosted computer, about. It only decides which part it goes to. */
  seconds: number;
}

/** A test starts the app and looks at one thing. These do more. Means of the runs of Dec 25. */
const USUAL = 25;
const SLOWER: Readonly<Record<string, number>> = {
  AccessibilityUITests: 40,
  ComposerUITests: 35,
  LongTalkUITests: 125,
  ReconnectUITests: 90,
  ScreensUITests: 50,
};

function uiTests(root: string): Record<string, string> {
  const folder = join(root, 'apps/ios/UITests');
  const files = globSync('**/*.swift', { cwd: folder }).sort();
  return Object.fromEntries(files.map((f) => [f, readFileSync(join(folder, f), 'utf8')]));
}

/** Every class with screen tests. Throws when a file holds a test that would be in no part. */
export function suites(root: string, files = uiTests(root)): Suite[] {
  const found = Object.entries(files).flatMap(([file, text]) => {
    const count = (part: string): number => part.match(/\bfunc test\w*\(/g)?.length ?? 0;
    const classes = [...text.matchAll(/^final class (\w+): DemoCase \{\n[\s\S]*?^\}$/gm)];
    const [whole = '', name = ''] = classes[0] ?? [];
    const tests = count(whole);
    if (classes.length > 1 || tests !== count(text) || (classes.length === 1 && tests === 0)) {
      throw new Error(
        `${basename(file)}: every test belongs into the one "final class …: DemoCase" of its file`,
      );
    }
    return tests === 0 ? [] : [{ name, tests, seconds: tests * (SLOWER[name] ?? USUAL) }];
  });
  if (found.length === 0) throw new Error('no test');
  return found;
}

/** What `-only-testing` takes. The longest class goes first, each to the part that has least to do. */
export function phoneParts(root: string, part: string): string[] {
  const [, at = 0, of = 0] = (/^(\d)\/(\d)$/.exec(part) ?? []).map(Number);
  if (at < 1 || at > of) throw new Error('not a valid part, such as 1/2');
  const parts = Array.from({ length: of }, (_, i) => ({
    // The tests without a screen take a second.
    names: i === 0 ? ['XinuPhoneTests'] : [],
    seconds: 0,
  }));
  for (const suite of suites(root).sort((a, b) => b.seconds - a.seconds || (a.name < b.name ? -1 : 1))) {
    const next = parts.reduce((least, p) => (p.seconds < least.seconds ? p : least));
    next.names.push(`XinuPhoneUITests/${suite.name}`);
    next.seconds += suite.seconds;
  }
  const names = parts[at - 1]?.names ?? [];
  if (names.length === 0) throw new Error(`part ${part} has no test`);
  return names;
}

// With the result of its run beside the part: whether a test passed in each class. `xcodebuild` is green without one.
if (isMain(import.meta.url)) {
  const [part = '', file] = process.argv.slice(2);
  const names = phoneParts(ROOT, part);
  if (file === undefined) console.log(names.map((name) => `-only-testing:${name}`).join('\n'));
  else {
    const classes = names.map((name) => basename(name));
    const none = missing(JSON.parse(readFileSync(file, 'utf8')) as Parameters<typeof missing>[0], classes);
    if (none.length > 0) throw new Error(`no test passed in: ${none.join(', ')}`);
    console.log(`tests passed in each of: ${classes.join(', ')}`);
  }
}
