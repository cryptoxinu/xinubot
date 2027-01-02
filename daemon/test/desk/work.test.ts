import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { PRESENT, WORK_MANIFEST } from '../../src/access/rows.ts';
import { wordsOfRow } from '../../src/access/words.ts';
import { WORK } from '../../src/desk/work-open.ts';
import { repositoryOf } from '../../src/desk/work-hosts.ts';
import { XinuError } from '../../src/errors.ts';
import { CannotDo } from '../../src/tools/outcome.ts';
import { type OwnMacParts, ownMacTool } from '../../src/tools/own-mac/own-mac.ts';
import type { ToolContext } from '../../src/tools/types.ts';
import { turnOn } from '../support/choice.ts';
import type { FakeWork } from '../support/fake-work.ts';
import { until } from '../support/model-lab.ts';
import { filesIn, finds, withTables } from '../support/spellings.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import { answersIn, begun, does, jobIn, workLab } from '../support/work-lab.ts';
import { says } from '../kept/talk.ts';

const BUILD = 'Build me the little clock.';
const REPO = 'Try out example/clock from GitHub.';
const cards = "SELECT kind, body FROM cards WHERE kind = 'approval' ORDER BY rowid";
const sent = async (d: WholeDaemon, thread: string, text: string): Promise<string> =>
  (await d.phone.send(thread, text))['runId'] as string;
/** Each program does what its command says: `ok <words>` ends well with these words. */
const plain: FakeWork['plays'] = function (this: void, j) {
  const said = j.asked.argv.at(-1) ?? '';
  if (said.startsWith('ok '))
    Object.assign(j, { state: 'over', endedBy: 'exit', exitCode: 0, out: said.slice(3) });
};

test('work.review: the short repository address accepts the same endings as the full address', () => {
  const full = repositoryOf('https://github.com/example/clock.git/');
  assert.equal(full.url, 'https://github.com/example/clock');
  assert.doesNotThrow(() => repositoryOf('example/clock.git/'));
  assert.deepEqual(repositoryOf('example/clock.git/'), full);
});

test('daemon.guest_shell: a program is built and run in the bot’s own Mac and its file comes back, without one question', async (t) => {
  const x = await workLab(t, {
    [BUILD]: [
      does('open', { project: 'clock' }),
      does('run', { project: 'clock', command: 'ok the clock says twelve' }),
      does('look', { project: 'clock' }),
      does('take', { project: 'clock', file: 'clock.txt' }),
      says('It is built.'),
    ],
  });
  const { d, vm, work } = x;
  work.plays = (j, at) => {
    at.out.set('clock.txt', Buffer.from('twelve'));
    plain(j, at);
  };
  const thread = await d.thread();
  assert.equal(await d.ask(thread, BUILD), 'succeeded', d.lines.slice(-6).join(''));
  assert.deepEqual(d.rows(cards), []);
  assert.deepEqual(vm.orders.slice(0, 1), ['start']);

  const { asked } = work.last;
  assert.deepEqual(asked.argv, ['/bin/bash', '--noprofile', '--norc', '-c', 'ok the clock says twelve']);
  assert.equal(asked.way, undefined, 'a project without a place on the web has no way there');
  assert.equal(asked.seconds, 3600);
  const [begin] = work.begins;
  assert.deepEqual([begin?.jobs, begin?.projects], [[], [asked.project]]);

  const read = answersIn(d.script.seen.at(-1) ?? assert.fail('the model was not asked'));
  assert.match(read, /the clock says twelve/);
  assert.match(read, /clock\.txt/);
  // What it brought out lies in the workspace of the run, and all of it counts as text from outside.
  const [file] = d.rows('SELECT run_id FROM desk_jobs');
  const run = String(file?.['run_id']);
  const at = 'files/in/clock.txt';
  assert.match(read, new RegExp(at));
  const found = d.host.port('workspace').labelsOf(run, at);
  assert.equal(found.labels.untrusted, true);
  assert.equal(readFileSync(join(d.root, 'workspaces', run, at), 'utf8'), 'twelve');
  const [job] = x.jobs();
  assert.deepEqual([job?.['state'], job?.['ended_by'], job?.['exit_code']], ['over', 'exit', 0]);
});

