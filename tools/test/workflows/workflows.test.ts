import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { git } from '../../src/git.ts';
import { ROOT } from '../../src/lib.ts';
import { selectTests } from '../../src/run-tests.ts';
import { partOf, weight } from '../../src/test-parts.ts';
import { checkAll, checkWorkflow, parsed } from '../../src/workflows.ts';
import {
  NO_LANE_FILE,
  cleanEnv,
  isSmallTrial,
  runAsync,
  runTool,
  scratchDir,
  scratchRepo,
} from '../helpers.ts';

const SHA = 'a'.repeat(40);
const CHECKOUT = `
      - uses: actions/checkout@${SHA} # v7.0.1
        with:
          persist-credentials: false`;

const HISTORY = `
  history:
    runs-on: ubuntu-24.04
    steps:${CHECKOUT}
          fetch-depth: 0
      - run: pnpm check:secrets
      - run: pnpm check:leaks`;

interface Parts {
  on?: string;
  top?: string;
  job?: string;
  steps?: string;
  runsOn?: string;
}

const flow = (p: Parts = {}): string => `
on: ${p.on ?? '\n  push:\n  pull_request:'}
${p.top ?? 'permissions:\n  contents: read'}
jobs:
  work:
    runs-on: ${p.runsOn ?? 'ubuntu-24.04'}
${p.job ?? ''}
    steps:${p.steps ?? CHECKOUT}
${HISTORY}
`;
const MANUAL = '\n  workflow_dispatch:';
const SECRET = '\n      - env:\n          K: ${{ secrets.KEY }}\n        run: ./go';
const cron = (...at: string[]): string =>
  `
  workflow_dispatch:
  schedule:${at
    .map(
      (c) => `
    - cron: '${c}'`,
    )
    .join('')}`;
const NIGHTLY = '0 3 * * *';
const WEEKLY = '30 4 * * 1';
const MONTHLY = '20 5 3 * *';
const env = (name: string, cond?: string): string =>
  `    environment: ${name}${cond === undefined ? '' : `\n    if: ${cond}`}`;
const MAIN = "github.ref == 'refs/heads/main'";
const TAG = "startsWith(github.ref, 'refs/tags/mac-v')";

const good: [string, string, Parts][] = [
  ['the base', 'ci.yml', {}],
  ['a local action', 'ci.yml', { steps: '\n      - uses: ./.github/actions/setup' }],
  ['a nightly schedule', 'evals.yml', { on: cron(NIGHTLY) }],
  ['a monthly look at what ages', 'upkeep.yml', { on: cron(MONTHLY) }],
  ['a secret in live on main', 'live.yml', { on: MANUAL, job: env('live', MAIN), steps: SECRET }],
  [
    'a secret in testflight on main',
    'testflight.yml',
    { on: MANUAL, job: env('testflight', MAIN), steps: SECRET },
  ],
  [
    'a secret in release on a tag',
    'release-mac.yml',
    { on: MANUAL, job: env('release', TAG), steps: SECRET },
  ],
  ['the room that only waits for a word', 'release-offer.yml', { on: MANUAL, job: env('offer', TAG) }],
];

