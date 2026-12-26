/**
 * Loaded before every test, and before each program of Node that a test starts: nothing here reaches the Trash, the
 * Documents, the Desktop or the Downloads of whoever runs the tests, nor the Xinu Bot that they use. A test has folders
 * of its own under the temporary one, and a Trash of its own. Whoever tries is refused, and the file fails even when the
 * code under test swallows the error; a program that a test started ends at once.
 *
 * `run-tests.ts` loads it for all. The support that opens a store or the tools loads it too, for a file run by itself.
 */
import child, { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { stripTypeScriptTypes, syncBuiltinESMExports } from 'node:module';
import { userInfo } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const CLOSED = ['.Trash', 'Documents', 'Desktop', 'Downloads', 'Library/Application Support/XinuBot'];
/** The program asks the system for the home of the account, so no variable keeps it out of the real Trash. */
const TRASH = /(^|[\s;&|("'`])\/usr\/bin\/trash\b/;

const real = userInfo().homedir;
/** `XINU_TEST_OWNER`: a home that the test of this guard has made, so that it never tries the real one. */
const homes = [real, process.env['XINU_TEST_OWNER'] ?? real];
const closed = homes.flatMap((home) => CLOSED.map((name) => join(home, name).toLowerCase()));
/** A checkout may lie in Documents, and a temporary folder is nobody's. */
const ours = join(import.meta.dirname, '..', '..', '..').toLowerCase();

/** Whether a test may not touch this path. Names count without regard to capitals, as on the disk of a Mac. */
export function isOwners(path: string): boolean {
  const at = resolve(path).toLowerCase();
  const isIn = (folder: string): boolean => at === folder || at.startsWith(`${folder}/`);
  return /\/\.trashes(\/|$)/.test(at) || (closed.some(isIn) && !isIn(ours));
}

const tried: string[] = [];
function refuse(what: string): never {
  const text = `a test tried to reach what is the owner's: ${what}. Give it a folder and a Trash of its own`;
  tried.push(text);
  // It may have been told to be silent, so not through the console.
  fs.writeSync(2, `${text}\n`);
  if (process.env['NODE_TEST_CONTEXT'] === undefined) process.exit(1);
  throw new Error(text);
}

type Fn = (...args: unknown[]) => unknown;
const pathOf = (x: unknown): string | null =>
  typeof x === 'string'
    ? x
    : Buffer.isBuffer(x)
      ? x.toString()
      : x instanceof URL && x.protocol === 'file:'
        ? fileURLToPath(x)
        : null;
const guarded = <T extends object>(fn: T, look: (args: unknown[]) => void): T =>
  new Proxy(fn, {
    apply(target, self, args: unknown[]) {
      look(args);
      return Reflect.apply(target as unknown as Fn, self, args);
    },
  });

/** Those that take a number of an open file, and are called often. */
const BY_NUMBER = /^(_|[A-Z]|f(stat|sync|datasync|ch|truncate|utimes)|(read|write)v?(Sync)?$|close)/;
const TWO_PATHS = /^(rename|link|symlink|copyFile|cp)/;
function guardFiles(files: Record<string, unknown>): void {
  for (const [name, fn] of Object.entries(files)) {
    if (typeof fn !== 'function' || BY_NUMBER.test(name)) continue;
    const look = (args: unknown[]): void => {
      for (const x of args.slice(0, TWO_PATHS.test(name) ? 2 : 1)) {
        const path = pathOf(x);
        if (path !== null && isOwners(path)) refuse(`${name} ${path}`);
      }
    };
    const own = guarded(fn, look);
    const { native } = fn as { native?: object };
    if (native !== undefined) (own as { native?: object }).native = guarded(native, look);
    files[name] = own;
  }
}

/** What a program is started with. A long text, such as the rules of a sandbox, may name what it closes. */
function lookAtProgram(all: readonly string[]): void {
  for (const x of all)
    if (TRASH.test(x) || (x.startsWith('/') && isOwners(x))) refuse(all.slice(0, 3).join(' '));
}
const stringsIn = (args: readonly unknown[]): string[] =>
  args.flatMap((x) => (Array.isArray(x) ? stringsIn(x) : typeof x === 'string' ? [x] : []));

/** Without WebAssembly Node takes no types out of a file, so such a program is given this one as plain JavaScript. */
const NO_TYPES = ['--lite-mode', '--jitless'];
const withoutTypes = (): string => {
  const here = { url: JSON.stringify(import.meta.url), dirname: JSON.stringify(import.meta.dirname) };
  const text = stripTypeScriptTypes(fs.readFileSync(new URL(import.meta.url), 'utf8'))
    .replaceAll('import.meta.url', here.url)
    .replaceAll('import.meta.dirname', here.dirname);
  return `data:text/javascript;base64,${Buffer.from(text).toString('base64')}`;
};

/** What Xinu Host gives a release. That one refuses to start with any option beside it. */
const AS_RELEASE = '--disable-sigusr1';
/** A program beside this one that loads the guard first and then this one, which so sees the options that it was given. */
function heldFirst(script: string): string {
  const held = join(dirname(script), `held-${basename(script)}`);
  const loads = [import.meta.url, pathToFileURL(script).href].map((x) => `import ${JSON.stringify(x)};\n`);
  fs.writeFileSync(held, loads.join(''));
  return held;
}

function guardPrograms(): void {
  const programs = child as unknown as Record<string, object>;
  for (const name of ['spawnSync', 'execFileSync', 'execSync']) {
    const fn = programs[name];
    if (fn !== undefined) programs[name] = guarded(fn, (args) => lookAtProgram(stringsIn(args.slice(0, 2))));
  }
  const starts = ChildProcess.prototype as unknown as { spawn: Fn };
  starts.spawn = guarded(starts.spawn, ([given]) => {
    const o = given as { file: string; args?: string[] };
    lookAtProgram([o.file, ...(o.args ?? []).slice(1)]);
    // One with rights of its own can read next to nothing, this file neither.
    const isNode = o.file === process.execPath || o.file === basename(process.execPath);
    if (!isNode || o.args === undefined || o.args.some((a) => a.startsWith('--permission'))) return;
    const [name = o.file, first, script] = o.args;
    if (first === AS_RELEASE && script !== undefined) {
      o.args = [name, first, heldFirst(script), ...o.args.slice(3)];
      return;
    }
    const guard = o.args.some((a) => NO_TYPES.includes(a)) ? withoutTypes() : import.meta.url;
    o.args = [name, `--import=${guard}`, ...o.args.slice(1)];
  });
}

const LOADED = Symbol.for('xinu.not-the-owners');
const everywhere = globalThis as unknown as Record<symbol, true | undefined>;
if (everywhere[LOADED] === undefined) {
  everywhere[LOADED] = true;
  guardFiles(fs);
  guardFiles(fs.promises);
  guardPrograms();
  syncBuiltinESMExports();
  process.on('exit', () => {
    if (tried.length > 0) process.exitCode = 1;
  });
}