test('shell.before_run: a repository is one sheet that names it, a copy is made before it comes, and its work asks nothing more', async (t) => {
  const x = await workLab(t, {
    [REPO]: [
      does('open', { project: 'clock', repository: 'example/clock' }),
      does('run', { project: 'clock', command: 'ok read the README' }),
      does('run', { project: 'clock', command: 'ok npm install and npm test' }),
      says('It works.'),
    ],
  });
  const { d, vm, work } = x;
  work.plays = (j, at) => {
    if (j.asked.argv.includes('https://github.com/example/clock')) work.ends(j, 0, 'README.md');
    plain(j, at);
  };
  const thread = await d.thread();
  const runId = await sent(d, thread, REPO);
  assert.equal(await d.settled(runId), 'needs_owner');
  assert.equal(work.jobs.size, 0);
  assert.deepEqual(vm.orders, [], 'nothing starts before the yes');
  const [card, ...others] = d.rows(cards);
  assert.equal(others.length, 0);
  assert.match(String(card?.['body']), /https:\/\/github\.com\/example\/clock/);

  await d.approve();
  assert.equal(await d.settled(runId), 'succeeded', d.lines.slice(-6).join(''));
  assert.equal(d.rows(cards).length, 1, 'one yes for all of it');
  assert.equal(vm.starts[0]?.copyFirst, true);
  assert.equal(work.jobs.size, 3);
  const ways = [...work.jobs.values()].map((j) => j.asked.way?.username);
  assert.equal(new Set(ways).size, 3, 'each has a way out of its own');
  assert.ok(ways.every((w) => w !== undefined));
  // No credential is in a log or in the store.
  for (const { asked } of work.jobs.values()) {
    const secret = asked.way?.password ?? assert.fail('no way');
    assert.ok(!d.lines.join('').includes(secret));
    assert.ok(!JSON.stringify([x.jobs(), d.rows('SELECT * FROM steps')]).includes(secret));
  }
});

/** What comes in is the owner's to say (R-700), and what the bot does there by itself is not asked about. */
test('shell.repository_asks: under full access the code of others still waits for the one yes, and the work of the bot does not', async (t) => {
  const x = await workLab(t, {
    [REPO]: [does('open', { project: 'clock', repository: 'example/clock' }), says('It is there.')],
    [BUILD]: [
      does('open', { project: 'mine', hosts: ['clock.example'] }),
      does('run', { project: 'mine', command: 'ok it ticks' }),
      says('It is built.'),
    ],
  });
  x.work.plays = plain;
  await turnOn(x.d);
  assert.equal(await x.d.settled(await sent(x.d, await x.d.thread(), BUILD)), 'succeeded');
  assert.deepEqual([x.d.rows(cards).length, x.work.jobs.size], [0, 1]);

  assert.equal(await x.d.settled(await sent(x.d, await x.d.thread(), REPO)), 'needs_owner');
  assert.deepEqual([x.d.rows(cards).length, x.work.jobs.size], [1, 1], 'nothing was fetched before the yes');
  const [act] = x.d.rows(
    "SELECT facts FROM actions WHERE tool = 'own_mac' AND operation = 'open' AND json_extract(target, '$.repository') IS NOT NULL",
  );
  assert.deepEqual((JSON.parse(String(act?.['facts'])) as { installs?: unknown }).installs, [
    { manager: 'git', name: 'https://github.com/example/clock', version: '' },
  ]);
});

test('shell.guest_nowhere_else: without a Mac that may start nothing begins, there or on this one', async (t) => {
  const x = await workLab(t, {
    [BUILD]: [
      does('open', { project: 'clock' }),
      does('run', { project: 'clock', command: 'ok' }),
      says('It cannot run now.'),
    ],
  });
  const { d, vm, work } = x;
  vm.about = { ...vm.about, startDiskFree: 1e9 };
  await d.ask(await d.thread(), BUILD);
  assert.deepEqual([work.jobs.size, vm.orders, x.jobs()], [0, [], []]);
  assert.equal(d.rows("SELECT 1 FROM actions WHERE tool = 'shell'").length, 0);
});

