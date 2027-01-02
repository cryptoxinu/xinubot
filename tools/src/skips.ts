import { matchesGlob } from 'node:path';
import { parse } from 'yaml';
import { SUITES } from '../../evals/src/suites.ts';
import { LONG } from './test-parts.ts';

/**
 * A test that is skipped says why, and where it does run: a green run says nothing of it, and one that runs nowhere looks
 * like all the others. The words come from here, and whoever runs tests holds each of them against what is true.
 */
const MAC = "runs on GitHub's Mac";
const LINUX = "runs on GitHub's Linux";
const WHOLE = 'runs in every whole run';
const NOT_YET = 'runs nowhere yet';

/**
 * Test files that need more than a run of all tests has, and the command that gives it to them. With `job` that job of a
 * workflow runs it; the others run when somebody types it, and stand in `docs/MAINTAIN.md` for whoever makes a release.
 */
interface Command {
  run: string;
  job?: { of: string; name: string };
}
const importLoad = { run: 'pnpm test:area import-long', job: { of: 'evals.yml', name: 'evals' } };
export const COMMANDS: Readonly<Record<string, Command>> = {
  'evals/test/import-long/chats.test.ts': importLoad,
  'evals/test/import-long/files.test.ts': importLoad,
  'daemon/test/backup-long/export-size.test.ts': { run: 'pnpm test:area backup-long' },
  'daemon/test/backup-long/size.test.ts': { run: 'pnpm test:area backup-long' },
  'daemon/test/house-long/rest.test.ts': { run: 'pnpm test:area house-long' },
  'daemon/test/telegram-long/kills.test.ts': { run: 'pnpm test:area telegram-long' },
  'daemon/test/documents/second-program.test.ts': {
    run: 'SECOND_PROGRAM=$(sh daemon/test/documents/support/second-program.sh <folder>) pnpm test:area documents',
  },
  'daemon/test/documents/signed-forms.test.ts': {
    run: 'XINU_REAL_FORMS=<folder> pnpm test:area documents',
  },
  'daemon/test/link/sealed.test.ts': { run: 'sh relay/test/sealed.sh' },
  'daemon/test/try/packets.test.ts': {
    run: 'sh daemon/test/try/packets.sh',
    job: { of: 'ci.yml', name: 'relay' },
  },
  'relay/test/family/family.test.ts': {
    run: 'sh relay/test/family.sh',
    job: { of: 'ci.yml', name: 'relay' },
  },
  'tools/test/install/home-real.test.ts': {
    run: 'XINU_HOME_REAL=yes node --test tools/test/install/home-real.test.ts',
  },
};
/** Files with cases that nobody has built. What keeps them from being forgotten is a test of its own. */
export const NOWHERE: ReadonlySet<string> = new Set(['daemon/test/isolation/waiting.test.ts']);

export type Skip = string | false;
/** For what only a Mac has. */
export const onMac = (why: string): string => `${why}; ${MAC}`;
/** For what only Linux has (e.g. a case-sensitive disk). */
export const onLinux = (why: string): string => `${why}; ${LINUX}`;
/** For what a small trial leaves out. */
export const inWholeRun = (why: string): string => `${why}; ${WHOLE}`;
export const notYet = (why: string): string => `${why}; ${NOT_YET}`;
/** For a file of the list above. */
export function byCommand(why: string, file: string): string {
  const command = COMMANDS[file];
  if (command === undefined) throw new Error(`no command runs ${file}`);
  return `${why}; ${placeOf(command)}`;
}
const placeOf = ({ run, job }: Command): string =>
  `runs ${job === undefined ? 'by hand' : `in the job ${job.name} of ${job.of}`}: ${run}`;

