import { spawn } from 'node:child_process';
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { treeFiles } from '../../../tools/src/git.ts';
import { ROOT } from '../../../tools/src/lib.ts';
import { filesOfTest } from '../../../tools/src/guide.ts';
import { tempRoot } from '../support/temp-store.ts';

/**
 * For the check of types, in megabytes. By itself Node takes about 4 GB on GitHub's Linux, but 2 GB on its Mac with less
 * memory, and there the files of a route with all that they use had no room.
 */
const TYPES_HEAP_MB = 4096;
/** What no check of a recipe reads. */
const LEFT_OUT = /^(?:apps|docs|spikes|\.github)\//;
const BUT = [
  'docs/plan/07-contracts.md',
  'apps/mac/App/Assembly.swift',
  'apps/shared/Packages/XinuProtocol/',
  'apps/shared/Packages/XinuFeatures/Sources/',
  'apps/mac/Packages/HelperCore/Sources/Schema/',
];
const isCopied = (path: string): boolean => !LEFT_OUT.test(path) || BUT.some((b) => path.startsWith(b));

export interface Ran {
  isGreen: boolean;
  text: string;
}
/** A copy of the repository in which a recipe is followed. */
export interface Tree {
  read(path: string): string;
  put(path: string, text: string): void;
  /** Puts `text` behind the first place that `anchor` finds. */
  behind(path: string, anchor: string | RegExp, text: string): void;
  has(path: string): boolean;
  /** `pnpm typecheck`, of these files alone and what they use. */
  types(files: readonly string[]): Promise<Ran>;
  /** `pnpm <script>`, as `package.json` has it. */
  script(name: string): Promise<Ran>;
  /** Whole files, or the tests of that name in them. */
  test(files: readonly string[], name?: string): Promise<Ran>;
  /** The files that have a test with this name. */
  filesOf(name: string): string[];
}

/** The packages that Node finds, with ours from the copy and the others where they are installed. */
function linkPackages(from: string, to: string): void {
  if (!existsSync(from)) return;
  mkdirSync(to, { recursive: true });
  for (const { name } of readdirSync(from, { withFileTypes: true })) {
    if (name.startsWith('@')) linkPackages(join(from, name), join(to, name));
    else if (!name.startsWith('.')) {
      const path = realpathSync(join(from, name));
      const isOurs = path.startsWith(`${ROOT}/`) && !path.includes('/node_modules/');
      const root = to.slice(0, to.indexOf('/node_modules'));
      symlinkSync(isOurs ? join(dirname(root), path.slice(ROOT.length + 1)) : path, join(to, name));
    }
  }
}

function run(root: string, args: readonly string[]): Promise<Ran> {
  const env = { ...process.env };
  delete env['NODE_TEST_CONTEXT'];
  delete env['XINU_TEST_DATABASE'];
  const child = spawn(process.execPath, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const said: Buffer[] = [];
  child.stdout.on('data', (b: Buffer) => said.push(b));
  child.stderr.on('data', (b: Buffer) => said.push(b));
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => resolve({ isGreen: code === 0, text: Buffer.concat(said).toString() }));
  });
}

export function copyTree(t: TestContext): Tree {
  const root = join(dirname(tempRoot(t)), 'xinu');
  for (const path of treeFiles(ROOT).filter((p) => isCopied(p) && existsSync(join(ROOT, p)))) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    // On a Mac the copy takes no room until it is written to.
    copyFileSync(join(ROOT, path), join(root, path), constants.COPYFILE_FICLONE);
  }
  // Its programs are pinned and fetched by the installation, and looked at again before they run.
  for (const path of ['node_modules', 'tools/.cache']) symlinkSync(join(ROOT, path), join(root, path));
  for (const name of ['proto', 'daemon', 'tools', 'fakes', 'evals'])
    linkPackages(join(ROOT, name, 'node_modules'), join(root, name, 'node_modules'));

  const read = (path: string): string => readFileSync(join(root, path), 'utf8');
  const put = (path: string, text: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  return {
    ...{ read, put, has: (path) => existsSync(join(root, path)) },
    behind(path, anchor, text) {
      const old = read(path);
      const found = typeof anchor === 'string' ? anchor : anchor.exec(old)?.[0];
      const at = found === undefined ? -1 : old.indexOf(found);
      if (found === undefined || at < 0)
        throw new Error(`${path} has no ${String(anchor)} any more, so the recipe has to be followed anew`);
      const end = at + found.length;
      put(path, old.slice(0, end) + text + old.slice(end));
    },
    types(files) {
      const config = { extends: '../tsconfig.base.json', files: files.map((f) => `../${f}`) };
      put('daemon/tsconfig.guide.json', JSON.stringify(config));
      return run(root, [
        `--max-old-space-size=${TYPES_HEAP_MB}`,
        ...['node_modules/typescript/bin/tsc', '-p', 'daemon/tsconfig.guide.json'],
      ]);
    },
    script(name) {
      const scripts = (folder: string): Record<string, string> =>
        (JSON.parse(read(join(folder, 'package.json'))) as { scripts: Record<string, string> }).scripts;
      const line = scripts('')[name] ?? '';
      const [, filtered] = /^pnpm --filter @xinu\/proto (\S+)$/.exec(line) ?? [];
      const [, args] =
        /^node (.+)$/.exec(filtered === undefined ? line : (scripts('proto')[filtered] ?? '')) ?? [];
      if (args === undefined) throw new Error(`no way to run pnpm ${name} here`);
      return run(filtered === undefined ? root : join(root, 'proto'), args.split(' '));
    },
    test: (files, name) =>
      run(root, [
        ...['--test', '--test-reporter=tap'],
        `--import=${join(root, 'daemon/test/support/not-the-owners.ts')}`,
        ...(name === undefined ? [] : [`--test-name-pattern=^${name.replaceAll('.', '\\.')}`]),
        ...files,
      ]),
    filesOf: (name) => filesOfTest(root, name),
  };
}