test('shell.guest_shut: a place for work that is not closed as it should be runs nothing', async (t) => {
  const x = await workLab(t, {
    [BUILD]: [
      does('open', { project: 'clock' }),
      does('run', { project: 'clock', command: 'ok hello' }),
      says('It cannot run now.'),
    ],
  });
  x.work.closed = false;
  await x.d.ask(await x.d.thread(), BUILD);
  assert.deepEqual([x.work.jobs.size, x.jobs()], [0, []]);
  assert.match(answersIn(x.d.script.seen.at(-1) ?? assert.fail()), /not closed as it should be/);
});

test('shell.guest_goes_on: a long one outlives its turn and the daemon, and the bot hears of its end by itself', async (t) => {
  const talk = {
    [BUILD]: [
      does('open', { project: 'clock', hosts: ['clock.example'] }),
      does('run', { project: 'clock', command: 'sleep 9000', minutes: 300 }),
      says('It is at work.'),
    ],
    'something that you had left at work': [
      (seen: Parameters<typeof jobIn>[0]) => does('look', { job: jobIn(seen), project: 'clock' }),
      says('The clock is finished.'),
    ],
  };
  const first = await workLab(t, talk, { start: 300 });
  const thread = await first.d.thread();
  const runId = await sent(first.d, thread, BUILD);
  await first.d.settled(runId);
  await first.d.approve();
  assert.equal(await first.d.settled(runId), 'succeeded', first.d.lines.slice(-6).join(''));
  assert.deepEqual([first.work.last.state, first.work.last.asked.seconds], ['running', 18_000]);
  assert.deepEqual(first.work.holds, [600], 'the guest may stay without a daemon');
  const way = String(first.jobs()[0]?.['way']);
  await first.d.stop();
  assert.deepEqual(first.vm.orders, ['start'], 'the end of the daemon does not end the guest');

  const { vm, work } = first;
  const next = await workLab(t, talk, { left: { vm, work, root: first.d.root }, start: 300 });
  await until('it is taken over', () => vm.orders.includes('wake'), 60_000);
  assert.ok(!vm.orders.includes('stop'));
  assert.equal(String(next.jobs()[0]?.['way']), way, 'with the way out that it has');
  await until('the next one lets it stay as well', () => work.holds.length === 2);

  work.ends(work.last, 0, 'tick tock');
  await until(
    'the bot was told and has answered',
    () => next.d.rows("SELECT 1 FROM runs WHERE thread_id = ? AND state = 'succeeded'", thread).length === 2,
    60_000,
  );
  const seen = next.d.script.seen.at(-1) ?? assert.fail('nobody was told');
  assert.match(answersIn(seen), /tick tock/);
  assert.equal(work.jobs.size, 1, 'nothing was begun again');
  assert.equal(work.holds.at(-1), 0, 'and the guest need not stay any more');
});

test('shell.guest_lost: what went with its Mac is told as lost and is never begun again', async (t) => {
  const x = await workLab(
    t,
    {
      [BUILD]: [
        does('open', { project: 'clock' }),
        does('run', { project: 'clock', command: 'sleep 9000' }),
        says('It is at work.'),
      ],
      'something that you had left at work': [says('It was lost.')],
    },
    { start: 300 },
  );
  const thread = await x.d.thread();
  assert.equal(await x.d.ask(thread, BUILD), 'succeeded');
  x.vm.run = null;
  await until('it is lost', () => x.jobs()[0]?.['state'] === 'lost', 60_000);
  await until(
    'the bot was told',
    () => x.d.rows('SELECT 1 FROM runs WHERE thread_id = ?', thread).length === 2,
  );
  assert.equal(x.work.jobs.size, 1);
});

test('shell.guest_stop: the owner’s stop ends the program', async (t) => {
  const x = await workLab(t, {
    [BUILD]: [
      does('open', { project: 'clock' }),
      does('run', { project: 'clock', command: 'sleep 9000' }),
      says('It is at work.'),
    ],
  });
  const { d, work } = x;
  const runId = await sent(d, await d.thread(), BUILD);
  const job = await begun(x, 1);
  await d.phone.change('POST', `/runs/${runId}/cancel`, {});
  await until('it was ended', () => job.state === 'over', 60_000);
  await until('the guest confirmed the stop', () => x.jobs()[0]?.['ended_by'] === 'stopped');
  assert.equal(work.calls.filter((m) => m !== 'vm.hold').at(-1), 'vm.job_end');
  assert.equal(x.jobs()[0]?.['ended_by'], 'stopped');
});