interface Job {
  strategy?: { matrix?: Record<string, unknown[]> };
  env?: Record<string, unknown>;
  steps?: { run?: string }[];
}
/** Commands in a named job, expanding a single matrix axis passed through the job's environment. */
export function linesOf(workflow: string, name: string): string[] {
  const { jobs = {} } = parse(workflow) as { jobs?: Record<string, Job> };
  const { strategy, env = {}, steps = [] } = jobs[name] ?? {};
  const lines = steps.flatMap(({ run = '' }) => run.split('\n').map((l) => l.trim())).filter(Boolean);
  if (strategy?.matrix === undefined) return lines;
  const [axis, ...more] = Object.entries(strategy.matrix);
  if (axis === undefined || more.length !== 0 || !Array.isArray(axis[1])) return [];
  const [key, values] = axis;
  return values.flatMap((value) =>
    lines.map((line) =>
      line.replaceAll(/"\$([A-Z_]+)"/g, (as: string, v: string) =>
        env[v] === `\${{ matrix.${key} }}` ? String(value) : as,
      ),
    ),
  );
}

/** Whether a step runs the test of this name in this file. */
type Runs = (file: string, name: string) => boolean;
const RUNS: readonly (readonly [form: RegExp, runs: (what: string, name: string) => Runs])[] = [
  [
    /^pnpm test --package ([a-z]+)(?: --part "\$PART")?$/,
    (p) => (file) => file.startsWith(`${p}/test/`) && !LONG.test(file),
  ],
  [/^pnpm test:area ([a-z0-9-]+)$/, (area) => (file) => file.split('/')[2] === area],
  [
    /^pnpm --filter @xinu\/([a-z]+) test -- ([\w.-]+)$/,
    (p, begin) => (file, name) => file.startsWith(`${p}/test/`) && name.startsWith(begin),
  ],
  [
    /^pnpm evals --suite ([a-z]+)$/,
    (suite) => (file) => (SUITES[suite] ?? []).some((glob) => matchesGlob(file, glob)),
  ],
];
/** What the steps of a workflow run, by the lines that this file knows. */
export function runsOf(workflow: string): Runs {
  const { jobs = {} } = parse(workflow) as { jobs?: Record<string, { steps?: { run?: string }[] }> };
  const all = Object.values(jobs)
    .flatMap((j) => j.steps ?? [])
    .flatMap(({ run = '' }) =>
      RUNS.flatMap(([form, runs]) => {
        const [, what, name = ''] = form.exec(run.trim()) ?? [];
        return what === undefined ? [] : [runs(what, name)];
      }),
    );
  return (file, name) => all.some((runs) => runs(file, name));
}

export interface Skipped {
  /** From the root of the repository. */
  file: string;
  name: string;
  /** What the test gave as `skip`. */
  why: unknown;
}
export interface Here {
  /** The text of `mac.yml`. */
  mac: string;
  isMacOfGitHub: boolean;
  isLinuxOfGitHub?: boolean;
  isSmallTrial: boolean;
}
/** The skipped tests that give no reason, or name a place where they do not run. */
export function wrongSkips(skipped: readonly Skipped[], here: Here): string[] {
  const onTheMac = runsOf(here.mac);
  const wrong = ({ file, name, why }: Skipped): string | null => {
    if (typeof why !== 'string' || why === '') return 'gives no reason';
    const place = /^.+?; (runs .+)$/s.exec(why)?.[1];
    const command = COMMANDS[file];
    if (place === undefined) return 'does not say where it runs';
    if (place === MAC) {
      if (here.isMacOfGitHub) return 'is skipped at the place that it names';
      return command !== undefined || onTheMac(file, name) ? null : 'is run by no step of mac.yml';
    }
    if (place === LINUX) {
      return here.isLinuxOfGitHub === true ? 'is skipped at the place that it names' : null;
    }
    if (place === WHOLE) return here.isSmallTrial ? null : 'is left out of a whole run';
    if (place === NOT_YET) return NOWHERE.has(file) ? null : 'runs nowhere';
    return command !== undefined && place === placeOf(command) ? null : 'names a place that nobody knows';
  };
  return skipped.flatMap((s) => {
    const what = wrong(s);
    return what === null ? [] : [`${s.file}: "${s.name}" ${what}`];
  });
}
/** Where these tests run, for `wrongSkips`. */
export const isMacOfGitHub = (): boolean =>
  process.platform === 'darwin' && process.env['GITHUB_ACTIONS'] === 'true';
export const isLinuxOfGitHub = (): boolean =>
  process.platform === 'linux' && process.env['GITHUB_ACTIONS'] === 'true';
export const isTrialBranch = (ref: string | undefined): boolean =>
  ref?.startsWith('refs/heads/lane/try-') === true;
