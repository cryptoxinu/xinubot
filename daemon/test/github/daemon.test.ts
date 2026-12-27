import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, Labels, SignInAnswer } from '@xinu/proto';
import { GITHUB } from '../../src/connectors/github/open.ts';
import { RESET_HIDDEN } from '../../src/connectors/shared/mask.ts';
import { automationApp } from '../support/automation-app.ts';
import { automation } from '../support/automations.ts';
import { app as accountsApp } from '../support/connections-journey.ts';
import { type Answer, type FixtureWeb, startFixtureWeb } from '../support/fixture-web.ts';
import { says, textOf } from '../support/loop-lab.ts';
import { mayConnect } from '../support/mail-daemon.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const MINUTE = 60_000;
const SERVICE = 'github_notices';
const REPO = 'sample/project';
const API = `api.github.com/repos/${REPO}`;
const LOGS = 'sample.blob.core.windows.net';
const TOKEN = ['github', 'pat', 'made_up'].join('_');
/** What a careless script has printed. */
const LEAKED = ['ghp', 'a1'.repeat(18)].join('_');
/** Only the reader hides such a link. The key is hidden once more by whatever writes. */
const RESET = 'https://example.com/reset-password/sample';
const LOG = `${'one more line of the log\n'.repeat(8000)}one is not two\nkey ${LEAKED}\nreset your password: ${RESET}\n##[error]Process completed with exit code 1.\n`;
const json = (body: unknown): Answer => ({ type: 'application/json', body: JSON.stringify(body) });
const RUN = {
  ...{ id: 50, run_attempt: 2, run_number: 15, workflow_id: 8, name: 'Checks', display_title: 'Add a page' },
  ...{ head_repository: { id: 11 }, actor: { id: 7 }, head_branch: 'topic', pull_requests: [{ number: 4 }] },
  ...{ created_at: '2026-12-24T09:00:00Z', status: 'completed', conclusion: 'failure' },
};

/** GitHub with one repository in it, whose newest check has failed or not. */
function gitHub(web: FixtureWeb): { fails: boolean } {
  const now = { fails: false };
  web.set('api.github.com/user', json({ id: 7, login: 'sample' }));
  web.set(API, json({ id: 11, full_name: REPO, default_branch: 'main' }));
  web.set(`${API}/actions/runs`, (_, { path }) =>
    json({ workflow_runs: now.fails && path.includes('status=failure') ? [RUN] : [] }),
  );
  web.set(`${API}/actions/runs/50`, json(RUN));
  web.set(`${API}/actions/workflows/8/runs`, json({ workflow_runs: [], total_count: 0 }));
  web.set(
    `${API}/actions/runs/50/attempts/2/jobs`,
    json({
      jobs: [
        {
          id: 1,
          name: 'tests',
          conclusion: 'failure',
          steps: [{ name: 'pnpm test', conclusion: 'failure' }],
        },
      ],
    }),
  );
  web.set(`${API}/actions/jobs/1/logs`, {
    ...{ status: 302, headers: { location: `https://${LOGS}/1.txt?sig=made-up` } },
  });
  web.set(`${LOGS}/1.txt`, (_, { headers }) => {
    const [, from = '0', to = ''] = /^bytes=(\d+)-(\d*)$/.exec(headers.range ?? '') ?? [];
    const part = LOG.slice(Number(from), to === '' ? undefined : Number(to) + 1);
    const range = `bytes ${from}-${Number(from) + part.length - 1}/${LOG.length}`;
    return { status: 206, type: 'text/plain', headers: { 'content-range': range }, body: part };
  });
  web.set(`${API}/pulls`, json([]));
  web.set(`${API}/pulls/4`, json({ title: 'Add a page', body: 'It was missing.', changed_files: 1 }));
  web.set(
    `${API}/pulls/4/files`,
    json([{ filename: 'page.ts', status: 'modified', patch: '-const n = 1;\n+const n = 2;' }]),
  );
  return now;
}

const notices = (account: string, more: JsonObject = {}) =>
  automation({
    ...{ slug: 'checks', name: 'Failed checks', prompt: 'Say why it failed.' },
    trigger: {
      kind: 'event_source',
      source: {
        ...{ type: 'registered', name: 'github' },
        params: { account, repos: [REPO], what: 'check_failed', ...more },
      },
      ...{ state: 'new_items', extract: { type: 'text' }, cooldown: 0 },
    },
  });

async function start(t: TestContext, turns: Turn[], isOn: boolean) {
  const web = await startFixtureWeb(t);
  const github = gitHub(web);
  const d: WholeDaemon = await wholeDaemon(t, turns, {
    ...{ web, rules: mayConnect },
    ...(isOn ? { github: true } : {}),
  });
  for (const part of ['connections', 'scheduler', 'triggers'])
    assert.equal(await d.host.need(part), 'ready', d.lines.slice(-8).join(''));
  const toGitHub = () => web.asked.filter(({ host }) => host === 'api.github.com' || host === LOGS);
  return { d, github, toGitHub, accounts: accountsApp(d.phone), app: automationApp(d.phone) };
}

