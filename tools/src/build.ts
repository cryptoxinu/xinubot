import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, relative } from 'node:path';
import { build } from 'esbuild';
import type { BuildKind } from '../../daemon/src/build-info.ts';
import { ROOT, isMain } from './lib.ts';
import { licenceTexts } from './licence-texts.ts';

interface Program {
  entry: string;
  out: string;
}
/** What the owner runs. */
export const PROGRAMS: readonly Program[] = [
  { entry: 'daemon/src/main.ts', out: 'xinud.mjs' },
  { entry: 'daemon/src/tools/shell/keeper.ts', out: 'keeper.mjs' },
  { entry: 'daemon/src/documents/parser.ts', out: 'parser.mjs' },
  { entry: 'daemon/src/backup/worker.ts', out: 'backup-worker.mjs' },
  { entry: 'daemon/src/restore/rehearsal-worker.ts', out: 'rehearsal.mjs' },
  { entry: 'daemon/src/house/local/main.ts', out: 'xinu-house.mjs' },
  { entry: 'cli/src/main.ts', out: 'xinu.mjs' },
  // Reads web pages, away from the daemon.
  { entry: 'daemon/src/web/fetch/page-reader.ts', out: 'page-reader.mjs' },
];

/** All of them lie in one folder beside the bundle, so no two may have the same name. */
export const FILES = [
  ['daemon/src/store', 'migrations'],
  ['daemon/src/access', 'manifests'],
  ['daemon/src/memory', 'predicates.yaml'],
  ['daemon/src/memory/retrieve', 'care.yaml'],
  ['daemon/src/memory/pass', 'triggers.yaml'],
  ['daemon/src/memory/pass', 'prompt.md'],
  ['daemon/src/tasks/teach', 'teach-prompt.md'],
  ['daemon/src/prompt', 'harness.md'],
  ['daemon/src/prompt', 'default-bot'],
  ['daemon/src/views', 'guide.md'],
  ['.', 'recipes/bots'],
  ['.', 'recipes/skills'],
] as const;

/** The grammar of the shell and the program that runs it, out of the packages of the daemon. */
const fromDaemon = createRequire(join(ROOT, 'daemon/package.json'));
const WASM = ['web-tree-sitter/web-tree-sitter.wasm', 'tree-sitter-bash/tree-sitter-bash.wasm'].map((path) =>
  fromDaemon.resolve(path),
);
/** How PDF files number the letters of some scripts. */
const CMAPS = join(dirname(fromDaemon.resolve('pdfjs-dist/package.json')), 'cmaps');

/** What drives Chrome. It finds its own files by their place on the disk, so it stays a package beside the bundle. */
const PLAYWRIGHT = 'playwright-core';
const playwright = dirname(fromDaemon.resolve(`${PLAYWRIGHT}/package.json`));
/** Its installers, its viewer and its types: nobody here uses them. */
const LEFT_OUT = new Set(['bin', 'cli.js', 'index.d.ts', 'types', 'lib/vite', 'lib/xdg-open']);

/** A package written as CommonJS asks for Node's own modules with `require`, which a module file does not have. */
const REQUIRE = `import { createRequire as xinuRequire } from 'node:module';
const require = xinuRequire(import.meta.url);`;

/** The commit the tree is at, or 'uncommitted' when it holds changes or is no checkout. */
function currentCommit(): string {
  try {
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return git('status', '--porcelain') === '' ? git('rev-parse', 'HEAD') : 'uncommitted';
  } catch {
    return 'uncommitted';
  }
}

export async function buildBundles(o: {
  kind: BuildKind;
  outDir: string;
  programs?: readonly Program[];
}): Promise<void> {
  const commit = currentCommit();
  const built = await Promise.all(
    (o.programs ?? PROGRAMS).map(({ entry, out }) =>
      build({
        entryPoints: [join(ROOT, entry)],
        outfile: join(o.outDir, out),
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'node26',
        logLevel: 'warning',
        metafile: true,
        banner: { js: REQUIRE },
        // The first is only for drawing pages of a PDF, which nobody does here.
        external: ['@napi-rs/canvas', PLAYWRIGHT],
        // What the owner runs has no named places where a test stops the process, and no simulated house.
        dropLabels: o.kind === 'release' ? ['FAULT', 'SIMULATED'] : [],
        define: { __XINU_BUILD_KIND__: JSON.stringify(o.kind), __XINU_COMMIT__: JSON.stringify(commit) },
      }),
    ),
  );
  // The daemon reads these as files, beside the bundle.
  const files = [
    ...FILES.map(([from, name]) => ({ from: join(ROOT, from, name), name })),
    ...WASM.map((from) => ({ from, name: basename(from) })),
    { from: CMAPS, name: 'cmaps' },
    { from: playwright, name: `node_modules/${PLAYWRIGHT}` },
  ];
  for (const { from, name } of files) {
    const to = join(o.outDir, name);
    rmSync(to, { recursive: true, force: true });
    cpSync(from, to, { recursive: true, filter: (path) => !LEFT_OUT.has(relative(playwright, path)) });
  }
  const licences = join(o.outDir, 'licences');
  rmSync(licences, { recursive: true, force: true });
  if (o.kind !== 'release') return;
  mkdirSync(licences, { recursive: true });
  const used = built.flatMap((b) => Object.keys(b.metafile.inputs));
  writeFileSync(join(licences, 'packages.txt'), licenceTexts([...used, ...WASM, join(CMAPS, 'LICENSE')]));
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const unknown = args.filter((a) => a !== '--release');
  if (unknown.length > 0) throw new Error(`unknown option: ${unknown.join(' ')}`);
  const kind = args.includes('--release') ? 'release' : 'development';
  const outDir = join(ROOT, 'dist');
  // All that lies there goes into the app, also what an older tree has built.
  if (kind === 'release') rmSync(outDir, { recursive: true, force: true });
  await buildBundles({ kind, outDir });
  console.log(`built dist/xinud.mjs and dist/xinu.mjs (${kind})`);
}
