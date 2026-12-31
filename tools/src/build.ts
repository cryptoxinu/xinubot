import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  globSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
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
  { entry: 'daemon/src/tools/packages/npm-install.ts', out: 'npm-install.mjs' },
  { entry: 'daemon/src/documents/parser.ts', out: 'parser.mjs' },
  { entry: 'daemon/src/backup/worker.ts', out: 'backup-worker.mjs' },
  { entry: 'daemon/src/restore/rehearsal-worker.ts', out: 'rehearsal.mjs' },
  // Xinu Host opens an export of the owner with it.
  { entry: 'daemon/src/export/opener.ts', out: 'export-opener.mjs' },
  { entry: 'daemon/src/house/local/main.ts', out: 'xinu-house.mjs' },
  { entry: 'daemon/src/house/near/main.ts', out: 'xinu-near.mjs' },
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
  ['daemon/src/memory/pass', 'care.md'],
  ['daemon/src/memory/pass', 'care-fields.md'],
  ['daemon/src/memory/pass', 'settle.md'],
  ['daemon/src/tasks/teach', 'teach-prompt.md'],
  ['daemon/src/skills/learn', 'challenge-prompt.md'],
  ['daemon/src/prompt', 'harness.md'],
  ['daemon/src/voices', 'writing.md'],
  ['daemon/src/prompt', 'default-bot'],
  ['daemon/src/views', 'guide.md'],
  ['daemon/src/tools/schedule', 'schedule-guide.md'],
  ['daemon/src/tools/system', 'system-guide.md'],
  ['.', 'recipes/bots'],
  ['.', 'recipes/skills'],
  ['.', 'recipes/trackers'],
  ['.', 'recipes/voices'],
  ['.', 'recipes/wiki'],
] as const;

/** What each release told the owner. The page of the updates shows it, also of one that they have skipped. */
const notes = (): string[] => globSync('releases/*/notes.json', { cwd: ROOT }).sort();

/** The grammar of the shell and the program that runs it, out of the packages of the daemon. */
const fromDaemon = createRequire(join(ROOT, 'daemon/package.json'));
const WASM = ['web-tree-sitter/web-tree-sitter.wasm', 'tree-sitter-bash/tree-sitter-bash.wasm'].map((path) =>
  fromDaemon.resolve(path),
);
/** How PDF files number the letters of some scripts, and the readers of scanned pictures with their licences. */
const PDFJS = dirname(fromDaemon.resolve('pdfjs-dist/package.json'));
const OF_SCANS = ['jbig2.wasm', 'openjpeg.wasm', 'LICENSE_JBIG2', 'LICENSE_OPENJPEG'].flatMap((name) =>
  name.startsWith('LICENSE') ? [name, name.replace('_', '_PDFJS_')] : [name],
);

/**
 * The letters of the fonts that every viewer brings, for a picture of a place on a page, with their licence (BSD). The others
 * beside them are under the GPL and in no release: the letters of the Mac stand for them.
 */
const FOXIT = readdirSync(join(PDFJS, 'standard_fonts')).filter((name) =>
  /^Foxit.*\.pfb$|^LICENSE_FOXIT$/.test(name),
);

/** What drives Chrome. It finds its own files by their place on the disk, so it stays a package beside the bundle. */
const PLAYWRIGHT = 'playwright-core';
const playwright = dirname(fromDaemon.resolve(`${PLAYWRIGHT}/package.json`));
/** Its installers, its viewer and its types: nobody here uses them. */
const LEFT_OUT = new Set(['bin', 'cli.js', 'index.d.ts', 'types', 'lib/vite', 'lib/xdg-open']);

/** A package written as CommonJS asks for Node's own modules with `require`, which a module file does not have. */
const REQUIRE = `import { createRequire as xinuRequire } from 'node:module';
const require = xinuRequire(import.meta.url);`;

/** A trial on GitHub's machines is a commit with workflows of its own, and keeps the real ones here meanwhile. */
const KEPT = [
  ['.github/workflows/lane.yml', '.lane-own.yml'],
  ['.github/workflows/pushed.yml', '.pushed-own.yml'],
] as const;
/** What only the trial reads. It takes this away with them. */
const OF_THE_TRIAL = '.lane-scan.mjs';