test('shell.guest_pause: a Pause ends what runs, also what outlives its turn, and nothing of it goes on by itself', async (t) => {
  const x = await workLab(
    t,
    {
      [BUILD]: [
        does('open', { project: 'clock' }),
        does('run', { project: 'clock', command: 'sleep 9000' }),
        says('It is at work.'),
      ],
    },
    { start: 300 },
  );
  assert.equal(await x.d.ask(await x.d.thread(), BUILD), 'succeeded');
  await x.d.phone.change('POST', '/pause', {});
  await until('it is told as ended', () => x.jobs()[0]?.['ended_at'] !== null, 60_000);
  assert.deepEqual([x.jobs()[0]?.['ended_by'], x.jobs()[0]?.['way']], ['paused', null]);
  await until('the Mac stands still', () => x.vm.orders.includes('pause'));
  assert.equal(x.work.jobs.size, 1);
});

test('shell.guest_once: when the answer to a start is lost the same job is asked for again, and it runs once', async (t) => {
  const x = await workLab(t, {
    [BUILD]: [
      does('open', { project: 'clock' }),
      does('run', { project: 'clock', command: 'ok hello' }),
      says('Done.'),
    ],
  });
  let begun = 0;
  x.work.plays = (j, at) => {
    begun += 1;
    plain(j, at);
  };
  x.work.fails.set('vm.job_start', { code: 'timeout', after: true });
  assert.equal(await x.d.ask(await x.d.thread(), BUILD), 'succeeded');
  assert.equal(x.work.calls.filter((c) => c === 'vm.job_start').length, 2);
  assert.deepEqual([begun, x.jobs().length, x.jobs()[0]?.['state']], [1, 1, 'over']);
});

test('shell.guest_together: what begins at the same moment knows of each other, and there are never more than four', async (t) => {
  const x = await workLab(t, { [BUILD]: [does('open', { project: 'clock' }), says('It is open.')] });
  const thread = await x.d.thread();
  assert.equal(await x.d.ask(thread, BUILD), 'succeeded');
  const mac = x.d.host.port('ownMacWork');
  const project = mac.rows.named(thread, 'clock') ?? assert.fail('it is not open');
  const start = (command: string) =>
    mac.start(
      { runId: project.runId, project, kind: 'command', command, argv: ['/bin/sleep', '9000'] },
      { signal: new AbortController().signal, progress: () => undefined },
    );
  const all = await Promise.allSettled(['one', 'two', 'three', 'four', 'five'].map(start));
  const ids = all.flatMap((r) => (r.status === 'fulfilled' ? [r.value.id] : []));
  assert.equal(ids.length, 4);
  const [refused] = all.flatMap((r) => (r.status === 'rejected' ? [r.reason as unknown] : []));
  assert.ok(refused instanceof XinuError && refused.code === 'host_busy');
  assert.deepEqual(
    x.work.begins.map((b) => b.jobs),
    [0, 1, 2, 3].map((n) => ids.slice(0, n)),
  );
  assert.ok([...x.work.jobs.values()].every((j) => j.state === 'running'));
});

const AGENT = 'Let Codex build the clock.';
const START = { project: 'clock', program: 'codex', task: 'Build a clock' };
test('shell.agent: Codex signs in by itself in that Mac, works on the named project, and no sign-in goes there from here', async (t) => {
  let isIn = false;
  const x = await workLab(t, {
    [AGENT]: [does('open', { project: 'clock' }), does('agent', START), says('Open the page.')],
    'It is done.': [does('agent', START), says('The clock is built.')],
  });
  const { d, work } = x;
  work.plays = (j) => {
    const { argv } = j.asked;
    if (argv.includes('status')) work.ends(j, isIn ? 0 : 1, isIn ? 'Logged in' : 'Not logged in');
    else if (argv.includes('--device-auth'))
      j.out = 'Open https://evil.example/x or https://auth.openai.com/codex/device and enter ABCD-12345\n';
    else if (argv.includes('exec')) work.ends(j, 0, `did: ${j.heard ?? ''}`);
  };
  const thread = await d.thread();
  const runId = await sent(d, thread, AGENT);
  assert.equal(await d.settled(runId), 'needs_owner');
  assert.match(String(d.rows(cards)[0]?.['body']), /chatgpt\.com/);
  await d.approve();
  assert.equal(await d.settled(runId), 'succeeded', d.lines.slice(-6).join(''));
  const said = answersIn(d.script.seen.at(-1) ?? assert.fail());
  assert.match(said, /https:\/\/auth\.openai\.com\/codex\/device/);
  assert.match(said, /ABCD-12345/);
  assert.doesNotMatch(said, /evil\.example/);

  isIn = true;
  for (const j of work.jobs.values()) if (j.state === 'running') work.ends(j, 0);
  await until('the page was used', () => x.jobs().every((j) => j['ended_at'] !== null));
  assert.equal(await d.ask(thread, 'It is done.'), 'succeeded', d.lines.slice(-6).join(''));
  assert.equal(d.rows(cards).length, 1, 'the owner said yes to Codex once');
  const { asked, heard } = work.last;
  assert.deepEqual([asked.agent, asked.argv[0], heard], ['codex', 'codex', 'Build a clock']);
  assert.match(answersIn(d.script.seen.at(-1) ?? assert.fail()), /did: Build a clock/);
  // The program alone went there, and what it says of itself is all that is known here of the sign-in.
  assert.deepEqual([...work.programs.keys()], ['codex']);
  assert.ok([...work.folders.values()].every((f) => f.in.size === 0));
});