test('daemon.github: a failed check is found, read with its log and its change, and told by a run that has no tools', async (t) => {
  const x = await start(t, [says('One is not two: the page counts wrong.')], true);
  const { d, github, toGitHub, accounts, app } = x;
  const { id } = await accounts.add(SERVICE, 'personal');
  await accounts.enter(id, 'token', TOKEN);
  const connected = (await accounts.check(id)) as unknown as SignInAnswer;
  assert.equal(connected.status, 'connected', JSON.stringify(connected));

  // The owner reads the repositories by name, and signs what GitHub said that they are.
  const { ref, free } = await app.put(notices(id, { maxRunsPerDay: 3 }));
  assert.equal(free, false);
  await app.enable(ref);
  const { when } = await app.one('checks');
  for (const part of ['a check of yours fails', REPO, 'every 5 minutes', 'at most 3 times a day'])
    assert.ok(when.includes(part), when);
  const state = (): unknown =>
    d.rows("SELECT state FROM watches WHERE source = 'registered:github'")[0]?.['state'];
  await until('it knows where it stands', () => typeof state() === 'string');
  assert.deepEqual(d.rows('SELECT id FROM occurrences'), []);

  github.fails = true;
  await d.waited(5 * MINUTE + 1000);
  const firings = () => d.rows('SELECT state, trigger_key, labels FROM occurrences');
  await until('it has fired', () => firings().length > 0);
  await until('the work is over', () => !['due', 'running'].includes(String(firings()[0]?.['state'])));
  const [firing] = firings();
  assert.equal(firing?.['state'], 'nothing_to_do', d.lines.slice(-8).join(''));
  assert.equal(firing['trigger_key'], `github:${id}:7:11:run:50:2`);
  const labels = JSON.parse(String(firing['labels'])) as Labels;
  assert.deepEqual([labels.untrusted, labels.private, labels.privateSources], [true, true, [id]]);

  assert.equal(d.script.seen.length, 1);
  assert.deepEqual(d.script.seen[0]?.tools, []);
  const given = textOf(d.script.seen[0]);
  for (const part of ['pnpm test', 'one is not two', '##[error]', 'Add a page', '+const n = 2;'])
    assert.ok(given.includes(part), `${part} / ${given}`);
  const run = d.rows("SELECT id FROM runs WHERE automation = 'checks'");
  assert.equal(run.length, 1);

  // It only read, the token stayed at GitHub, and no secret came further than the reader.
  const asked = toGitHub();
  assert.ok(asked.every(({ method, body }) => method === 'GET' && body === ''));
  const forLogs = asked.filter(({ host }) => host === LOGS);
  assert.equal(forLogs.length, 2);
  assert.ok(forLogs.every(({ headers }) => headers.authorization === undefined));
  const kept = [
    d.lines.join(''),
    JSON.stringify(d.script.seen),
    JSON.stringify(d.rows('SELECT * FROM events')),
  ];
  assert.ok(given.includes(RESET_HIDDEN), given);
  for (const secret of [TOKEN, LEAKED, RESET]) assert.ok(kept.every((text) => !text.includes(secret)));

  // The same failure comes no second time.
  const looks = () => toGitHub().filter(({ path }) => path.startsWith(`/repos/${REPO}/actions/runs?`)).length;
  const before = looks();
  await d.waited(5 * MINUTE + 1000);
  await until('it has looked again', () => looks() >= before + 2);
  assert.equal(firings().length, 1);
  d.script.check();
});

test('daemon.github_off: as it ships nobody is offered the connection, no automation can name it, and nothing is asked', async (t) => {
  assert.equal(GITHUB.open, false);
  const { d, toGitHub, accounts, app } = await start(t, [], false);
  const { services } = await accounts.list();
  assert.ok(services.length > 0);
  assert.ok(!services.some((s) => s.id === SERVICE));
  await assert.rejects(accounts.add(SERVICE, 'personal'));
  // An account that is there, so that only the source is missing.
  const id = 'acc_01JZZZZZZZZZZZZZZZZZZZZZZ4';
  d.store.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
         VALUES (?, 'personal', 'mail', 'Another', 'ok', 0, 1, 1, 1, '{}', 0)`,
      )
      .run([id]),
  );
  await assert.rejects(app.put(notices(id)), { code: 'unsupported' });
  assert.deepEqual(d.rows("SELECT slug FROM automations WHERE slug = 'checks'"), []);
  await d.waited(6 * MINUTE);
  assert.deepEqual(toGitHub(), []);
});
