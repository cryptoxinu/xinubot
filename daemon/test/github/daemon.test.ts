import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject, Labels, SignInAnswer } from '@xinu/proto';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { GITHUB } from '../../src/connectors/github/open.ts';
import { RESET_HIDDEN } from '../../src/connectors/shared/mask.ts';
import { openExport } from '../../src/export/open.ts';
import { automationApp } from '../support/automation-app.ts';
import { automation } from '../support/automations.ts';
import { openSet, setsIn } from '../support/backup-lab.ts';
import { app as accountsApp } from '../support/connections-journey.ts';
import { everythingIn, filesIn, newExportKey } from '../support/export-lab.ts';
import { type Answer, type FixtureWeb, startFixtureWeb } from '../support/fixture-web.ts';
import { says, textOf } from '../support/loop-lab.ts';
import { mayConnect } from '../support/mail-daemon.ts';
import { until } from '../support/model-lab.ts';
import { askExport, fetchExport, madeExport } from '../support/phone-export.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { purges } from '../support/strangers.ts';
import { tempRoot } from '../support/temp-store.ts';
import { rested } from '../support/used-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const MINUTE = 60_000;
const SERVICE = 'github_notices';
const REPO = 'sample/project';
const OTHER = 'sample/other';
const API = `api.github.com/repos/${REPO}`;
const [SHA, BASE] = ['a'.repeat(40), 'b'.repeat(40)];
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
  ...{ repository: { id: 11 }, head_repository: { id: 11 }, actor: { id: 7 } },
  ...{ head_branch: 'topic', head_sha: SHA, event: 'pull_request' },
  pull_requests: [{ number: 4, base: { sha: BASE, repo: { id: 11 } }, head: { sha: SHA, repo: { id: 11 } } }],
  ...{ created_at: '2026-12-24T09:00:00Z', status: 'completed', conclusion: 'failure' },
};

/** Failed checks on the default branch that comments of somebody unknown have caused. */
const STRANGE = [60, 61, 62, 63, 64].map((id) => ({
  ...{ ...RUN, id, actor: { id: 9 }, head_branch: 'main', event: 'issue_comment', pull_requests: [] },
}));

/** As GitHub is by now: whether the newest check of its repository has failed, and which repository has that name. */
interface Now {
  fails: boolean;
  strange: boolean;
  id: number;
}
function gitHub(web: FixtureWeb): Now {
  const now: Now = { fails: false, strange: false, id: 11 };
  const run = () => ({ ...RUN, repository: { id: now.id }, head_repository: { id: now.id } });
  web.set('api.github.com/user', json({ id: 7, login: 'sample' }));
  web.set(API, json({ id: 11, full_name: REPO, default_branch: 'main' }));
  web.set(`${API}/actions/runs`, (_, { path }) =>
    json({
      workflow_runs: path.includes('status=failure')
        ? [...(now.fails ? [run()] : []), ...(now.strange ? STRANGE : [])]
        : [],
    }),
  );
  web.set('api.github.com/user/repos', json([{ full_name: REPO, private: true }]));
  web.set(`${API}/commits`, json([]));
  web.set(`${API}/actions/runs/50`, () => json(run()));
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
  const side = (sha: string) => ({ sha, repo: { id: 11 } });
  web.set(
    `${API}/pulls/4`,
    json({ title: 'Add a page', body: 'It was missing.', base: side(BASE), head: side('c'.repeat(40)) }),
  );
  web.set(
    `${API}/compare/${BASE}...${SHA}`,
    json({ files: [{ filename: 'page.ts', status: 'modified', patch: '-const n = 1;\n+const n = 2;' }] }),
  );
  return now;
}

const notices = (account: string, more: JsonObject = {}) =>
  automation({
    ...{ slug: 'checks', name: 'Failed checks', prompt: 'Say why it failed.' },
    budget: { perRunMicro: 100_000, perDayMicro: 5_000_000 },
    trigger: {
      kind: 'event_source',
      source: {
        ...{ type: 'registered', name: 'github' },
        params: { account, repos: [REPO], what: 'check_failed', ...more },
      },
      ...{ state: 'new_items', extract: { type: 'text' }, cooldown: 0 },
    },
  });