const uses = (v: string): Parts => ({ steps: `\n      - uses: ${v}` });
const run = (v: string): Parts => ({ steps: `\n      - run: ${v}` });
const bad: [string, string, Parts, string][] = [
  ['an action at a tag', 'ci.yml', uses('actions/setup-node@v7'), 'action-not-pinned'],
  ['an action at a branch', 'ci.yml', uses('someone/thing@main'), 'action-not-pinned'],
  ['a short hash', 'ci.yml', uses(`someone/thing@${SHA.slice(0, 12)} # v1`), 'action-not-pinned'],
  ['a hash without its version', 'ci.yml', uses(`someone/thing@${SHA}`), 'action-not-pinned'],
  [
    'a tag in the one-line form',
    'ci.yml',
    { steps: '\n      - { uses: someone/thing@v1 }' },
    'action-not-pinned',
  ],
  ['a container action', 'ci.yml', uses('docker://alpine:3'), 'action-not-pinned'],
  ['a local action outside .github', 'ci.yml', uses('./.github/../tools/x'), 'action-not-pinned'],
  ['no permissions', 'ci.yml', { top: '' }, 'permissions-not-read-only'],
  ['write permissions', 'ci.yml', { top: 'permissions: write-all' }, 'permissions-not-read-only'],
  [
    'one more permission',
    'ci.yml',
    { top: 'permissions: { contents: read, id-token: write }' },
    'permissions-not-read-only',
  ],
  ['pull_request_target', 'ci.yml', { on: '[pull_request_target]' }, 'forbidden-trigger'],
  ['workflow_run', 'ci.yml', { on: '\n  workflow_run:\n    workflows: [ci]' }, 'forbidden-trigger'],
  // Anybody can comment, and the run would have the cache of main.
  ['a comment', 'other.yml', { on: '\n  issue_comment:' }, 'forbidden-trigger'],
  ['an issue', 'other.yml', { on: '[push, issues]' }, 'forbidden-trigger'],
  ['a self-hosted label', 'ci.yml', { runsOn: 'self-hosted' }, 'runner-not-hosted'],
  ['a self-hosted label in a list', 'ci.yml', { runsOn: '[self-hosted, ubuntu-24.04]' }, 'runner-not-hosted'],
  ['a runner group', 'ci.yml', { runsOn: '{ group: mine }' }, 'runner-not-hosted'],
  ['a label from an expression', 'ci.yml', { runsOn: '${{ matrix.os }}' }, 'runner-not-hosted'],
  [
    'an event field in a script',
    'ci.yml',
    run('echo ${{ github.event.pull_request.title }}'),
    'expression-in-script',
  ],
  ['the head branch in a script', 'ci.yml', run('echo ${{ github.head_ref }}'), 'expression-in-script'],
  ['an event field by way of env', 'ci.yml', run('echo ${{ env.TITLE }}'), 'expression-in-script'],
  ...['ci.yml', 'mac.yml', 'live.yml', 'testflight.yml', 'release-mac.yml', 'release-offer.yml'].map(
    (f): [string, string, Parts, string] => [
      `a schedule in ${f}`,
      f,
      { on: cron(NIGHTLY) },
      'schedule-not-allowed',
    ],
  ),
  ['a nightly look at what ages', 'upkeep.yml', { on: cron(NIGHTLY) }, 'schedule-not-allowed'],
  ['two looks a month', 'upkeep.yml', { on: cron(MONTHLY, '0 5 9 * *') }, 'schedule-not-allowed'],
  ['a monthly schedule', 'evals.yml', { on: cron(MONTHLY) }, 'schedule-not-allowed'],
  ['two nightly schedules', 'evals.yml', { on: cron(NIGHTLY, '0 5 * * *') }, 'schedule-not-allowed'],
  ['an hourly schedule', 'evals.yml', { on: cron('0 * * * *') }, 'schedule-not-allowed'],
  ['a weekly schedule without its job', 'evals.yml', { on: cron(NIGHTLY, WEEKLY) }, 'schedule-not-allowed'],
  ['a scheduled job with a secret', 'evals.yml', { on: cron(NIGHTLY), steps: SECRET }, 'evals-with-rights'],
  ['a job of evals with an environment', 'evals.yml', { on: MANUAL, job: env('live') }, 'evals-with-rights'],
  [
    'a job of evals that may write',
    'evals.yml',
    { on: MANUAL, job: '    permissions: { issues: write }' },
    'evals-with-rights',
  ],
  ['a secret in ci', 'ci.yml', { steps: SECRET }, 'secret-not-allowed'],
  ['a secret by index', 'ci.yml', { steps: SECRET.replace('.KEY', "['KEY']") }, 'secret-not-allowed'],
  [
    'all secrets',
    'ci.yml',
    { steps: SECRET.replace('secrets.KEY', 'toJSON(secrets)') },
    'secret-not-allowed',
  ],
  [
    'a secret outside a job',
    'other.yml',
    { top: 'permissions: { contents: read }\nenv: { K: "${{ secrets.K }}" }' },
    'secret-not-allowed',
  ],
  [
    'a secret in live from any branch',
    'live.yml',
    { on: MANUAL, job: env('live'), steps: SECRET },
    'secret-not-allowed',
  ],
  ['a secret without an environment', 'live.yml', { on: MANUAL, steps: SECRET }, 'secret-not-allowed'],
  ['a secret with another trigger', 'live.yml', { job: env('live'), steps: SECRET }, 'secret-not-allowed'],
  [
    'the wrong environment',
    'live.yml',
    { on: MANUAL, job: env('release'), steps: SECRET },
    'secret-not-allowed',
  ],
  [
    'testflight from any branch',
    'testflight.yml',
    { on: MANUAL, job: env('testflight'), steps: SECRET },
    'secret-not-allowed',
  ],
  [
    'release without its tag',
    'release-mac.yml',
    { on: MANUAL, job: env('release', MAIN), steps: SECRET },
    'secret-not-allowed',
  ],
  [
    'a secret in the room that only waits for a word',
    'release-offer.yml',
    { on: MANUAL, job: env('offer', TAG), steps: SECRET },
    'secret-not-allowed',
  ],
  [
    'that room without its tag',
    'release-offer.yml',
    { on: MANUAL, job: env('offer', MAIN) },
    'secret-not-allowed',
  ],
  [
    'that room in the workflow that signs',
    'release-mac.yml',
    { on: MANUAL, job: env('offer', TAG) },
    'secret-not-allowed',
  ],
  [
    'that room in another workflow',
    'testflight.yml',
    { on: MANUAL, job: env('offer', MAIN) },
    'secret-not-allowed',
  ],
  [
    'a condition that is always true',
    'release-mac.yml',
    { on: MANUAL, job: env('release', `${TAG} || true`), steps: SECRET },
    'secret-not-allowed',
  ],
  [
    'checkout that keeps the token',
    'ci.yml',
    uses(`actions/checkout@${SHA} # v7`),
    'checkout-keeps-credentials',
  ],
  [
    'a pin without room for its version',
    'ci.yml',
    { steps: `\n      - { uses: a/b@${SHA} }` },
    'action-not-pinned',
  ],
  ['checkout in capitals', 'ci.yml', uses(`Actions/Checkout@${SHA} # v7`), 'checkout-keeps-credentials'],
  ['a container by tag', 'ci.yml', { job: '    container: node:26' }, 'image-not-pinned'],
  ['a service by tag', 'ci.yml', { job: '    services: { db: { image: "x:1" } }' }, 'image-not-pinned'],
  [
    'a shell from an expression',
    'ci.yml',
    { steps: '\n      - run: x\n        shell: ${{ inputs.s }}' },
    'expression-in-script',
  ],
  [
    'a folder from an expression',
    'ci.yml',
    { steps: '\n      - run: x\n        working-directory: ${{ github.head_ref }}' },
    'expression-in-script',
  ],
  [
    'a default shell from an expression',
    'ci.yml',
    { job: '    defaults: { run: { shell: "${{ inputs.s }}" } }' },
    'expression-in-script',
  ],
  [
    'a title in a script action',
    'ci.yml',
    {
      steps: `\n      - uses: a/b@${SHA} # v1\n        with:\n          script: say(\${{ github.event.issue.title }})`,
    },
    'expression-in-script',
  ],
  ['eval', 'ci.yml', run('eval "$TITLE"'), 'script-runs-values'],
  [
    'a value into the environment of later steps',
    'ci.yml',
    run('echo "$T" >> "$GITHUB_ENV"'),
    'script-runs-values',
  ],
  ['a job that may write', 'ci.yml', { job: '    permissions: { packages: write }' }, 'write-permission'],
  ['a job that may write everything', 'mac.yml', { job: '    permissions: write-all' }, 'write-permission'],
  [
    'a secret after a text with braces',
    'ci.yml',
    { steps: SECRET.replace('secrets.KEY', "format('}}', 1) && secrets.A") },
    'secret-not-allowed',
  ],
  [
    'the cache of the package manager in a release',
    'release-mac.yml',
    {
      on: MANUAL,
      steps: `\n      - uses: a/b@${SHA} # v5\n        with:\n          package-manager-cache: true`,
    },
    'cache-in-release',
  ],
  [
    'a cache in a release',
    'release-mac.yml',
    { on: MANUAL, steps: `\n      - uses: actions/cache@${SHA} # v5` },
    'cache-in-release',
  ],
];

const rulesOf = (file: string, source: string): string[] =>
  checkWorkflow(`.github/workflows/${file}`, source).map((f) => f.rule);

/** What `mac` wants to hear of the daemon's tests before it is green. */
const DAEMON_PARTS = '1/10 2/10 3/10 4/10 5/10 6/10 7/10 8/10 9/10 10/10';

test('workflows.table: what is allowed passes', () => {
  for (const [name, file, parts] of good) assert.deepEqual(rulesOf(file, flow(parts)), [], name);
});

test('workflows.table: each clause of rules 10 to 14 is refused', () => {
  for (const [name, file, parts, rule] of bad)
    assert.deepEqual([...new Set(rulesOf(file, flow(parts)))], [rule], name);
  assert.deepEqual(rulesOf('ci.yml', 'jobs: [\n'), ['unreadable']);
  assert.deepEqual(
    rulesOf('ci.yml', 'on: push\non: pull_request_target\n'),
    ['unreadable'],
    'a key written twice',
  );
});

test('workflows.table: evals may have a nightly run and the weekly directory probe, and no third', () => {
  const probe = (...at: string[]): string =>
    flow({ on: cron(...at), job: `    if: github.event.schedule == '${WEEKLY}'` }).replace(
      '  work:',
      '  directory_probe:',
    );
  assert.deepEqual(rulesOf('evals.yml', probe(NIGHTLY, WEEKLY)), []);
  assert.deepEqual(rulesOf('evals.yml', probe(NIGHTLY, WEEKLY, '0 5 * * 2')), ['schedule-not-allowed']);
  assert.deepEqual(rulesOf('evals.yml', probe(NIGHTLY, '0 5 * * 2')), ['schedule-not-allowed']);
});

