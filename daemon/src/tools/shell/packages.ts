import type { Word } from './parse.ts';

export interface PackageRef {
  manager: string;
  name: string;
  /** Null when the command leaves open which one comes. */
  version: string | null;
  /** What it says instead of a version, such as `^2` or `latest`. */
  wants?: string;
  /** The registry or address it comes from. */
  source: string;
}

/**
 * How each package manager is told to install (rule 17). This file is data and is reviewed as a whole. A spelling that
 * is missing here is no way around anything: a job has no network, and nothing it installs leaves its workspace.
 */
interface Manager {
  /** The words before the packages. An empty one: whatever is named is fetched and started. */
  verbs: readonly string[];
  /** Between the name and a fixed version. */
  pin: string | null;
  source: string;
  /** Options that name another source, and options that take any other value. */
  sources?: readonly string[];
  values?: readonly string[];
  /** Options that give the version. */
  versions?: readonly string[];
  /** Without a name it installs what this file lists. */
  list?: string;
}
const NPM = {
  pin: '@',
  source: 'registry.npmjs.org',
  sources: ['--registry'],
  values: ['--prefix', '-C', '--dir', '--filter', '-F', '-w', '--workspace', '--cache', '--tag'],
  list: 'package.json',
} as const;
const PIP = {
  pin: '==',
  source: 'pypi.org',
  sources: ['-i', '--index-url', '--extra-index-url', '-f', '--find-links', '--index', '--default-index'],
  values: [
    '-t',
    '--target',
    '--prefix',
    '--root',
    '-c',
    '--constraint',
    '--python',
    '-p',
    '--cache-dir',
    '--with',
  ],
} as const;
const MANAGERS: Readonly<Record<string, readonly Manager[]>> = {
  npm: [
    {
      ...NPM,
      verbs: ['install', 'i', 'add', 'ci', 'in', 'isntall', 'update', 'exec', 'x', 'create', 'init'],
    },
  ],
  npx: [{ ...NPM, verbs: [''] }],
  pnpm: [{ ...NPM, verbs: ['install', 'i', 'add', 'update', 'up', 'dlx', 'create'] }],
  pnpx: [{ ...NPM, verbs: [''] }],
  yarn: [{ ...NPM, verbs: ['install', 'add', 'up', 'upgrade', 'dlx', 'create', 'global add'] }],
  bun: [{ ...NPM, verbs: ['install', 'i', 'add', 'a', 'update', 'x', 'create'] }],
  bunx: [{ ...NPM, verbs: [''] }],
  corepack: [{ ...NPM, verbs: ['install', 'prepare', 'use'] }],
  deno: [{ ...NPM, source: 'jsr.io', verbs: ['install', 'add'] }],
  pip: [{ ...PIP, verbs: ['install', 'download', 'wheel'] }],
  pipx: [{ ...PIP, verbs: ['install', 'run', 'inject', 'upgrade'] }],
  uv: [
    {
      ...PIP,
      list: 'pyproject.toml',
      verbs: ['pip install', 'pip sync', 'add', 'sync', 'tool install', 'tool run'],
    },
  ],
  uvx: [{ ...PIP, verbs: [''] }],
  poetry: [{ ...PIP, pin: '@', list: 'pyproject.toml', verbs: ['add', 'install', 'update'] }],
  conda: [
    { ...PIP, pin: '=', source: 'anaconda.org', sources: ['-c', '--channel'], verbs: ['install', 'create'] },
  ],
  easy_install: [{ ...PIP, verbs: [''] }],
  brew: [
    {
      pin: null,
      source: 'brew.sh',
      verbs: ['install', 'reinstall', 'upgrade', 'tap', 'bundle'],
      values: ['--file'],
    },
  ],
  port: [{ pin: null, source: 'macports.org', verbs: ['install', 'upgrade'] }],
  mas: [{ pin: null, source: 'apps.apple.com', verbs: ['install', 'purchase', 'upgrade'] }],
  gem: [
    {
      pin: ':',
      source: 'rubygems.org',
      sources: ['-s', '--source'],
      versions: ['-v', '--version'],
      verbs: ['install', 'i', 'update'],
    },
  ],
  bundle: [{ pin: null, source: 'rubygems.org', list: 'Gemfile', verbs: ['install', 'update', 'add'] }],
  cargo: [
    {
      ...{
        pin: '@',
        source: 'crates.io',
        sources: ['--git', '--index', '--registry'],
        versions: ['--version', '--vers'],
      },
      ...{ list: 'Cargo.toml', verbs: ['install', 'add', 'fetch', 'update'] },
    },
  ],
  go: [
    {
      pin: '@',
      source: 'proxy.golang.org',
      list: 'go.mod',
      verbs: ['install', 'get', 'mod download', 'mod tidy'],
    },
  ],
  composer: [
    { pin: ':', source: 'packagist.org', list: 'composer.json', verbs: ['install', 'require', 'update'] },
  ],
  pod: [{ pin: null, source: 'cocoapods.org', list: 'Podfile', verbs: ['install', 'update'] }],
  softwareupdate: [{ pin: null, source: 'apple.com', verbs: ['-i', '--install', '--install-rosetta'] }],
};
/** Files that list packages, by the option that names them. */
const LISTS = ['-r', '--requirement', '--requirements'];
const FIXED = /^v?\d+(?:\.[\w+-]+)*$/;
const ADDRESS = /^(?:[a-z][a-z+]*:\/\/|git@|file:)|^(?:git|github|gitlab|bitbucket):/i;
const DEFAULT = 'latest';