type Options = NonNullable<Parameters<typeof wholeDaemon>[2]>;
async function start(t: TestContext, turns: Turn[], isOn: boolean, more: Options = {}) {
  const web = await startFixtureWeb(t);
  const github = gitHub(web);
  /** Once more on the same data, when the one before it has stopped. */
  const from = async (turns: Turn[], isOn: boolean, o: Options) => {
    const d: WholeDaemon = await wholeDaemon(t, turns, {
      ...{ web, rules: mayConnect },
      ...(isOn ? { github: true } : {}),
      ...o,
    });
    for (const part of ['connections', 'scheduler', 'triggers'])
      assert.equal(await d.host.need(part), 'ready', d.lines.slice(-8).join(''));
    return { d, accounts: accountsApp(d.phone), app: automationApp(d.phone) };
  };
  const toGitHub = () => web.asked.filter(({ host }) => host === 'api.github.com' || host === LOGS);
  return { ...(await from(turns, isOn, more)), web, github, toGitHub, from };
}
type Started = Awaited<ReturnType<typeof start>>;

/** The owner connects GitHub and signs an automation that begins with a failed check. Gives the account. */
async function follow({ d, accounts, app }: Started, more: JsonObject = {}): Promise<string> {
  const { id } = await accounts.add(SERVICE, 'personal');
  await accounts.enter(id, 'token', TOKEN);
  const connected = (await accounts.check(id)) as unknown as SignInAnswer;
  assert.ok(connected.status === 'connected', JSON.stringify(connected));
  assert.equal(connected.proof?.item, 'GitHub lets it read checks, pull requests and commits.');
  // The owner reads the repositories by name, and signs what GitHub said that they are.
  const { ref, free } = await app.put(notices(id, { maxRunsPerDay: 3, ...more }));
  assert.equal(free, false);
  await app.enable(ref);
  const state = (): unknown =>
    d.rows("SELECT state FROM watches WHERE source = 'registered:github'")[0]?.['state'];
  await until('it knows where it stands', () => typeof state() === 'string');
  assert.deepEqual(d.rows('SELECT id FROM occurrences'), []);
  return id;
}
const firingsOf = (d: WholeDaemon) =>
  d.rows('SELECT state, reason, trigger_key, labels FROM occurrences ORDER BY rowid');
const cardsOf = (d: WholeDaemon) =>
  d
    .rows("SELECT body, created_by FROM cards WHERE kind = 'text' ORDER BY rowid")
    .map((c) => [(JSON.parse(String(c['body'])) as { markdown?: string }).markdown, c['created_by']]);

