import { interpreters } from './developer.ts';

/** The package of npm that brings a program. */
const FROM_NPM: ReadonlyMap<string, string> = new Map([
  ...[
    ...['astro', 'ava', 'concurrently', 'cross-env', 'esbuild', 'eslint', 'handlebars', 'jest', 'js-yaml'],
    ...['lerna', 'marked', 'mkdirp', 'mocha', 'next', 'nodemon', 'npm', 'nuxt', 'parcel', 'pnpm', 'prettier'],
    ...['rimraf', 'rollup', 'sass', 'semver', 'terser', 'ts-node', 'tsx', 'turbo', 'vite', 'vitest', 'yarn'],
  ].map((name) => [name, name] as const),
  ...([
    ['lessc', 'less'],
    ['npx', 'npm'],
    ['tsc', 'typescript'],
    ['tsserver', 'typescript'],
    ['uglifyjs', 'uglify-js'],
    ['webpack', 'webpack-cli'],
    ['yarnpkg', 'yarn'],
  ] as const),
]);
/** The same for PyPI. They need a Python, which the tools of Apple bring. */
const FROM_PYPI: ReadonlyMap<string, string> = new Map([
  ...[
    ...[
      'alembic',
      'black',
      'celery',
      'coverage',
      'flake8',
      'gunicorn',
      'ipython',
      'isort',
      'jupyter',
      'mkdocs',
    ],
    ...['mypy', 'nox', 'pylint', 'pytest', 'ruff', 'streamlit', 'tox', 'uvicorn', 'virtualenv'],
  ].map((name) => [name, name] as const),
  ['sphinx-build', 'sphinx'] as const,
]);
/** Programs that no package brings. A job starts none of them, also when the owner has installed it. */
const NOT_FOR_JOBS: ReadonlySet<string> = new Set(
  [
    'apk apt apt-get brew dnf pacman port snap yum',
    'docker docker-compose helm kubectl podman terraform',
    'cargo dotnet elixir gfortran go julia kotlin lua php R Rscript rustc scala',
    'convert ffmpeg ffprobe gs identify inkscape libreoffice magick pandoc pdflatex pdftotext soffice tesseract xelatex',
    'mongosh mysql pg_dump psql redis-cli redis-server',
    'aws az gcloud gh htop tmux wget',
  ].flatMap((line) => line.split(' ')),
);

/** The exit code of bash for a program that it did not find. A script can end with it too, so bash must have said it. */
const NOT_FOUND = 127;
const SAID = /^.*: line \d+: ([\w.+-]{1,60}): command not found$/gm;

/** For the bot: how it goes on without a program that is not here. Null when that is not why the command ended. */
export function missingProgram(
  exitCode: number | undefined,
  output: string,
  developer: string | null,
): string | null {
  if (exitCode !== NOT_FOUND) return null;
  const name = [...output.matchAll(SAID)].at(-1)?.[1];
  if (name === undefined) return null;
  const missing = `\`${name}\` is not installed here.`;
  const python = developer === null ? undefined : FROM_PYPI.get(name);
  const brings = FROM_NPM.get(name) ?? python;
  if (brings !== undefined) {
    const source = python === undefined ? 'npm' : 'PyPI';
    const install = python === undefined ? 'npm install' : 'pip3 install';
    return `${missing} The package for it is \`${brings}\` of ${source}. For an owner request that needs it, the job can use \`${install} ${brings}\`.`;
  }
  if (NOT_FOR_JOBS.has(name))
    return `${missing} Try another way with the programs in the workspace or those that come with macOS.`;
  return `${missing} Check the name, or do it with what is there: ${interpreters(developer)} and the programs of macOS.`;
}

const MOST_NAMED = 5;
const MOST_CHARS = 40;
/** A program chooses its own name, so nothing that could be more than a name is left of it. */
const plain = (name: string): string =>
  [...name.replace(/[^\p{L}\p{N}\p{P}\p{S} ]|`/gu, '')].slice(0, MOST_CHARS).join('').trim();

/** For the bot, so that it does not take what it started for running still. Null when nothing was left. */
export function leftRunning(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  const all = [...new Set(names.map((name) => plain(name) || 'a program without a name'))];
  const more = all.length > MOST_NAMED ? ` and ${all.length - MOST_NAMED} more` : '';
  return `Ended with the command, as nothing it starts may outlive it: \`${all.slice(0, MOST_NAMED).join(', ')}\`${more}.`;
}