test('workflows.table: the guard job may read the sentinel and nothing else', () => {
  const guard = (secret: string): string =>
    flow({ steps: SECRET.replace('secrets.KEY', secret) }).replace('  work:', '  guard:');
  assert.deepEqual(rulesOf('ci.yml', guard('secrets.XINU_SENTINEL')), []);
  assert.deepEqual(rulesOf('ci.yml', guard('secrets.OTHER')), ['secret-not-allowed']);
  assert.deepEqual(rulesOf('mac.yml', guard('secrets.XINU_SENTINEL')), ['secret-not-allowed']);
});

test('workflows.table: composite actions and reusable workflows are checked too', (t) => {
  const tree = scratchDir(t);
  const put = (path: string, text: string): void => {
    mkdirSync(dirname(join(tree, path)), { recursive: true });
    writeFileSync(join(tree, path), text);
  };
  put('.github/workflows/ci.yml', flow());
  const missing = { rule: 'history-not-scanned', file: '.github/workflows/pushed.yml' };
  assert.deepEqual(checkAll(tree), [missing]);
  const pushed = (on: string): string => flow({ on }).replace('  history:', '  pushed:');
  for (const on of [MANUAL, 'push', "{ push: { branches: ['**'] } }"]) {
    put('.github/workflows/pushed.yml', pushed(on));
    assert.deepEqual(checkAll(tree), [missing], on);
  }
  put('.github/workflows/pushed.yml', pushed("{ push: { branches: ['**'], tags: ['**'] } }"));
  assert.deepEqual(checkAll(tree), []);
  const types = 'types: [opened, synchronize, reopened, ready_for_review]';
  put('.github/workflows/ci.yml', flow({ on: `{ pull_request: { ${types} } }` }));
  assert.deepEqual(checkAll(tree), []);
  for (const on of [
    '{ push: { branches: [main] } }',
    `{ pull_request: { ${types.replace('synchronize, ', '')} } }`,
    `{ pull_request: { ${types}, paths: ['daemon/**'] } }`,
  ]) {
    put('.github/workflows/ci.yml', flow({ on }));
    assert.deepEqual(checkAll(tree), [{ rule: 'history-not-scanned', file: '.github/workflows/ci.yml' }], on);
  }
  put('.github/workflows/ci.yml', flow());
  put('.github/actions/deep/er/action.yaml', 'runs:\n  using: composite\n  steps:\n    - uses: a/b@v1\n');
  put('.github/workflows/shared.yaml', flow({ on: '\n  workflow_call:', ...uses('a/b@v1') }));
  put(
    '.github/workflows/caller.yml',
    flow().replace(/ {4}runs-on[\s\S]*/, '    uses: a/b/.github/workflows/x.yml@main\n'),
  );
  const files = checkAll(tree).filter((f) => f.rule === 'action-not-pinned');
  assert.deepEqual([...new Set(files.map((f) => f.file))].sort(), [
    '.github/actions/deep/er/action.yaml',
    '.github/workflows/caller.yml',
    '.github/workflows/shared.yaml',
  ]);
});

test('workflows.table: the jobs that read the history stay whole', () => {
  const changes: [string, string][] = [
    ['  history:', '  other:'],
    ['fetch-depth: 0', 'fetch-depth: 1'],
    ['      - run: pnpm check:leaks', '      - run: pnpm check:leaks || true'],
    ['      - run: pnpm check:secrets', '      - run: pnpm check:secrets\n        continue-on-error: true'],
    ['      - run: pnpm check:secrets', '      - run: pnpm check:secrets\n        if: false'],
    ['      - run: pnpm check:secrets', "      - run: pnpm check:secrets\n        shell: 'true {0}'"],
    ['      - run: pnpm check:secrets', '      - run: pnpm check:secrets\n        working-directory: docs'],
    ['      - run: pnpm check:secrets', '      - run: rm -rf docs\n      - run: pnpm check:secrets'],
    ['  history:', '  history:\n    needs: work'],
    ['  history:', '  history:\n    env: { PATH: docs }'],
    ['  history:', '  history:\n    strategy: { matrix: { a: [1], exclude: [{ a: 1 }] } }'],
    ['fetch-depth: 0', 'fetch-depth: 0\n          ref: main'],
    ['jobs:', "defaults: { run: { shell: 'true {0}' } }\njobs:"],
    ['jobs:', 'env: { PATH: docs }\njobs:'],
  ];
  for (const [from, to] of changes) {
    assert.ok(flow().includes(from));
    assert.deepEqual(rulesOf('ci.yml', flow().replace(from, to)), ['history-job-changed'], to);
  }
  assert.deepEqual(rulesOf('pushed.yml', flow()), ['history-job-changed']);
  const leaks = '      - run: pnpm check:leaks';
  for (const run of ['pnpm evals:log-check', 'pnpm check:kept'])
    assert.deepEqual(rulesOf('ci.yml', flow().replace(leaks, `${leaks}\n      - run: ${run}`)), []);
  const instead = flow().replace(leaks, '      - run: pnpm evals:log-check');
  assert.deepEqual(rulesOf('ci.yml', instead), ['history-job-changed']);
});

test('workflows.table: a workflow says what starts it', () => {
  for (const on of ['On: push', 'true: push'])
    assert.deepEqual(rulesOf('other.yml', flow().replace(/on: \n {2}push:\n {2}pull_request:/, on)), [
      'forbidden-trigger',
    ]);
});

const MAC = readFileSync(join(ROOT, '.github/workflows/mac.yml'), 'utf8');

test('workflows.draft: a draft takes no Mac, in whatever way a workflow asks for one', () => {
  assert.deepEqual(rulesOf('mac.yml', MAC), []);
  const condition = ' && github.event.pull_request.draft != true';
  assert.equal(MAC.split(condition).length, 7, 'host, distribution, phone, shared, the Mac app and daemon');
  const changes: [string, string][] = [
    [condition, ''],
    [condition, `${condition} || true`],
    [condition, ' && github.event.pull_request.draft'],
    [`needs.changes.outputs.changed == 'true'${condition}`, `always()${condition}`],
    [', ready_for_review', ''],
    ['synchronize, ', ''],
    ['    if: always()\n', ''],
    ['phone, shared, pictures, ', 'phone, pictures, '],
    ['          DRAFT: ${{ github.event.pull_request.draft == true }}\n', ''],
    ["'draft, mac not tried'", "'mac'"],
    ["github.event.pull_request.draft == true && 'draft, mac not tried' || ", ''],
  ];
  for (const [from, to] of changes) {
    assert.ok(MAC.includes(from), from);
    assert.deepEqual(rulesOf('mac.yml', MAC.replace(from, to)), ['mac-for-a-draft'], `${from} -> ${to}`);
  }
  for (const label of ['xcode-27', 'macos-26', '[macos-26]', '{ labels: xcode-27 }'])
    assert.ok(rulesOf('other.yml', flow({ runsOn: label })).includes('mac-for-a-draft'), label);
  assert.deepEqual(rulesOf('lane.yml', flow({ on: '\n  push:', runsOn: 'xcode-27' })), []);
});