test('daemon.github: a failed check is found, read with its log and its change, and told by a run that has no tools', async (t) => {
  const x = await start(t, [says('One is not two: the page counts wrong.')], true);
  const { d, github, toGitHub, app } = x;
  const id = await follow(x);
  const { when } = await app.one('checks');
  for (const part of ['a check of yours fails', REPO, 'every 5 minutes', 'at most 3 times a day'])
    assert.ok(when.includes(part), when);

  github.fails = true;
  await d.waited(5 * MINUTE + 1000);
  const firings = () => firingsOf(d);
  await until('it has fired', () => firings().length > 0);
  await until('the work is over', () => !['due', 'running'].includes(String(firings()[0]?.['state'])));
  const [firing] = firings();
  assert.equal(firing?.['state'], 'done', d.lines.slice(-8).join(''));
  assert.equal(firing['trigger_key'], `github:${id}:7:11:run:50:2`);
  const labels = JSON.parse(String(firing['labels'])) as Labels;
  assert.deepEqual([labels.untrusted, labels.private, labels.privateSources], [true, true, [id]]);

  // Its words are one card in the chat of the bot, made by code.
  assert.deepEqual(cardsOf(d), [['One is not two: the page counts wrong.', 'engine']]);
  assert.equal(d.script.seen.length, 1);
  assert.deepEqual(d.script.seen[0]?.tools, []);
  const given = textOf(d.script.seen[0]);
  for (const part of [
    'pnpm test',
    'one is not two',
    '##[error]',
    'Add a page',
    '+const n = 2;',
    'moved on since',
  ])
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

test('daemon.github_off: switched off again, what was found waits and nothing is asked, spent or told, until it is back', async (t) => {
  const x = await start(t, [], true);
  const { d, github, web, toGitHub, from } = x;
  await follow(x);
  // GitHub names the failure and then cannot say more about it, so it waits.
  github.fails = true;
  web.set(`${API}/actions/runs/50`, { status: 503 });
  await d.waited(5 * MINUTE + 1000);
  const asked = () => toGitHub().filter(({ path }) => path.endsWith('/actions/runs/50')).length;
  await until('it is asked whether it still holds', () => asked() > 0);
  await d.stop();
  assert.deepEqual(
    firingsOf(d).map((f) => f['state']),
    ['due'],
  );
  web.set(`${API}/actions/runs/50`, json(RUN));

  const secrets = Object.fromEntries(d.mac.secrets);
  const told = (of: WholeDaemon) => of.rows('SELECT id FROM cards').length;
  const [before, cards] = [toGitHub().length, told(d)];
  const off = await from([], false, { root: d.root, secrets });
  // Longer than it is asked again whether a firing still holds.
  for (let hour = 0; hour < 26; hour += 2) await off.d.waited(120 * MINUTE);
  assert.equal(toGitHub().length, before);
  assert.deepEqual(off.d.script.seen, []);
  assert.equal(off.d.rows("SELECT id FROM runs WHERE automation = 'checks'").length, 0);
  assert.equal(told(off.d), cards);
  assert.deepEqual(
    firingsOf(off.d).map((f) => f['state']),
    ['due'],
  );
  await off.d.stop();

  const back = await from([says('One is not two.')], true, { root: d.root, secrets });
  await back.d.waited(5 * MINUTE + 1000);
  await until('it goes on', () => firingsOf(back.d)[0]?.['state'] === 'done');
  assert.deepEqual(cardsOf(back.d), [['One is not two.', 'engine']]);
  assert.equal(firingsOf(back.d).length, 1);
  back.d.script.check();
});

test('daemon.github: what strangers cause on the default branch starts nothing and leaves the day to the checks of the owner', async (t) => {
  const x = await start(t, [says('One is not two.')], true);
  const { d, github, toGitHub } = x;
  await follow(x, { maxRunsPerDay: 1 });
  github.strange = true;
  const next = () => d.rows("SELECT next_at FROM watches WHERE source = 'registered:github'")[0]?.['next_at'];
  for (let i = 0; i < 2; i++) {
    const [before, asked] = [next(), toGitHub().length];
    await d.waited(5 * MINUTE + 1000);
    await until('it has looked and written down when it looks again', () => next() !== before);
    assert.ok(toGitHub().length > asked);
  }
  assert.deepEqual(firingsOf(d), []);
  assert.ok(toGitHub().every(({ path }) => !/\/runs\/6\d/.test(path)));

  github.fails = true;
  await d.waited(5 * MINUTE + 1000);
  await until('the one of the owner is told', () => firingsOf(d)[0]?.['state'] === 'done');
  assert.equal(firingsOf(d).length, 1);
  assert.deepEqual(cardsOf(d), [['One is not two.', 'engine']]);
  d.script.check();
});

test('daemon.github: another repository under the signed name starts nothing, and nothing of it is read', async (t) => {
  const x = await start(t, [], true);
  const { d, github, toGitHub } = x;
  await follow(x);
  github.fails = true;
  github.id = 12;
  const before = toGitHub().length;
  await d.waited(5 * MINUTE + 1000);
  await until('it has looked', () => toGitHub().length > before);
  const said = () => d.rows("SELECT body FROM cards WHERE body LIKE '%GitHub does not show sample/project%'");
  await until('the owner is told', () => said().length === 1);
  assert.deepEqual(firingsOf(d), []);
  assert.ok(toGitHub().every(({ path }) => !path.includes('/jobs') && !path.includes('/compare')));
});

test('daemon.github_purge: everything from the account goes, with a run that took no step and the notices, also from an export and a backup', async (t) => {
  const outside = dirname(tempRoot(t));
  const disk = join(outside, 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const x = await start(t, [], true, { backup: { root: disk, key: JSON.stringify(key) } });
  const { d, github, web } = x;
  web.set(`api.github.com/repos/${OTHER}`, json({ id: 12, full_name: OTHER, default_branch: 'main' }));
  web.set(`api.github.com/repos/${OTHER}/actions/runs`, json({ workflow_runs: [] }));
  const id = await follow(x, { repos: [REPO, OTHER] });
  // On a low battery nothing begins that nobody waits for, so the run keeps its place and takes no step.
  const isFed = async (onMains: boolean, percent: number): Promise<void> => {
    Object.assign(d.mac.power, { onMains, hasBattery: true, percent });
    await d.mac.call('daemon.power_changed', { ...d.mac.power });
    await until('it is known', () => d.host.port('hostPower').allowsBackground() === onMains);
  };
  await isFed(false, 15);
  github.fails = true;
  web.set(`api.github.com/repos/${OTHER}/actions/runs`, { status: 404 });
  await d.waited(5 * MINUTE + 1000);
  const FROM_THERE = ['one is not two', 'GitHub does not show'];
  const texts = () =>
    JSON.stringify([d.rows('SELECT blocks FROM messages'), d.rows('SELECT body FROM cards')]);
  await until('both are there', () => FROM_THERE.every((words) => texts().includes(words)));
  const runs = () => d.rows("SELECT id, state FROM runs WHERE automation = 'checks'");
  const steps = () =>
    d.rows("SELECT s.id FROM steps s JOIN runs r ON r.id = s.run_id WHERE r.automation = 'checks'");
  assert.deepEqual(
    runs().map((r) => r['state']),
    ['queued'],
  );
  // The owner stops it there. Only once it is over does the test go on, and by then nothing has asked a model.
  await d.phone.change('POST', `/runs/${String(runs()[0]?.['id'])}/cancel`, {});
  await until('the run is over', () => runs()[0]?.['state'] === 'cancelled');
  await until('its firing is over', () => !['due', 'running'].includes(String(firingsOf(d)[0]?.['state'])));
  assert.deepEqual([steps(), d.script.seen], [[], []]);
  assert.ok(
    FROM_THERE.every((words) => texts().includes(words)),
    'both are still there before the purge',
  );
  await isFed(true, 90);

  await purges(d.phone, `from:${id}`);
  await until('the purge', () => d.rows("SELECT 1 FROM memory_audit WHERE op = 'purge_done'").length > 0);
  assert.deepEqual([runs().length, steps(), d.script.seen], [1, [], []]);
  const none = (where: string, text: string) => {
    for (const words of FROM_THERE) assert.ok(!text.includes(words), `${where}: ${words}`);
  };
  none('what is shown', texts());

  const own = await newExportKey();
  const made = await askExport(d.phone, 'personal', own.recipient);
  assert.equal((await madeExport(d.phone, made)).state, 'ready');
  const [file, folder] = [join(outside, 'saved.tar.age'), join(outside, 'opened')];
  await fetchExport(d.phone, made, file);
  await openExport({ file, key: own.text, folder, mark: () => Promise.resolve() });
  const files = everythingIn(filesIn(folder));
  assert.ok(files.length > 0);
  none('the export', files);

  await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  await rested(d);
  await d.host.port('backupService').idle();
  const set = await openSet(t, disk, key, setsIn(disk).at(-1) ?? '');
  none('the backup', set.bytes);

  await d.stop();
  const tables = d.rows("SELECT name FROM sqlite_schema WHERE type = 'table' AND sql LIKE 'CREATE TABLE%'");
  assert.ok(tables.length > 0);
  for (const { name } of tables)
    none(String(name), JSON.stringify(d.rows(`SELECT * FROM "${String(name)}"`)));
  const stored = readdirSync(d.root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
  for (const f of stored) none(f.name, readFileSync(join(f.parentPath, f.name), 'latin1'));
});
