import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/**
 * What a command finds under the name `npm`, in the sandbox and with the rights of any other command there. It installs
 * the packages that lie beside it, which the daemon has fetched, and can ask nobody for more. It runs nothing that a
 * package brings: the real one would start their scripts. It stands alone, so that one file is all that a job gets.
 */
interface Entry {
  file: string;
  name: string;
  version: string;
  at: string[];
}
type Json = Record<string, unknown>;

const FOLDER = process.env['XINU_PACKAGES'] ?? '';
const QUIET = /^(?:--(?:no-audit|no-fund|silent|quiet|loglevel=\w+|no-progress|ignore-scripts)|-s|-q)$/;
const SAVE: Readonly<Record<string, string | null>> = {
  ...{ '-S': 'dependencies', '--save': 'dependencies', '-P': 'dependencies', '--save-prod': 'dependencies' },
  ...{ '-D': 'devDependencies', '--save-dev': 'devDependencies' },
  ...{ '-O': 'optionalDependencies', '--save-optional': 'optionalDependencies', '--no-save': null },
};

function stop(why: string): never {
  console.error(`npm: ${why}`);
  process.exit(1);
}
const textsIn = (of: unknown): [string, string][] =>
  typeof of === 'object' && of !== null
    ? Object.entries(of).filter((e): e is [string, string] => typeof e[1] === 'string')
    : [];
const read = (path: string): Json => JSON.parse(readFileSync(path, 'utf8')) as Json;

const [verb = '', ...rest] = process.argv.slice(2);
if (verb === '--version' || verb === '-v') {
  console.log('0.0.0-xinu');
  process.exit(0);
}
if (!['install', 'i', 'add'].includes(verb))
  stop('only `npm install` is here. Start a script with node, and a program with node_modules/.bin/<name>');

let field: string | null = 'dependencies';
let isExact = false;
const names: string[] = [];
for (const word of rest) {
  if (Object.hasOwn(SAVE, word)) field = SAVE[word] ?? null;
  else if (word === '-E' || word === '--save-exact') isExact = true;
  else if (word.startsWith('-')) {
    if (!QUIET.test(word)) stop(`${word} is not known here`);
  } else names.push(/^(@?[^@]+)/.exec(word)?.[1] ?? word);
}

const tree = JSON.parse(readFileSync(join(FOLDER, 'npm/tree.json'), 'utf8')) as Entry[];
const here = process.cwd();
const listed = existsSync(join(here, 'package.json')) ? read(join(here, 'package.json')) : {};
const top = (name: string): Entry | undefined => tree.find((e) => e.at.includes(`node_modules/${name}`));
for (const name of [...names, ...textsIn(listed['dependencies']).map(([name]) => name)])
  if (top(name) === undefined) stop(`${name} is not among the packages that were allowed for this command`);
if (tree.length === 0) stop('there is nothing to install');

// The tree is whole, so what an earlier install left goes, and nobody finds an older copy.
rmSync(join(here, 'node_modules'), { recursive: true, force: true });
const places = tree.flatMap((e) => e.at.map((at) => ({ e, at })));
// The outer ones first: a folder is there before another is put into it.
places.sort((a, b) => a.at.length - b.at.length || (a.at < b.at ? -1 : 1));
const unstarted: string[] = [];
for (const { e, at } of places) {
  const to = resolve(here, at);
  if (!to.startsWith(join(here, 'node_modules/'))) stop('a package has no place here');
  mkdirSync(to, { recursive: true });
  execFileSync('/usr/bin/tar', ['-xzf', join(FOLDER, 'npm', e.file), '--strip-components', '1', '-C', to]);
  const own = read(join(to, 'package.json'));
  link(own, at, to);
  const scripts = textsIn(own['scripts']).map(([name]) => name);
  if (scripts.some((s) => ['preinstall', 'install', 'postinstall'].includes(s))) unstarted.push(e.name);
}

/** The programs of a package, where its neighbours and a command look for them. */
function link(own: Json, at: string, to: string): void {
  const bin = own['bin'];
  const name = own['name'];
  const base = (typeof name === 'string' ? name : '').split('/').at(-1) ?? '';
  const programs: [string, string][] = typeof bin === 'string' ? [[base, bin]] : textsIn(bin);
  const folder = join(here, at.slice(0, at.lastIndexOf('node_modules/')), 'node_modules/.bin');
  for (const [name, path] of programs) {
    const program = resolve(to, path);
    if (!/^[\w.-]+$/.test(name) || !program.startsWith(`${to}/`) || !existsSync(program)) continue;
    mkdirSync(folder, { recursive: true });
    const as = join(folder, name);
    if (lstatSync(as, { throwIfNoEntry: false }) !== undefined) continue;
    chmodSync(program, 0o755);
    symlinkSync(relative(dirname(as), program), as);
  }
}

if (names.length > 0 && field !== null) {
  const wanted = Object.fromEntries(textsIn(listed[field]));
  for (const name of names) {
    const one = top(name);
    const version = `${isExact ? '' : '^'}${one?.version ?? ''}`;
    // Under another name than its own.
    wanted[name] = one === undefined || one.name === name ? version : `npm:${one.name}@${version}`;
  }
  const next = { ...listed, [field]: Object.fromEntries(Object.entries(wanted).sort()) };
  writeFileSync(join(here, 'package.json'), `${JSON.stringify(next, null, 2)}\n`);
}
console.log(`added ${tree.length} package${tree.length === 1 ? '' : 's'}`);
if (unstarted.length > 0)
  console.log(
    `not started: the install scripts of ${[...new Set(unstarted)].join(', ')}, which may need them to work`,
  );
