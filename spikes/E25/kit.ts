import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildBundles } from '../../tools/src/build.ts';
import { RULES, rules } from './profile.ts';

/**
 * The kit for the cost at rest at the server: the program as a release has it, the measurement in one file with its simulated
 * devices, the profile, and the start. Nothing of it needs an install.
 *   node kit.ts <folder> <commit>
 */
const [to, commit = ''] = process.argv.slice(2);
if (to === undefined || !/^[0-9a-f]{40}$/.test(commit)) throw new Error('kit.ts <folder> <commit>');
const here = import.meta.dirname;
const { build } = createRequire(join(here, '../../tools/package.json'))('esbuild') as typeof import('esbuild');
mkdirSync(to, { recursive: true });
if (readdirSync(to).length > 0) throw new Error('the folder of the kit is not empty');

const root = mkdtempSync(join(tmpdir(), 'e25-kit-'));
process.once('exit', () => rmSync(root, { recursive: true, force: true }));
await buildBundles({
  ...{ kind: 'release', outDir: root },
  programs: [{ entry: 'daemon/src/house/local/main.ts', out: 'xinu-house.mjs' }] as never,
});
copyFileSync(join(root, 'xinu-house.mjs'), join(to, 'xinu-house.mjs'));
await build({
  ...{ entryPoints: [join(here, 'cost.ts')], outfile: join(to, 'cost.mjs') },
  ...{ bundle: true, platform: 'node', format: 'esm', target: 'node26', logLevel: 'warning' },
  // It is given a program that is built already.
  external: ['../../tools/src/build.ts'],
  banner: {
    js: "import { createRequire as xinuRequire } from 'node:module';\nconst require = xinuRequire(import.meta.url);",
  },
  define: { __XINU_BUILD_KIND__: '"development"', __XINU_COMMIT__: JSON.stringify(commit) },
});
writeFileSync(join(to, RULES), `${rules()}\n`);
copyFileSync(join(here, 'kit-start.sh'), join(to, 'start.sh'));
chmodSync(join(to, 'start.sh'), 0o755);
writeFileSync(join(to, 'README.md'), readFileSync(join(here, 'kit-README.md'), 'utf8').replaceAll('@COMMIT@', commit));
const sums = readdirSync(to)
  .sort()
  .map((name) => `${createHash('sha256').update(readFileSync(join(to, name))).digest('hex')}  ${name}\n`);
writeFileSync(join(to, 'SHA256SUMS'), sums.join(''));
console.log(`E25 the kit\n${sums.join('')}`);