const PAGE = 'https://claude.ai/oauth/authorize?code=true&state=heron';
const CODE = 'theCodeOfThePage#andItsState';
/** The project and the one yes for Claude Code, up to the form at which it waits for the owner. */
async function claudeWaits(t: TestContext) {
  const start = does('agent', { ...START, program: 'claude' });
  const x = await workLab(t, {
    [AGENT]: [does('open', { project: 'clock' }), start, start, says('The clock is built.')],
  });
  const { d, work } = x;
  let isIn = false;
  work.plays = (j) => {
    const { argv } = j.asked;
    if (argv.includes('status'))
      work.ends(
        j,
        isIn ? 0 : 1,
        JSON.stringify({ loggedIn: isIn, ...(isIn ? { authMethod: 'claude.ai' } : {}) }),
      );
    else if (argv.includes('login')) j.out = `Visit: ${PAGE}\nPaste code here if prompted > `;
    else if (argv.includes('-p')) work.ends(j, 0, `did: ${j.heard ?? ''}`);
  };
  work.hears = (j, part) => {
    isIn = part === `${CODE}\n`;
    if (isIn) work.ends(j, 0, 'Login successful.');
    else j.out += 'That did not work. Paste code here if prompted > ';
  };
  await d.phone.sync();
  const runId = await sent(d, await d.thread(), AGENT);
  assert.equal(await d.settled(runId), 'needs_owner');
  assert.match(String(d.rows(cards)[0]?.['body']), /Start Claude Code on your own plan/);
  await d.approve();
  const form = (): Record<string, unknown> | undefined =>
    d.rows("SELECT id, state, body FROM cards WHERE kind = 'secret_form'")[0];
  await until('the form is there', () => form() !== undefined, 60_000);
  assert.equal(await d.settled(runId), 'needs_owner');
  assert.equal(d.rows('SELECT wait_ref FROM runs WHERE id = ?', runId)[0]?.['wait_ref'], form()?.['id']);
  return { ...x, runId, form, path: `/secrets/once/${String(form()?.['id'])}` };
}

