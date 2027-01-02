import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import type { Credentials } from '../../src/connections/types.ts';
import type {
  GitHubChange,
  GitHubJob,
  GitHubLimit,
  GitHubRunAbout,
} from '../../src/connectors/github/client.ts';
import { type GitHubReadClient, githubRead } from '../../src/connectors/github/reader.ts';
import type { GitHubWatch } from '../../src/connectors/github/watcher.ts';
import { XinuError } from '../../src/errors.ts';

const repo = 'sample/project';
const watch: GitHubWatch = {
  ...{ account: 'connection', space: 'work', owner: { id: 7 } },
  repos: { [repo]: { id: 11, defaultBranch: 'main' } },
  what: ['check_failed', 'review_asked'],
};
const c: Credentials = {
  entry: () => undefined,
  token: () => assert.fail('no OAuth credential'),
  claims: () => null,
};
const check = (id = 8) => `github:connection:7:11:run:${id}:2`;
const review = 'github:connection:7:11:review:31:4:2:1800000000000';
const silent = () => Promise.reject(new XinuError('timeout', 'GitHub did not answer in time'));
const change: GitHubChange = {
  ...{ title: 'Add a page', description: 'It was missing.', more: false },
  files: [{ name: 'a.ts', status: 'modified', patch: '-one\n+two' }],
};
const SHA = 'a'.repeat(40);
const about: GitHubRunAbout = {
  ...{ workflow: 'Checks', title: 'Add a page', sha: SHA, branch: 'topic' },
  pull: { number: 4, base: 'b'.repeat(40) },
};
const LOG = [
  '\uFEFF2026-12-27T09:00:00.1234567Z \u001b[36;1mpnpm test\u001b[0m',
  '2026-12-27T09:00:01.1234567Z one is not two',
  '2026-12-27T09:00:02.1234567Z ##[error]Process completed with exit code 1.',
  ...Array.from({ length: 40 }, (_, i) => `2026-12-27T09:00:03.1234567Z cleaning up ${i}`),
].join('\r\n');

const nameOf = (x: unknown): unknown => (x === about ? SHA : x);
function setup(more: Partial<GitHubReadClient> = {}, of = watch) {
  const calls: string[] = [];
  const over = new AbortController();
  const limit: GitHubLimit = { signal: over.signal, left: () => (over.signal.aborted ? 0 : 1000) };
  const jobs: GitHubJob[] = [{ id: 1, name: 'tests', steps: ['pnpm test'] }];
  const client: GitHubReadClient = {
    within: (_, use) => use(limit),
    failedJobs: () => Promise.resolve(jobs),
    runAbout: () => Promise.resolve(about),
    checked: () => Promise.resolve({ change, isOld: false }),
    change: () => Promise.resolve(change),
    logEnd: () => Promise.resolve(LOG),
    ...more,
  };
  for (const name of ['failedJobs', 'runAbout', 'change', 'checked', 'logEnd'] as const) {
    const real = client[name] as (...args: unknown[]) => Promise<never>;
    Object.assign(client, {
      [name]: (...args: unknown[]) => {
        calls.push([name, ...args.slice(1).map(nameOf)].join(' '));
        return real(...args);
      },
    });
  }
  const readAs = (lent: Credentials, ...keys: string[]) =>
    githubRead(client, lent, of, keys, 1000, (text) => text.replaceAll('hunter2', '[a password]'));
  return { calls, over, readAs, read: (...keys: string[]) => readAs(c, ...keys) };
}

test('github.reader: a failed check comes with the end of its log up to the error, and with its change', async () => {
  const { read, calls } = setup();
  assert.deepEqual(await read(check()), {
    [check()]: {
      ...{ what: 'check_failed', repo, id: 8, attempt: 2, workflow: 'Checks', title: 'Add a page' },
      failed: [
        {
          ...{ job: 'tests', steps: 'pnpm test' },
          log: [
            ...['pnpm test', 'one is not two', '##[error]Process completed with exit code 1.'],
            ...[0, 1, 2, 3, 4].map((i) => `cleaning up ${i}`),
          ].join('\n'),
        },
      ],
      ...{ commit: SHA.slice(0, 12), pullRequest: 4 },
      change: {
        ...{ title: 'Add a page', description: 'It was missing.' },
        files: 'modified a.ts\n\n--- a.ts\n-one\n+two',
      },
    },
  });
  assert.deepEqual(calls, [
    ...[`runAbout ${repo} 8`, `failedJobs ${repo} 8 2`, `logEnd ${repo} 1`],
    `checked ${repo} ${SHA}`,
  ]);
});

test('github.reader: a push without a pull request has its change as well, and one that is old says so', async () => {
  const { read, calls } = setup({
    runAbout: () => Promise.resolve({ ...about, pull: null }),
    checked: () => Promise.resolve({ change, isOld: true }),
  });
  const found = (await read(check()))[check()];
  assert.equal(found?.['commit'], SHA.slice(0, 12));
  assert.ok(!('pullRequest' in found));
  assert.deepEqual(found['change'], {
    note: 'The branch has moved on since. This is what was checked.',
    ...{ title: 'Add a page', description: 'It was missing.' },
    files: 'modified a.ts\n\n--- a.ts\n-one\n+two',
  });
  assert.equal(calls.length, 4);
});