test('workflows.draft: whatever a Mac job builds, runs or reads makes it run, in a pull request of that alone', (t) => {
  const { changes } = (parsed(MAC) as { jobs: { changes: { steps: { id?: string; run?: string }[] } } }).jobs;
  const run = changes.steps.find((s) => s.id === 'compare')?.run ?? '';
  // Of everything here only this is left out: looks of code, what Linux alone runs, and words, which a test compares
  // on Linux as well. A new folder has to be put into the list of the workflow, or here. A small trial brings its script
  // and the committed lane.yml under another name.
  const NOT_ON_A_MAC = [
    ...[
      '.lane-try.sh',
      '.lane-own.yml',
      '.gitignore',
      '.prettierignore',
      '.prettierrc.json',
      'eslint.config.js',
      'tsconfig.base.json',
    ],
    ...[
      'AGENTS.md',
      'CONTRIBUTING.md',
      'LICENSE',
      'README.md',
      'SECURITY.md',
      'assets',
      'docs',
      'relay',
      'shared',
      'spikes',
    ],
  ];
  const paths = (/paths=\((.+)\)/.exec(run)?.[1] ?? '').split(' ');
  const here = new Set(
    git(ROOT, ['ls-files'])
      .trim()
      .split('\n')
      .map((f) => f.split('/')[0] ?? ''),
  );
  // It comes with the first note, and a release is a request that changes nothing else.
  here.add('releases');
  assert.deepEqual(
    [...here].filter((f) => !paths.includes(f) && !NOT_ON_A_MAC.includes(f)),
    [],
  );

  const repo = scratchRepo(t);
  repo.write('README.md', 'one');
  const BASE = repo.commit('feat: one');
  const isChanged = (file: string): boolean => {
    repo.git('checkout', '--quiet', '-B', 'change', BASE);
    repo.write(file, 'two');
    repo.commit('fix: two');
    const env = cleanEnv({ BASE, GITHUB_OUTPUT: '/dev/null' });
    const said = spawnSync('bash', ['-eo', 'pipefail', '-c', run], { cwd: repo.dir, env, encoding: 'utf8' });
    assert.match(said.stdout, /^changed=(true|false)\n$/, said.stderr);
    return said.stdout === 'changed=true\n';
  };
  for (const file of [
    ...['scripts/install-mac.sh', 'cli/src/main.ts', 'recipes/bots/one.json', 'security/corpus/one.yaml'],
    ...['fakes/house/index.ts', 'docs/operations/loss-export-retirement.md'],
    ...['releases/0.1.0/made-from.json', 'releases/next/one.md'],
  ])
    assert.equal(isChanged(file), true, file);
  for (const file of ['README.md', 'docs/plan/CHANGES.md', 'relay/README.md'])
    assert.equal(isChanged(file), false, file);
});

/** What `mac` wants to hear of the phone's tests before it is green. */
const PHONE_PARTS = '1/9 2/9 3/9 4/9 5/9 6/9 7/9 8/9 9/9';

test('workflows.draft: the job that tells for all is green only for what was tried, or needs no trial', () => {
  const mac = parsed(MAC) as { jobs: { mac: { steps: { run: string }[] } } };
  const run = mac.jobs.mac.steps[0]?.run ?? '';
  const green = (CHANGED: string, DRAFT: string, RESULTS: string): boolean => {
    const isTried = CHANGED === 'true' && DRAFT === 'false';
    const PHONE = isTried ? PHONE_PARTS : '  ';
    const SHARED = isTried ? 'mac phone mac_views phone_views' : ' ';
    const DAEMON = isTried ? DAEMON_PARTS : '  ';
    const env = cleanEnv({ CHANGED, DRAFT, RESULTS, PHONE, SHARED, DAEMON });
    return spawnSync('bash', ['-eo', 'pipefail', '-c', run], { env }).status === 0;
  };
  const all = (end: string): string => `success ${Array(5).fill(end).join(' ')}`;
  assert.equal(green('true', 'false', all('success')), true, 'tried');
  assert.equal(green('false', 'false', all('skipped')), true, 'nothing that a Mac could tell');
  // Under a name that proves nothing, which `workflows.suite` holds: the check `mac` is missing then.
  assert.equal(green('true', 'true', all('skipped')), true, 'a draft that was not tried');
  assert.equal(green('false', 'true', all('skipped')), true, 'one with nothing that a Mac could tell');
  assert.equal(green('', 'true', 'failure skipped'), false, 'nobody knows what changed');
  assert.equal(green('true', 'false', all('skipped')), false, 'one that is ready and was not tried');
  for (const end of ['skipped', 'failure', 'cancelled'])
    assert.equal(green('true', 'false', all('success').replace(/success$/, end)), false, end);
});

test('workflows.draft: a draft repeats no long run on Linux, and is not green without it', () => {
  const ci = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
  const { on, jobs } = parsed(ci) as {
    on: { pull_request: { types: string[] } };
    jobs: Record<string, { name?: string; if?: string; needs?: string[]; steps: { run?: string }[] }>;
  };
  assert.ok(['synchronize', 'ready_for_review'].every((type) => on.pull_request.types.includes(type)));
  for (const long of ['static', 'test']) {
    assert.equal(jobs[long]?.if, 'github.event.pull_request.draft != true');
    assert.ok(jobs['ci']?.needs?.includes(long));
  }
  const run = jobs['ci']?.steps[0]?.run ?? '';
  const green = (DRAFT: string, RESULTS: string): boolean =>
    spawnSync('bash', ['-eo', 'pipefail', '-c', run], { env: cleanEnv({ DRAFT, RESULTS }) }).status === 0;
  assert.equal(green('false', 'success success success'), true);
  for (const end of ['skipped', 'failure', 'cancelled'])
    assert.equal(green('false', `${end} success success`), false, `ready, and ${end}`);
  assert.equal(green('true', 'skipped skipped success'), true, 'a draft with nothing red');
  for (const end of ['failure', 'cancelled'])
    assert.equal(green('true', `skipped skipped ${end}`), false, `a draft, and ${end}`);

  // What is green for a draft is not the check that `main` requires: a check that is missing lets nothing be merged.
  assert.equal(
    jobs['ci']?.name,
    "${{ github.event.pull_request.draft == true && 'draft, ci not tried' || 'ci' }}",
  );
  assert.equal(jobs['ci'].if, 'always()');
  const changes: [string, string][] = [
    ["'draft, ci not tried'", "'ci'"],
    ["    name: ${{ github.event.pull_request.draft == true && 'draft, ci not tried' || 'ci' }}\n", ''],
    ['needs: [static, test, ', 'needs: [test, '],
  ];
  for (const [from, to] of changes) {
    assert.ok(ci.includes(from), from);
    assert.deepEqual(rulesOf('ci.yml', ci.replace(from, to)), ['mac-for-a-draft'], `${from} -> ${to}`);
  }
});