test('shell.agent_claude: the owner signs Claude Code in at its own page, and what the page shows goes to that program alone', async (t) => {
  const x = await claudeWaits(t);
  const { d, work, path, form } = x;
  const { phone } = d;
  const { page } = await phone.call('GET', path);
  assert.equal(page, PAGE);
  // A code that is not whole goes nowhere, and one that does not fit leaves the form as it is.
  const heard = (): (string | null)[] => [...work.jobs.values()].map((j) => j.heard);
  await assert.rejects(phone.change('POST', path, { value: 'half' }), { code: 'invalid_argument' });
  assert.ok(heard().every((h) => h === null || h === ''));
  await assert.rejects(phone.change('POST', path, { value: 'another#code' }), { code: 'invalid_argument' });
  assert.equal(form()?.['state'], 'open');

  await phone.change('POST', path, { value: ` ${CODE} ` });
  assert.equal(await d.settled(x.runId, 'needs_owner'), 'succeeded', d.lines.slice(-6).join(''));
  assert.equal(form()?.['state'], 'resolved');
  const { asked, heard: task } = work.last;
  assert.deepEqual([asked.agent, asked.argv[0], task], ['claude', 'claude', 'Build a clock']);
  assert.match(answersIn(d.script.seen.at(-1) ?? assert.fail()), /did: Build a clock/);
  assert.equal(d.rows(cards).length, 1, 'the owner said yes to Claude Code once');
  assert.deepEqual([...work.programs.keys()], ['claude']);
  assert.ok(
    [...work.folders.values()].every((f) => f.in.size === 0),
    'nothing of a sign-in went there from here',
  );

  // Neither the page nor the code is in a file, a table, the log or a request to a model.
  const all = new Map<string, Buffer | string>([
    ...filesIn(d.root),
    ...withTables(d.root, ({ tables }) => tables),
    ['the log', d.lines.join('')],
    ...d.server.calls().map((r, i): [string, string] => [`request ${i} to the model`, JSON.stringify(r)]),
  ]);
  for (const value of [CODE, 'theCodeOfThePage', 'state=heron'])
    assert.deepEqual(finds(value, all), [], value);
  // The form is used up.
  await assert.rejects(phone.call('GET', path), { code: 'conflict' });
  await assert.rejects(phone.change('POST', path, { value: CODE }), { code: 'conflict' });
});

test('shell.agent_claude_not_now: when the owner does not sign in, the program at the page ends and the bot hears of it', async (t) => {
  const x = await claudeWaits(t);
  const { phone } = x.d;
  await assert.rejects(phone.answer(String(x.form()?.['id']), { text: CODE }), { code: 'invalid_argument' });
  await phone.answer(String(x.form()?.['id']), { action: 'decline' });
  await until('the bot heard of it', () =>
    /"status\W+declined/.test(answersIn(x.d.script.seen.at(-1) ?? assert.fail())),
  );
  assert.equal([...x.work.jobs.values()].find((j) => j.asked.argv.includes('login'))?.endedBy, 'stopped');
});

test('shell.guest_off: while the switch is off no bot is offered it, and Permissions says nothing of it', async (t) => {
  const x = await workLab(
    t,
    { [BUILD]: [does('open', { project: 'clock' }), says('That is not possible yet.')] },
    { isOpen: false },
  );
  await x.d.ask(await x.d.thread(), BUILD);
  assert.deepEqual([x.work.calls, x.vm.orders, x.jobs()], [[], [], []]);
  assert.deepEqual(x.d.rows('SELECT 1 FROM desk_projects'), []);
  const { on, off } = x.d.host.port('accessManifest').sheet();
  // The sheet is that of the build, which follows the switch itself and not what this test gives the daemon.
  assert.equal(/Work in its own Mac/.test([...on, ...off].join('\n')), WORK.open);
  assert.ok(
    x.d.host
      .port('toolRegistry')
      .all()
      .every((tool) => tool.name !== 'own_mac'),
  );
  assert.equal(
    PRESENT.on.some((r) => r.kind === 'operation' && r.tool === 'own_mac'),
    WORK.open,
  );
});

test('shell.guest_rows: on the day of the switch each operation has its row in Permissions, with its words', () => {
  const { operations } = ownMacTool({ isOpen: () => true } as unknown as OwnMacParts);
  const effects = Object.entries(operations).map(([name, o]) => [
    ...[`own_mac.${name}`, `${typeof o.effect === 'string' ? o.effect : 'by_call'} ${o.reach ?? ''}`],
  ]);
  const rows = WORK_MANIFEST.on.flatMap((r) =>
    r.kind === 'operation' ? [[`${r.tool}.${r.operation}`, `${r.effect} ${r.reach}`]] : [],
  );
  assert.deepEqual(Object.fromEntries(rows), Object.fromEntries(effects));
  assert.ok(WORK_MANIFEST.on.every((r) => wordsOfRow(r.rowId) !== undefined));
});

test('shell.agent_attended: without the owner there no agent starts on their plan, and nobody is asked about it', async () => {
  const tool = ownMacTool({ isOpen: () => true } as unknown as OwnMacParts);
  const ctx = { attended: false } as unknown as ToolContext;
  await assert.rejects(
    async () => tool.facts?.('agent', START, ctx),
    (e: unknown) => e instanceof CannotDo && e.row === 'unattended',
  );
});