test('github.reader: each repository has its turn before one has a second', async () => {
  const other = { 'sample/other': { id: 12, defaultBranch: 'main' } };
  const { read } = setup({}, { ...watch, repos: { ...watch.repos, ...other } });
  const quiet = check(9).replace(':11:', ':12:');
  const found = await read(...[1, 2, 3, 4, 5].map(check), quiet);
  assert.deepEqual(Object.keys(found), [check(1), quiet, check(2), check(3)]);
});

test('github.reader: a request for a review comes with the change alone', async () => {
  const { read, calls } = setup();
  const found = (await read(review))[review];
  assert.deepEqual([found?.['what'], found?.['number'], found?.['request']], ['review_asked', 4, 2]);
  assert.match(JSON.stringify(found?.['change']), /Add a page.*\+two/);
  assert.deepEqual(calls, [`change ${repo} 4`]);
});

test('github.reader: a secret in a log, a title or a change is masked before anybody gets it', async () => {
  const secret: GitHubChange = {
    ...{ title: 'hunter2', description: 'hunter2', more: false },
    files: [{ name: 'hunter2', status: 'added', patch: '+hunter2' }],
  };
  const { read } = setup({
    logEnd: () => Promise.resolve('password hunter2'),
    runAbout: () => Promise.resolve({ ...about, workflow: 'hunter2', title: 'hunter2' }),
    failedJobs: () => Promise.resolve([{ id: 1, name: 'hunter2', steps: ['hunter2'] }]),
    change: () => Promise.resolve(secret),
    checked: () => Promise.resolve({ change: secret, isOld: false }),
  });
  const text = JSON.stringify(await read(check(), review));
  assert.ok(!text.includes('hunter2'));
  assert.equal(text.split('[a password]').length - 1, 15);
});

test('github.reader: what cannot be read is said in the event, and the rest goes on', async () => {
  const none = setup({
    failedJobs: silent,
    runAbout: silent,
    change: silent,
    checked: silent,
    logEnd: silent,
  });
  assert.deepEqual(await none.read(check(), review), {
    [check()]: { what: 'check_failed', repo, id: 8, attempt: 2, failed: 'could not be read' },
    [review]: {
      ...{ what: 'review_asked', repo, id: 31, number: 4, request: 2 },
      change: 'could not be read',
    },
  });
  const noLog = await setup({ logEnd: silent }).read(check());
  assert.deepEqual(noLog[check()]?.['failed'], [
    { job: 'tests', steps: 'pnpm test', log: 'could not be read' },
  ]);
  assert.notEqual(noLog[check()]?.['change'], 'could not be read');
  const broken = setup({ change: () => Promise.reject(new TypeError('a mistake of ours')) });
  await assert.rejects(broken.read(review), TypeError);
});

test('github.reader: when the time is over nothing more is asked, and a loan that ends stops all of it', async () => {
  const x = setup({
    logEnd: () => {
      x.over.abort();
      return silent();
    },
  });
  const found = await x.read(check(), review);
  assert.deepEqual(x.calls.length, 3);
  assert.deepEqual(found[check()]?.['change'], 'could not be read');
  assert.deepEqual(found[review]?.['change'], 'could not be read');

  const loan = new AbortController();
  const ended = setup({
    change: () => {
      loan.abort();
      return silent();
    },
  });
  await assert.rejects(ended.readAs({ ...c, signal: loan.signal }, review), { name: 'AbortError' });
});

test('github.reader: twenty long firings stay within the room of a run, and the newest error is not cut', async () => {
  const long = (what: string): string => `${what} "\\\n`.repeat(20_000);
  const x = setup({
    logEnd: () => Promise.resolve(`${long('before')}##[error]the reason`),
    failedJobs: () =>
      Promise.resolve([1, 2, 3].map((id) => ({ id, name: long('job'), steps: [long('step')] }))),
    runAbout: () => Promise.resolve({ ...about, workflow: long('flow'), title: long('title') }),
    checked: () =>
      Promise.resolve({
        change: {
          ...{ title: long('title'), description: long('words'), more: true },
          files: Array.from({ length: 100 }, (_, i) => ({
            name: `f${i}`,
            status: 'added',
            patch: long('+'),
          })),
        },
        isOld: true,
      }),
  });
  const keys = Array.from({ length: 20 }, (_, i) => check(i + 1));
  const found = await x.read(...keys);
  assert.deepEqual(Object.keys(found), keys.slice(0, 4));
  const named = keys.slice(4).map((_, i): Json => ({
    ...{ what: 'check_failed', repo, id: i + 5, attempt: 2, status: 'failure' },
  }));
  const all = [...Object.values(found), ...named].map((e) => JSON.stringify(e)).join('\n');
  assert.ok(all.length <= 8000, String(all.length));
  for (const event of Object.values(found)) {
    assert.equal(event['moreJobs'], 2);
    const logs = event['failed'] as { log: string }[];
    assert.ok(logs.length === 1 && logs.every(({ log }) => log.endsWith('##[error]the reason')));
    assert.match(JSON.stringify(event['change']), /added f0/);
  }

  // One alone has all of the room, and two of its jobs.
  const [one] = Object.values(await x.read(check()));
  assert.ok(one && JSON.stringify(one).length <= 7600);
  assert.equal(one['moreJobs'], 1);
  const logs = one['failed'] as { log: string }[];
  assert.ok(logs.length === 2 && logs.every(({ log }) => log.length > 500));
});