test(
  'workflows.lane: its run is green for GitHub in any case, and a red check on Linux still keeps the Macs away',
  { skip: NO_LANE_FILE },
  () => {
    interface Job {
      'runs-on': string;
      needs?: string[];
      if?: string;
      outputs?: Record<string, string>;
      'continue-on-error'?: boolean;
      steps: {
        id?: string;
        if?: string;
        run?: string;
        env?: Record<string, string>;
        'continue-on-error'?: boolean;
      }[];
    }
    const { jobs } = parsed(readFileSync(join(ROOT, '.github/workflows/lane.yml'), 'utf8')) as {
      jobs: Record<string, Job> & Record<'static' | 'test' | 'linux', Job>;
    };
    for (const [name, job] of Object.entries(jobs)) {
      assert.equal(job['continue-on-error'], true, name);
      // A step that may fail would leave its job green, and the job is what tells.
      assert.ok(
        job.steps.every((s) => s['continue-on-error'] === undefined),
        name,
      );
      if (job['runs-on'] === 'ubuntu-24.04') continue;
      assert.deepEqual(job.needs, ['changes', 'linux'], name);
      assert.equal(
        job.if,
        `needs.linux.outputs.passed == 'yes' && needs.changes.outputs.${name} == 'true'`,
        name,
      );
    }

    const said = (script: string, env: Record<string, string>): { status: number | null; output: string } => {
      const r = spawnSync('bash', ['-eo', 'pipefail', '-c', `(\n${script}\n) | cat`], {
        env: cleanEnv({ GITHUB_OUTPUT: '/dev/stdout', ...env }),
        encoding: 'utf8',
      });
      return { status: r.status, output: r.stdout };
    };
    // The last step says it, so GitHub comes to it only when all others have passed.
    const last = (job: Job): string => {
      const step = job.steps.at(-1);
      assert.deepEqual([step?.id, step?.if], ['passed', undefined]);
      return step?.run ?? '';
    };
    assert.deepEqual(jobs.static.outputs, { passed: '${{ steps.passed.outputs.passed }}' });
    assert.equal(said(last(jobs.static), {}).output, 'passed=yes\n');
    const fourteen = Array.from({ length: 14 }, (_, i) => `part_${String(i + 1)}`);
    assert.deepEqual(
      jobs.test.outputs,
      Object.fromEntries(fourteen.map((n) => [n, `\${{ steps.passed.outputs.${n} }}`])),
    );
    assert.equal(said(last(jobs.test), { PART: '14/14' }).output, 'part_14=14/14\n');

    assert.deepEqual(jobs.linux.needs, ['changes', 'static', 'test']);
    assert.deepEqual(jobs.linux.outputs, { passed: '${{ steps.count.outputs.passed }}' });
    const [count] = jobs.linux.steps;
    assert.equal(count?.id, 'count');
    assert.deepEqual(count.env, {
      STATIC: '${{ needs.static.outputs.passed }}',
      TESTS: fourteen.map((n) => `\${{ needs.test.outputs.${n} }}`).join(' '),
    });
    const passed = (STATIC: string, parts: readonly string[]): boolean => {
      const TESTS = fourteen.map((_, i) => parts[i] ?? '').join(' ');
      const { status, output } = said(count.run ?? '', { STATIC, TESTS });
      assert.equal(output.includes('passed=yes'), status === 0, output);
      return status === 0;
    };
    for (const many of [13, 14]) {
      const parts = Array.from({ length: many }, (_, i) => `${String(i + 1)}/${String(many)}`);
      assert.equal(passed('yes', parts), true, `all ${String(many)}`);
      assert.equal(passed('', parts), false, 'static is red');
      parts.forEach((part, i) => assert.equal(passed('yes', parts.with(i, '')), false, `${part} is red`));
    }
    assert.equal(passed('yes', []), false, 'no part at all');
  },
);

test('workflows.draft: every part of the phone is counted, also when the job looks green without it', () => {
  interface Step {
    id?: string;
    run?: string;
    env?: Record<string, string>;
  }
  const { phone, mac } = (
    parsed(MAC) as {
      jobs: {
        phone: { strategy: { matrix: { part: string[] } }; outputs: Record<string, string>; steps: Step[] };
        mac: { steps: Step[] };
      };
    }
  ).jobs;
  const parts = phone.strategy.matrix.part;
  const names = parts.map((_, i) => `part_${String(i + 1)}`);
  assert.deepEqual(
    phone.outputs,
    Object.fromEntries(names.map((n) => [n, `\${{ steps.tests.outputs.${n} }}`])),
  );
  assert.equal(mac.steps[0]?.env?.['PHONE'], names.map((n) => `\${{ needs.phone.outputs.${n} }}`).join(' '));

  // What a part says at its end, with an `xcodebuild` that passes and one that fails. Node gives it a socket as stdout,
  // which cannot be opened by its name; the pipe to `cat` can.
  const tests = phone.steps.find((s) => s.id === 'tests')?.run ?? '';
  const said = (PART: string, status: number, ran = 0): string =>
    spawnSync(
      'bash',
      [
        '-e',
        '-c',
        `node() { [ $# -lt 3 ] || case "$1" in *phone-tests.ts) return ${String(ran)};; esac; }\nxcrun() { :; }\n` +
          `xcodebuild() { return ${String(status)}; }\n(\n${tests}) | cat`,
      ],
      {
        env: cleanEnv({ PART, GITHUB_OUTPUT: '/dev/stdout' }),
        encoding: 'utf8',
      },
    ).stdout;
  parts.forEach((part, i) => {
    assert.equal(said(part, 0), `part_${String(i + 1)}=${part}\n`);
    assert.equal(said(part, 65), '', 'tests that failed');
    assert.equal(said(part, 0, 1), '', 'a class in which no test passed');
  });

  const green = (PHONE: string): boolean => {
    const RESULTS = Array(7).fill('success').join(' ');
    const others = { SHARED: 'mac phone mac_views phone_views', DAEMON: DAEMON_PARTS };
    const env = cleanEnv({ CHANGED: 'true', DRAFT: 'false', RESULTS, PHONE, ...others });
    return spawnSync('bash', ['-eo', 'pipefail', '-c', mac.steps[0]?.run ?? ''], { env }).status === 0;
  };
  assert.equal(green(parts.join(' ')), true, 'all of them');
  parts.forEach((part, i) =>
    assert.equal(green(parts.with(i, '').join(' ')), false, `${part} is missing or was skipped`),
  );
  assert.equal(green('1/4 2/4 3/4'), false, 'a fourth part that nobody counts');
  assert.equal(green('  '), false, 'none');
});