/** The packages that this command would fetch, and none when it is no install. `name`: the program without its folder. */
export function packagesOf(name: string, args: readonly Word[]): PackageRef[] {
  const manager = /^pip[\d.]*$/.test(name) ? 'pip' : name;
  if (!Object.hasOwn(MANAGERS, manager)) return [];
  return (MANAGERS[manager] ?? []).flatMap((m) => {
    const rest = afterVerb(m, args);
    return rest === null ? [] : named(manager, m, rest);
  });
}

/** The words behind the verb, wherever options stand before it. */
function afterVerb(m: Manager, args: readonly Word[]): readonly Word[] | null {
  const plain = args.map((w, at) => ({ w, at })).filter(({ w, at }) => !isValue(m, args, at) && !isOption(w));
  for (const verb of m.verbs) {
    if (verb === '') return plain.length === 0 ? null : args;
    if (verb.startsWith('-')) {
      const at = args.findIndex((w) => w.text === verb);
      if (at >= 0) return args.slice(at + 1);
      continue;
    }
    const words = verb.split(' ');
    if (words.every((v, n) => plain[n]?.w.text === v))
      return args.slice((plain[words.length - 1]?.at ?? 0) + 1);
  }
  return null;
}
const isOption = (w: Word): boolean => w.text.startsWith('-') && w.text !== '-';
const isValue = (m: Manager, args: readonly Word[], at: number): boolean => {
  const before = args[at - 1]?.text ?? '';
  return [...(m.values ?? []), ...(m.sources ?? []), ...(m.versions ?? []), ...LISTS].includes(before);
};

function named(manager: string, m: Manager, args: readonly Word[]): PackageRef[] {
  const valueOf = (options: readonly string[] = []): string | undefined => {
    for (const [at, w] of args.entries()) {
      if (options.includes(w.text)) return args[at + 1]?.text ?? '';
      const long = options.find((o) => w.text.startsWith(`${o}=`));
      if (long !== undefined) return w.text.slice(long.length + 1);
    }
    return undefined;
  };
  const source = valueOf(m.sources) ?? m.source;
  const version = valueOf(m.versions);
  const found = args.filter((w, at) => !isOption(w) && !isValue(m, args, at));
  // Of what is fetched to be started, only the first word is a package; the others are for it.
  const packages = m.verbs[0] === '' ? found.slice(0, 1) : found;
  const lists = args.filter((_, at) => LISTS.includes(args[at - 1]?.text ?? ''));
  const all = packages.map((w) => one(manager, m, w, source, version));
  for (const w of lists) all.push({ manager, name: `${ALL_OF}${w.text || 'a file'}`, version: null, source });
  if (all.length === 0)
    all.push({ manager, name: `${ALL_OF}${m.list ?? 'its list'}`, version: null, source });
  return all;
}
const ALL_OF = 'everything in ';
/** The file that lists the packages, when this stands for all of them. */
export const listOf = ({ name }: PackageRef): string | null =>
  name.startsWith(ALL_OF) ? name.slice(ALL_OF.length) : null;

function one(manager: string, m: Manager, w: Word, source: string, version: string | undefined): PackageRef {
  if (!w.sure) return { manager, name: w.text || 'a name that is not written out', version: null, source };
  if (ADDRESS.test(w.text) || /^\.{0,2}\//.test(w.text))
    return { manager, name: w.text, version: null, source: w.text };
  // The first sign can belong to the name, as in `@scope/name@1.0.0`.
  const at = m.pin === null ? -1 : w.text.indexOf(m.pin, 1);
  const name = at < 0 ? w.text : w.text.slice(0, at);
  const given = version ?? (at < 0 || m.pin === null ? undefined : w.text.slice(at + m.pin.length));
  const isFixed = given !== undefined && given !== DEFAULT && FIXED.test(given);
  return {
    ...{ manager, name, version: isFixed ? given : null, source },
    ...(given === undefined || given === DEFAULT || isFixed ? {} : { wants: given }),
  };
}

/** The source that a manager asks when nobody names another one. */
export const usualSource = (manager: string): string | undefined => MANAGERS[manager]?.[0]?.source;