/** The commit the tree is at, or 'uncommitted' when it holds changes or is no checkout. */
export function commitAt(root: string): string {
  try {
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    // That the trial has put the real workflows back is no change of ours: this very move and nothing beside it.
    const isPutBack = (): boolean => {
      const own = git('ls-tree', '--name-only', 'HEAD', '--', OF_THE_TRIAL, ...KEPT.map(([, kept]) => kept));
      const away = own.split('\n').filter(Boolean);
      const back = KEPT.filter(([, kept]) => away.includes(kept));
      return (
        back.length > 0 &&
        git('ls-files', '--others', '--exclude-standard') === '' &&
        git('diff', '--name-only', 'HEAD') === [...back.map(([real]) => real), ...away].sort().join('\n') &&
        !away.some((path) => existsSync(join(root, path))) &&
        back.every(([real, kept]) => git('hash-object', real) === git('rev-parse', `HEAD:${kept}`))
      );
    };
    return git('status', '--porcelain') === '' || isPutBack() ? git('rev-parse', 'HEAD') : 'uncommitted';
  } catch {
    return 'uncommitted';
  }
}
/** When a commit was made. Null: what is built belongs to none. */
function madeAt(commit: string): number | null {
  if (commit === 'uncommitted') return null;
  const seconds = execFileSync('git', ['show', '-s', '--format=%ct', commit], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  return Number(seconds) * 1000;
}

/** What the daemon reads as files, beside the bundle: where each comes from, and its place there. */
const placed = (): { from: string; name: string }[] => [
  ...FILES.map(([from, name]) => ({ from: join(ROOT, from, name), name })),
  ...notes().map((name) => ({ from: join(ROOT, name), name })),
  ...WASM.map((from) => ({ from, name: basename(from) })),
  { from: playwright, name: `node_modules/${PLAYWRIGHT}` },
  { from: join(PDFJS, 'cmaps'), name: 'cmaps' },
  ...FOXIT.map((name) => ({
    from: join(PDFJS, 'standard_fonts', name),
    name: join('standard_fonts', name),
  })),
  ...OF_SCANS.map((name) => ({ from: join(PDFJS, 'wasm', name), name: join('wasm', name) })),
];
const isTaken = (path: string): boolean => !LEFT_OUT.has(relative(playwright, path));
const LICENCES = 'licences/packages.txt';

/** Every file that a release build writes, without building it: what the app is held against. */
export function releaseFiles(): string[] {
  const under = (from: string, name: string): string[] => {
    if (!isTaken(from)) return [];
    if (!lstatSync(from).isDirectory()) return [name];
    return readdirSync(from).flatMap((one) => under(join(from, one), join(name, one)));
  };
  return [
    ...PROGRAMS.map(({ out }) => out),
    ...placed().flatMap(({ from, name }) => under(from, name)),
    LICENCES,
  ].sort();
}

export async function buildBundles(o: {
  kind: BuildKind;
  outDir: string;
  programs?: readonly Program[];
}): Promise<void> {
  const commit = commitAt(ROOT);
  const at = madeAt(commit);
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
        define: {
          __XINU_BUILD_KIND__: JSON.stringify(o.kind),
          __XINU_COMMIT__: JSON.stringify(commit),
          __XINU_BUILT_AT__: JSON.stringify(at),
        },
      }),
    ),
  );
  rmSync(join(o.outDir, 'releases'), { recursive: true, force: true });
  for (const { from, name } of placed()) {
    const to = join(o.outDir, name);
    rmSync(to, { recursive: true, force: true });
    cpSync(from, to, { recursive: true, filter: isTaken });
  }
  const licences = join(o.outDir, LICENCES);
  rmSync(dirname(licences), { recursive: true, force: true });
  if (o.kind !== 'release') return;
  mkdirSync(dirname(licences), { recursive: true });
  const used = built.flatMap((b) => Object.keys(b.metafile.inputs));
  writeFileSync(licences, licenceTexts([...used, ...WASM, join(PDFJS, 'LICENSE')]));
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