test('workflows.draft: the shared packages are counted on the Mac and on the phone', () => {
  interface Step {
    id?: string;
    if?: string;
    run?: string;
    env?: Record<string, string>;
    'continue-on-error'?: boolean;
  }
  const { shared, mac } = (
    parsed(MAC) as {
      jobs: {
        shared: {
          strategy: { matrix: { place: string[] } };
          outputs: Record<string, string>;
          steps: Step[];
        };
        mac: { steps: Step[] };
      };
    }
  ).jobs;
  const places = shared.strategy.matrix.place;
  assert.deepEqual(places, ['mac', 'phone', 'mac_views', 'phone_views']);
  assert.deepEqual(
    shared.outputs,
    Object.fromEntries(places.map((p) => [p, `\${{ steps.passed.outputs.${p} }}`])),
  );
  assert.equal(
    mac.steps[0]?.env?.['SHARED'],
    places.map((p) => `\${{ needs.shared.outputs.${p} }}`).join(' '),
  );

  // The last step says it, so GitHub comes to it only when all others have passed.
  const last = shared.steps.at(-1);
  assert.ok(last !== undefined);
  assert.equal(last.id, 'passed');
  assert.equal(last.if, undefined);
  assert.ok(shared.steps.every((s) => s['continue-on-error'] === undefined));
  const script: string = last.run ?? '';
  for (const PLACE of places) {
    const said = spawnSync('bash', ['-e', '-c', `(\n${script}\n) | cat`], {
      env: cleanEnv({ PLACE, GITHUB_OUTPUT: '/dev/stdout' }),
      encoding: 'utf8',
    });
    assert.equal(said.stdout, `${PLACE}=${PLACE}\n`);
  }

  const green = (SHARED: string): boolean => {
    const RESULTS = Array(7).fill('success').join(' ');
    const others = { PHONE: PHONE_PARTS, DAEMON: DAEMON_PARTS };
    const env = cleanEnv({ CHANGED: 'true', DRAFT: 'false', RESULTS, SHARED, ...others });
    return spawnSync('bash', ['-eo', 'pipefail', '-c', mac.steps[0]?.run ?? ''], { env }).status === 0;
  };
  assert.equal(green(places.join(' ')), true, 'all four parts');
  for (const some of [...places.map((_, i) => places.with(i, '').join(' ')), 'mac phone', ' ', ''])
    assert.equal(green(some), false, `${JSON.stringify(some)}: a place is missing or was skipped`);
});

test('workflows.draft: every part of the daemon is counted, and together they run all that one job ran', () => {
  interface Step {
    id?: string;
    if?: string;
    run?: string;
    env?: Record<string, string>;
    'continue-on-error'?: boolean;
  }
  const { daemon, mac } = (
    parsed(MAC) as {
      jobs: {
        daemon: { strategy: { matrix: { part: string[] } }; outputs: Record<string, string>; steps: Step[] };
        mac: { steps: Step[] };
      };
    }
  ).jobs;
  const parts = daemon.strategy.matrix.part;
  const names = parts.map((_, i) => `part_${String(i + 1)}`);
  assert.deepEqual(
    daemon.outputs,
    Object.fromEntries(names.map((n) => [n, `\${{ steps.passed.outputs.${n} }}`])),
  );
  assert.equal(
    mac.steps[0]?.env?.['DAEMON'],
    names.map((n) => `\${{ needs.daemon.outputs.${n} }}`).join(' '),
  );

  // What a part runs: the steps without a part of their own, and those that name it.
  const runs = (part: string): string[] =>
    daemon.steps.flatMap((s) => {
      const of = /matrix\.part == '([^']+)'/.exec(s.if ?? '')?.[1];
      return s.run !== undefined && (of === undefined || of === part) ? [s.run] : [];
    });
  const tests = 'pnpm test --package daemon --part "$PART"';
  for (const part of parts) assert.ok(runs(part).includes(tests), part);
  const all = selectTests(ROOT, { package: 'daemon' });
  assert.deepEqual(parts.flatMap((part) => partOf(all, part)).sort(), all);
  for (const long of [
    'pnpm test:area isolation-long',
    'pnpm test:area composition-long',
    'pnpm test:area documents-long',
    'pnpm evals --suite composition',
    'pnpm evals --suite tasks',
  ])
    assert.equal(parts.filter((part) => runs(part).includes(long)).length, 1, long);

  // The last step says it, so GitHub comes to it only when all others have passed.
  const last = daemon.steps.at(-1);
  assert.ok(last !== undefined);
  assert.equal(last.id, 'passed');
  assert.equal(last.if, undefined);
  assert.ok(daemon.steps.every((s) => s['continue-on-error'] === undefined));
  const script: string = last.run ?? '';
  parts.forEach((PART, i) => {
    const said = spawnSync('bash', ['-e', '-c', `(\n${script}\n) | cat`], {
      env: cleanEnv({ PART, GITHUB_OUTPUT: '/dev/stdout' }),
      encoding: 'utf8',
    });
    assert.equal(said.stdout, `part_${String(i + 1)}=${PART}\n`);
  });

  const green = (DAEMON: string): boolean => {
    const RESULTS = Array(7).fill('success').join(' ');
    const others = { PHONE: PHONE_PARTS, SHARED: 'mac phone mac_views phone_views' };
    const env = cleanEnv({ CHANGED: 'true', DRAFT: 'false', RESULTS, DAEMON, ...others });
    return spawnSync('bash', ['-eo', 'pipefail', '-c', mac.steps[0]?.run ?? ''], { env }).status === 0;
  };
  assert.equal(green(parts.join(' ')), true, 'all');
  parts.forEach((part, i) =>
    assert.equal(green(parts.with(i, '').join(' ')), false, `${part} is missing or was skipped`),
  );
  assert.equal(green(' '), false, 'none');
});

test(
  'workflows.checks: a red check hides none that comes after it, and nothing runs without the set-up',
  { skip: NO_LANE_FILE },
  () => {
    interface Step {
      id?: string;
      if?: string;
      uses?: string;
      run?: string;
    }
    const several: string[] = [];
    for (const file of ['ci.yml', 'lane.yml', 'mac.yml']) {
      const { jobs } = parsed(readFileSync(join(ROOT, '.github/workflows', file), 'utf8')) as {
        jobs: Record<string, { steps: Step[] }>;
      };
      for (const [name, { steps }] of Object.entries(jobs)) {
        const isSetUp = (s: Step): boolean => /^\.\/\.github\/actions\/(setup|xcode)$/.test(s.uses ?? '');
        const ready = steps.findLastIndex(isSetUp);
        const checks = steps.slice(ready + 1).filter((s) => s.id !== 'passed');
        // `check:workflows` holds `history` to a form that knows no condition at all.
        if (ready < 0 || checks.length < 2 || name === 'history') continue;
        several.push(`${file}/${name}`);
        assert.equal(steps[ready]?.id, 'ready', `${file}/${name}`);
        for (const { if: condition = '', run, uses } of checks)
          assert.match(
            condition,
            /^\$\{\{ !cancelled\(\) && steps\.ready\.outcome == 'success'( && matrix\.\w+ == '[^']+')? \}\}$/,
            `${file}/${name}: ${run ?? uses ?? ''}`,
          );
      }
    }
    assert.deepEqual(several, [
      ...['ci.yml/static', 'ci.yml/supply', 'ci.yml/relay'],
      ...['lane.yml/static', 'lane.yml/host', 'lane.yml/shared', 'lane.yml/phone', 'lane.yml/mac_client'],
      ...['mac.yml/host', 'mac.yml/distribution', 'mac.yml/phone', 'mac.yml/shared', 'mac.yml/pictures'],
      ...['mac.yml/mac_client', 'mac.yml/daemon'],
    ]);
  },
);

test(
  'workflows.checks: the style of Swift is asked once and stops no other check',
  { skip: NO_LANE_FILE },
  () => {
    const jobsOf = (file: string) =>
      (
        parsed(readFileSync(join(ROOT, '.github', file), 'utf8')) as {
          jobs: Record<string, { steps: { run?: string; uses?: string }[] }>;
        }
      ).jobs;
    const style = 'xcrun swift-format lint --strict --recursive --parallel apps';
    // In the set-up one line that is too long would leave every job without a single test.
    assert.doesNotMatch(readFileSync(join(ROOT, '.github/actions/xcode/action.yml'), 'utf8'), /swift-format/);
    const asks = (file: string): string[] =>
      Object.entries(jobsOf(file)).flatMap(([name, { steps = [] }]) =>
        steps.filter((s) => s.run === style).map(() => name),
      );
    assert.deepEqual(asks('workflows/mac.yml'), ['host']);
    // A lane tries only the parts that it changed, so each of its Mac jobs asks.
    const onMac = Object.entries(jobsOf('workflows/lane.yml')).flatMap(([name, { steps = [] }]) =>
      steps.some((s) => s.uses === './.github/actions/xcode') ? [name] : [],
    );
    assert.deepEqual(asks('workflows/lane.yml'), onMac);
    assert.ok(onMac.length >= 4);
  },
);

test('workflows.trial: only a small trial, which has a lane.yml of its own, leaves out the tests about that file', () => {
  const real = 'jobs:\n  static: {}\n  test: {}\n';
  const own = 'jobs:\n  try: {}\n';
  assert.equal(isSmallTrial('refs/heads/lane/try-some-lane', own), true);
  assert.equal(
    isSmallTrial('refs/heads/lane/try-some-lane', real),
    false,
    'one that brought the committed file',
  );
  for (const ref of ['refs/heads/lane/some-lane', 'refs/heads/main', 'refs/pull/5/merge', undefined])
    assert.equal(isSmallTrial(ref, own), false, `${ref ?? 'no branch'}: the committed file is a wrong one`);
});

test('workflows.checks: what only a Mac can answer has a step on one', () => {
  const { jobs } = parsed(MAC) as {
    jobs: Record<string, { steps: { run?: string; uses?: string; env?: Record<string, string> }[] }>;
  };
  const step = (job: string, run: string) => jobs[job]?.steps.find((s) => s.run === run);
  // On Linux these tests of the command line are skipped, and a skipped test is green there.
  assert.ok(step('host', 'pnpm --filter @xinu/cli test -- stop.elsewhere'));
  assert.ok(step('distribution', 'pnpm test:area install'));
  assert.ok(jobs['distribution']?.steps.some((s) => s.uses === './.github/actions/host-app'));
  assert.ok(step('distribution', 'pnpm test:area owner-setup'));
  assert.ok(jobs['distribution']?.steps.some((s) => s.run?.includes('apps/ios/Tools/take-project.sh')));
  const source = readFileSync(join(ROOT, 'cli/test/cli/stop-program.test.ts'), 'utf8');
  assert.equal(source.match(/'stop\.elsewhere: [^']+',\s*\{ skip \}/g)?.length, 2);
  // A Swift package that no project lists has its tests run by a step of its own, or by nobody.
  assert.ok(
    step('host', 'swift test --package-path apps/mac/Packages/OwnMac --scratch-path "$RUNNER_TEMP/own-mac"'),
  );
  // Two groups of the host's tests need the daemon. They run in what was built for the others, and none may be skipped.
  const joined = jobs['host']?.steps.find((s) => s.run?.includes('xcodebuild test-without-building'));
  for (const [group, file, name] of [
    ['BackupTests/ClearingTests', 'Packages/Backup/Tests/ClearingTests.swift', 'XINU_CLEARING'],
    [
      'LinkProgramTests/WholeChainTests',
      'Tools/xinu-link/Tests/LinkProgramTests/WholeChainTests.swift',
      'XINU_SERVER',
    ],
  ] as const) {
    const [bundle = '', suite = ''] = group.split('/');
    const swift = readFileSync(join(ROOT, 'apps/mac', file), 'utf8');
    assert.ok(swift.includes(`environment["${name}"]`) && swift.includes(`struct ${suite} `), group);
    assert.match(
      joined?.env?.[`TEST_RUNNER_${name}`] ?? '',
      /^node \$\{\{ github\.workspace \}\}\/daemon\/test\/support\//,
    );
    const run = joined?.run ?? '';
    assert.ok(run.includes(`-only-testing:${group} `), group);
    // The bundle has no other group in this run, so a test that passed in it is one of the group.
    assert.match(run, new RegExp(`shared-tests\\.ts ran \\S+ .*\\b${bundle}\\b`));
  }
  // Both tests of this area build one Swift package; with a folder of their own each would build it anew.
  const long = step('daemon', 'pnpm test:area composition-long');
  assert.equal(long?.env?.['XINU_SWIFT_SCRATCH'], '${{ runner.temp }}/composition');
});

test(
  'workflows.lane: retry a stalled checkout at the exact commit without history or tags',
  { skip: NO_LANE_FILE },
  (t) => {
    const { jobs } = parsed(readFileSync(join(ROOT, '.github/workflows/lane.yml'), 'utf8')) as {
      jobs: { test: { 'timeout-minutes': number; steps: { run?: string }[] } };
    };
    assert.equal(jobs.test['timeout-minutes'], 25);
    const script = jobs.test.steps[0]?.run ?? '';
    const source = scratchRepo(t);
    source.commit('first');
    source.write('proof', 'pinned');
    const sha = source.commit('second');
    source.git('tag', 'not-needed');
    source.write('proof', 'newer');
    source.commit('third');
    const dir = scratchDir(t);
    const env = cleanEnv({
      GITHUB_SERVER_URL: 'file://' + dirname(source.dir),
      GITHUB_REPOSITORY: basename(source.dir),
      GITHUB_SHA: sha,
      GITHUB_REF_NAME: 'lane/desk-build',
    });
    const simulate = `calls=0
timeout() {
  calls=$((calls + 1))
  [ "$3" = 90s ] || exit 99
  if [ "$calls" -lt 3 ]; then return 124; fi
  shift 3
  "$@"
}
`;
    const result = spawnSync('bash', ['-c', simulate + script], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const read = (...args: string[]): string =>
      execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' }).trim();
    assert.equal(read('rev-parse', 'HEAD'), sha);
    assert.equal(read('rev-list', '--count', 'HEAD'), '1');
    assert.equal(read('tag'), '');
    assert.equal(readFileSync(join(dir, 'proof'), 'utf8'), 'pinned');
    const stalled = 'timeout() { echo stalled; return 124; }\n';
    const failed = spawnSync('bash', ['-c', stalled + script], {
      cwd: scratchDir(t),
      env,
      encoding: 'utf8',
    });
    assert.equal(failed.status, 1);
    assert.equal(failed.stdout.trim(), 'stalled\nstalled\nstalled');
  },
);

test(
  'workflows.parts: every test file is in one part, and what the desk joins takes the most machines',
  { skip: NO_LANE_FILE },
  () => {
    const partsOf = (file: string): unknown =>
      (
        parsed(readFileSync(join(ROOT, '.github/workflows', file), 'utf8')) as {
          jobs: { test: { strategy: { matrix: { part: unknown } } } };
        }
      ).jobs.test.strategy.matrix.part;
    const [, desk = '', others = ''] =
      /^\$\{\{ fromJSON\(startsWith\(github\.ref, 'refs\/heads\/lane\/desk-'\) && '([^']+)' \|\| '([^']+)'\) \}\}$/.exec(
        String(partsOf('lane.yml')),
      ) ?? [];
    const lists = [desk, others].map((list) => JSON.parse(list) as string[]);
    assert.deepEqual(
      lists.map((list) => list.length),
      [14, 13],
    );
    const files = selectTests(ROOT, {});
    for (const list of [...lists, partsOf('ci.yml') as string[]]) {
      const parts = list.map((part) => partOf(files, part));
      assert.deepEqual(parts.flat().sort(), files, list.join(' '));
      // On Dec 28 slow machines did 180 seconds of the files in a minute, three at once. Keep the original 16-minute test budget,
      // leaving the extra checkout allowance for network delays.
      for (const [i, part] of parts.entries()) {
        const minutes = part.reduce((sum, file) => sum + weight(file), 0) / 180;
        assert.ok(minutes < 20 * 0.8, `${list[i] ?? ''} takes about ${String(Math.round(minutes))} minutes`);
      }
    }
  },
);

test('workflows.suite: a branch of its own takes the Mac jobs, tries all of them and is no way to main', () => {
  const { on, concurrency, jobs } = parsed(MAC) as {
    on: { push: { branches: string[] }; pull_request: { types: string[]; branches?: string[] } };
    concurrency: Record<string, string>;
    jobs: Record<
      string,
      { name?: string; steps: { id?: string; run?: string; env?: Record<string, string> }[] }
    >;
  };
  // A repair gets its tag before main has it, so its own branch is tried whole, under the usual name.
  assert.deepEqual(on.push.branches, ['main', 'suite/**', 'repair/**']);
  assert.equal(on.pull_request.branches, undefined, 'every pull request is tried as before');
  // Each branch has a line of its own, and a push ends no run of another.
  assert.equal(concurrency['group'], 'mac-${{ github.ref }}');
  // GitHub takes a check by its name, on whatever branch the same commit had it.
  assert.equal(
    jobs['mac']?.name,
    "${{ startsWith(github.ref, 'refs/heads/suite/') && 'suite' " +
      "|| github.event.pull_request.draft == true && 'draft, mac not tried' || 'mac' }}",
  );

  // The push before it is no base: after a red suite, a push that changes a text alone would be green without a trial.
  const compare = jobs['changes']?.steps.find((s) => s.id === 'compare');
  assert.equal(
    compare?.env?.['BASE'],
    "${{ github.event.pull_request.base.sha || (github.ref == 'refs/heads/main' && github.event.before) || '' }}",
  );
  const said = (BASE: string): string =>
    spawnSync('bash', ['-e', '-c', `(\n${compare.run ?? ''}\n) | cat`], {
      env: cleanEnv({ BASE, GITHUB_OUTPUT: '/dev/null' }),
      cwd: ROOT,
      encoding: 'utf8',
    }).stdout;
  assert.equal(said('HEAD'), 'changed=false\n', 'a base without a difference');
  assert.equal(said(''), 'changed=true\n', 'no base');
});

test('workflows.table: the real workflows pass', () => {
  assert.deepEqual(checkAll(ROOT), []);
});

const VALUE = 'c0ffee'.repeat(11).slice(0, 64);

test('workflows.guard_scripts: the sentinel job needs a well formed value and never prints it', () => {
  const sentinel = (value?: string) =>
    runTool('src/guard.ts', ['sentinel'], cleanEnv(value === undefined ? {} : { XINU_SENTINEL: value }));
  const present = sentinel(VALUE);
  assert.equal(present.status, 0);
  for (const wrong of [undefined, '', VALUE.slice(1), `${VALUE}0`, 'x'.repeat(64)]) {
    const r = sentinel(wrong);
    assert.equal(r.status, 1);
    assert.ok(wrong === undefined || wrong === '' || !r.output.includes(wrong));
  }
  assert.ok(!present.output.includes(VALUE) && !present.output.includes('64'));
});

test('workflows.guard_scripts: the guard job wants no value and a token that is refused with 403', async (t: TestContext) => {
  let answer = 403;
  let headers: Record<string, string> = {};
  const asked: { method: string | undefined; url: string | undefined; body: string }[] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (d: Buffer) => (body += d.toString()));
    request.on('end', () => {
      asked.push({ method: request.method, url: request.url, body });
      response.writeHead(answer, headers).end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const guard = (extra: Record<string, string> = {}) =>
    runAsync(process.execPath, [join(ROOT, 'tools/src/guard.ts'), 'guard'], ROOT, {
      ...cleanEnv({ GITHUB_API_URL: api, GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 'token-canary', ...extra }),
    });

  const fine = await guard();
  assert.equal(fine.status, 0, fine.output);
  assert.equal(asked[0]?.method, 'POST');
  assert.equal(asked[0]?.url, '/repos/o/r/git/refs');
  assert.equal((JSON.parse(asked[0]?.body ?? '{}') as { sha: string }).sha, '0'.repeat(40));
  for (answer of [200, 201, 401, 404, 422, 500]) assert.equal((await guard()).status, 1, String(answer));
  answer = 403;
  for (headers of [{ 'x-ratelimit-remaining': '0' }, { 'retry-after': '60' }])
    assert.equal((await guard()).status, 1);
  headers = { 'x-ratelimit-remaining': '9' };
  assert.equal((await guard()).status, 0);
  const leaked = await guard({ XINU_SENTINEL: VALUE });
  assert.equal(leaked.status, 1);
  assert.ok(!leaked.output.includes(VALUE) && !fine.output.includes('token-canary'));
  assert.equal((await guard({ GITHUB_TOKEN: '' })).status, 1);
  assert.equal((await guard({ GITHUB_API_URL: 'http://127.0.0.1:1' })).status, 1);
});
