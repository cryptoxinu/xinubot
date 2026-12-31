import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { askGuest } from '../../src/desk/guest-node.ts';
import { macId } from '../../src/desk/source.ts';
import { Line } from '../support/computer-line.ts';
import { FakeGuest } from '../support/fake-guest.ts';
import { FakeWork } from '../support/fake-work.ts';
import { finds, says } from '../kept/talk.ts';
import { until } from '../support/model-lab.ts';
import { set } from '../support/vm-host.ts';
import { answersIn, does, jobIn, workLab } from '../support/work-lab.ts';

const g = { signal: new AbortController().signal, progress: () => undefined };
async function opened(t: TestContext, desktop?: FakeGuest) {
  let last = '';
  const x = await workLab(
    t,
    {
      Clock: [does('open', { project: 'clock' }), says('Ready.')],
      'List my programs': [finds('computer', 'programs', {}), says('Listed.')],
      'Run the check': [does('run', { project: 'clock', command: 'pwd' }), says('Checked.')],
      'something that you had left at work': [says('Finished.')],
      'Read the job': [() => does('look', { job: last, from: 0 }), says('Done.')],
    },
    desktop ? { desktop } : {},
  );
  const thread = await x.d.thread();
  assert.equal(await x.d.ask(thread, 'Clock'), 'succeeded');
  const mac = x.d.host.port('ownMacWork');
  const project = mac.rows.named(thread, 'clock') ?? assert.fail();
  const start = async (command = 'sleep 9000') => {
    const job = await mac.start(
      {
        runId: project.runId,
        project,
        kind: 'command',
        command,
        argv: ['/bin/bash', '--noprofile', '--norc', '-c', command],
      },
      g,
    );
    last = job.id;
    return job;
  };
  return { ...x, mac, project, start, thread };
}

for (const kind of ['server', 'job']) {
  test('work.hands: the desktop works alongside a long-running ' + kind, async (t) => {
    const x = await opened(t, new FakeGuest());
    const server =
      kind === 'server'
        ? await x.mac.serve(
            {
              space: x.project.space,
              folder: 'dpr_' + '0'.repeat(26),
              hosts: [],
              argv: ['node'],
              first: new Uint8Array([10]),
              isNew: false,
              brings: () => Promise.resolve(),
              refused: () => undefined,
              onLost: () => undefined,
            },
            g.signal,
          )
        : null;
    if (server === null) await x.start();
    const running = x.work.last;
    try {
      assert.equal(await x.d.ask(await x.d.thread(), 'List my programs'), 'succeeded');
      assert.match(answersIn(x.d.script.seen.at(-1) ?? assert.fail()), /TextEdit/);
      assert.equal(running.state, 'running');
      assert.equal(x.vm.starts.length, 1);
    } finally {
      if (server) await server.end();
      else await x.mac.stop(running.asked.job);
    }
  });
}

test('work.hands: a routine can start during desktop use and an import leaves the active desktop alone', async (t) => {
  const desktop = new FakeGuest();
  const x = await opened(t, desktop);
  const step = desktop.hold('vm.programs');
  t.after(() => step.off());
  const order = x.d.ask(await x.d.thread(), 'List my programs');
  await until('desktop is in use', () => step.waiting === 1);
  const before = x.vm.run?.attempt;
  const copy = await x.mac.ready(x.project.space, g, true);
  assert.deepEqual(copy, { attempt: before, hasCopy: false });
  const job = await x.start('swift test');
  assert.equal(job.attempt, before);
  assert.equal(x.work.last.state, 'running');
  step.answer();
  assert.equal(await order, 'succeeded');
  assert.match(answersIn(x.d.script.seen.at(-1) ?? assert.fail()), /TextEdit/);
  await x.mac.stop(job.id);
});

test('work.hands: a desktop start during a copy joins the replacement guest', async (t) => {
  const x = await opened(t, new FakeGuest());
  const life = x.d.host.port('ownMac');
  const copying = x.mac.ready(x.project.space, g, true);
  assert.equal(life.state, 'stopping');
  const lines: string[] = [];
  const desktop = life.start(x.project.space, false, { ...g, progress: (line) => lines.push(line) });
  const [copy, started] = await Promise.all([copying, desktop]);
  assert.equal(copy.hasCopy, true);
  assert.deepEqual(started, { ok: true, attempt: copy.attempt });
  assert.deepEqual(lines, ["Waiting for the copy of the bot's Mac"]);
  assert.equal(x.vm.starts.length, 2);
});

test('work.hands: the owner takes over during both, and the next job waits for hand-back', async (t) => {
  const desktop = new FakeGuest();
  const x = await opened(t, desktop);
  const job = await x.start();
  const step = desktop.hold('vm.programs');
  t.after(() => step.off());
  const { runId } = await x.d.phone.send(await x.d.thread(), 'List my programs');
  assert.ok(typeof runId === 'string');
  await until('the desktop and job are in use', () => step.waiting === 1);
  const line = new Line(t, x.d.phone, macId(x.project.space));
  await until('control', () => line.last('control') !== undefined);
  line.take('take-both');
  await line.holds('owner');
  await until('guest frozen', () => desktop.isFrozen);
  step.off();
  x.work.plays = (j) => {
    assert.equal(desktop.isFrozen, false);
    x.work.ends(j, 0);
  };
  const { runId: queued } = await x.d.phone.send(x.thread, 'Run the check');
  assert.ok(typeof queued === 'string');
  assert.equal(await x.d.settled(queued), 'needs_owner');
  assert.equal(x.d.rows('SELECT needs FROM runs WHERE id = ?', queued)[0]?.['needs'], 'owner_takeover');
  assert.equal(x.work.jobs.size, 1);
  assert.equal(x.work.last.state, 'running');
  line.say({ kind: 'hand_back' });
  await until('guest thawed', () => !desktop.isFrozen);
  assert.equal(await x.d.settled(queued, 'needs_owner'), 'succeeded');
  assert.deepEqual(x.work.said, ['sleep 9000', 'pwd']);
  assert.equal(await x.d.settled(runId, 'needs_owner'), 'succeeded');
  assert.equal(x.work.jobs.get(job.id)?.state, 'running');
  await x.mac.stop(job.id);
});

test('work.review: automatic plug-in retries leave Shut Down in force and explain it once', async (t) => {
  const x = await opened(t);
  await x.d.mac.call('daemon.mac_stop', { force: true });
  const starts = x.vm.starts.length;
  await x.d.stop();
  const next = await workLab(t, {}, { left: { vm: x.vm, work: x.work, root: x.d.root } });
  const mac = next.d.host.port('ownMacWork');
  const server = {
    space: 'personal',
    folder: x.project.id,
    hosts: [],
    argv: ['server'],
    first: new Uint8Array(),
    isNew: true,
    brings: () => Promise.resolve(),
    refused: () => undefined,
    onLost: () => undefined,
  };
  for (let n = 0; n < 2; n++) await assert.rejects(mac.serve(server, g.signal), /shut down/i);
  assert.equal(next.vm.starts.length, starts);
  assert.equal(next.d.rows("SELECT 1 FROM cards WHERE body ->> '$.code' = 'own_mac_server_waits'").length, 1);
  await assert.rejects(mac.ready(x.project.space, { ...g, runId: x.project.runId }), { code: 'conflict' });
  await next.d.mac.call('daemon.mac_start', { space: 'personal' });
  const running = await mac.serve(server, g.signal);
  await running.end();
});

test('work.final: Shut Down interrupts a repeatable job even across a daemon restart', async (t) => {
  const x = await opened(t);
  await set(x.d, 'mac:personal:always_ready', { memoryMb: 4096, quietHour: 4 });
  await until(
    'ready',
    () => x.d.host.port('ownMac').state === 'awake' && x.vm.starts.at(-1)?.size.memoryMb === 4096,
    60000,
  );
  const job = await x.start('swift test');
  await x.d.mac.call('daemon.mac_stop', { force: true });
  assert.equal(x.jobs()[0]?.['can_retry'], 0);
  const starts = x.vm.starts.length;
  await x.d.stop();
  const next = await workLab(
    t,
    { 'something that you had left at work': [says('Interrupted.')] },
    { left: { vm: x.vm, work: x.work, root: x.d.root } },
  );
  await until('shutdown was recorded', () => next.jobs()[0]?.['state'] === 'lost', 60000);
  assert.equal(next.jobs()[0]?.['ended_by'], 'shutdown');
  const [card] = next.d.rows("SELECT body FROM cards WHERE json_extract(body,'$.other.about')=?", job.id);
  assert.match(String(card?.['body']), /shut down/i);
  assert.match(String(card?.['body']), /Start again/);
  assert.equal(next.vm.starts.length, starts);
  await assert.rejects(
    next.d.host.port('ownMacWork').ready(x.project.space, { ...g, runId: x.project.runId }),
    { code: 'conflict' },
  );
  await next.d.mac.call('daemon.mac_start', { space: 'personal' });
  await until('the owner can start again', () => next.vm.starts.length === starts + 1);
});

test('work.final: Always Ready starts the replacement guest with the requested copy', async (t) => {
  const x = await opened(t);
  await set(x.d, 'mac:personal:always_ready', { memoryMb: 4096, quietHour: 4 });
  await until(
    'the requested size is awake',
    () => x.d.host.port('ownMac').state === 'awake' && x.vm.starts.at(-1)?.size.memoryMb === 4096,
    60000,
  );
  const next = await x.mac.ready(x.project.space, g, true);
  assert.equal(next.hasCopy, true);
  assert.equal(x.vm.starts.at(-1)?.copyFirst, true);
});

test('work.final: a server stays until the guest confirms a retried stop', async (t) => {
  const x = await opened(t);
  const server = await x.mac.serve(
    {
      space: x.project.space,
      folder: 'dpr_' + '0'.repeat(26),
      hosts: [],
      argv: ['node'],
      first: new Uint8Array([10]),
      isNew: false,
      brings: () => Promise.resolve(),
      refused: () => undefined,
      onLost: () => undefined,
    },
    g.signal,
  );
  const job = x.work.last;
  x.work.fails.set('vm.job_end', { code: 'timeout' });
  const ending = server.end();
  await until('first attempt', () => x.work.calls.includes('vm.job_end'));
  await x.start();
  assert.ok(x.work.begins.at(-1)?.jobs.includes(job.asked.job));
  await ending;
  assert.equal(job.state, 'over');
  assert.equal(x.work.calls.filter((m) => m === 'vm.job_end').length, 2);
});

test('work.final: looking at lost work gives the same direction as its notice', async (t) => {
  const x = await opened(t);
  await x.start();
  x.vm.run = null;
  await until(
    'the notice was read',
    () => x.d.rows("SELECT id FROM runs WHERE thread_id=? AND state='succeeded'", x.thread).length === 2,
    60000,
  );
  const notice =
    x.d.script.seen
      .at(-1)
      ?.blocks.map((b) => b.body)
      .join(' ') ?? '';
  assert.equal(await x.d.ask(x.thread, 'Read the job'), 'succeeded');
  const answer = answersIn(x.d.script.seen.at(-1) ?? assert.fail());
  for (const words of [notice, answer]) assert.match(words, /wait for Start again before resuming/);
});

test('work.order: a job alone identifies its project for a look and a stop', async (t) => {
  const x = await workLab(
    t,
    {
      Clock: [
        does('open', { project: 'clock' }),
        does('run', { project: 'clock', command: 'sleep 9000' }),
        (seen: Parameters<typeof jobIn>[0]) => does('look', { job: jobIn(seen), from: 4 }),
        (seen: Parameters<typeof jobIn>[0]) => does('stop', { job: jobIn(seen) }),
        says('Stopped.'),
      ],
    },
    { start: 100 },
  );
  x.work.plays = (j) => {
    j.out = 'old.tick';
  };
  await x.d.ask(await x.d.thread(), 'Clock');
  assert.equal(x.work.last.state, 'over');
  const look = x.d.script.seen.at(-2)?.blocks.findLast((b) => b.type === 'tool_result') ?? assert.fail();
  assert.match(look.body, /tick/);
  assert.doesNotMatch(look.body, /old\.tick/);
});

test('work.order: stop still reaches a job after its turn has ended', async (t) => {
  const x = await opened(t);
  const j = await x.start();
  assert.equal(x.d.host.port('engine').underWay(j.runId), true);
  await x.d.phone.change('POST', `/runs/${j.runId}/cancel`, {});
  await until('stopped after the turn', () => x.work.last.state === 'over');
  await until('confirmed', () => x.mac.rows.read(j.id)?.endedBy === 'stopped');
  assert.equal(x.d.host.port('engine').underWay(j.runId), false);
});

test('work.order: a failed stop is pending until the guest confirms it', async (t) => {
  const x = await opened(t);
  const j = await x.start();
  x.work.fails.set('vm.job_end', { code: 'timeout' });
  await x.mac.stop(j.id);
  assert.equal(x.mac.rows.read(j.id)?.endedAt, null);
  assert.equal(x.work.last.state, 'running');
  await until('the guest confirms the next stop', () => x.mac.rows.read(j.id)?.endedBy === 'stopped', 15000);
  assert.equal(x.work.last.state, 'over');
});

test('work.order: the 501st folder cannot displace a project at cleanup', async (t) => {
  const x = await opened(t);
  x.work.folder(x.project.id).out.set('clock', Buffer.from('twelve'));
  const open = (n: number) =>
    x.mac.rows.open({ ...x.project, id: 'dpr_' + String(n).padStart(26, '0'), name: String(n) });
  x.d.store.tx((t) => {
    t.prepare(
      `WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n<499)
    INSERT INTO desk_projects SELECT 'dpr_' || printf('%026d', n),thread_id,run_id,bot,space,printf('%d',n),repository,hosts,labels,created_at FROM desk_projects, numbers WHERE id=?`,
    ).run([x.project.id]);
  });
  assert.throws(() => open(500), { code: 'too_large' });
  await x.start();
  assert.equal(x.work.begins.at(-1)?.projects.length, 500);
  assert.equal(x.work.folder(x.project.id).out.get('clock')?.toString(), 'twelve');
});

test('work.order: the guest counts active seconds, not the time spent frozen', async (t) => {
  const x = await opened(t);
  const j = await x.start();
  x.d.store.tx((t) => t.prepare('UPDATE desk_jobs SET until_at = 1 WHERE id = ?').run([j.id]));
  await until('the guest reported its job', () => x.work.calls.includes('vm.job_look'), 15000);
  await until(
    'a second look',
    () => x.work.calls.filter((m) => m === 'vm.job_look').length >= 2 || x.work.last.state === 'over',
    15000,
  );
  assert.equal(x.work.last.state, 'running');
});

test('work.order: an agent whose input was refused stays accounted for and is stopped', async (t) => {
  const x = await opened(t);
  x.work.fails.set('vm.job_say', { code: 'conflict' });
  const agent = await x.mac.start(
    {
      project: x.project,
      runId: x.project.runId,
      kind: 'agent',
      agent: 'codex',
      command: 'codex: clock',
      argv: ['codex'],
      says: new TextEncoder().encode('clock'),
    },
    g,
  );
  assert.equal(agent.endedBy, 'input_failed');
  assert.equal(x.jobs().length, 1);
  await until('the agent was stopped', () => x.work.last.state === 'over');
  assert.equal(x.jobs()[0]?.['ended_by'], 'input_failed');
});

test('work.order: each new import into an idle Mac gets a fresh copy', async (t) => {
  const x = await opened(t);
  const a = await x.mac.ready(x.project.space, g, true);
  const b = await x.mac.ready(x.project.space, g, true);
  assert.notEqual(a.attempt, b.attempt);
  assert.equal(x.vm.starts.filter((s) => s.copyFirst).length, 2);
  await x.start();
  const busy = await x.mac.ready(x.project.space, g, true);
  assert.equal(busy.hasCopy, false);
  assert.equal(busy.attempt, b.attempt);
});

test('work.order: a new server checks for an idle guest before holding it', async (t) => {
  const x = await opened(t);
  const server = await x.mac.serve(
    {
      space: x.project.space,
      folder: 'dpr_' + '0'.repeat(26),
      hosts: [],
      argv: ['node'],
      first: new Uint8Array([10]),
      isNew: true,
      brings: () => Promise.resolve(),
      refused: () => undefined,
      onLost: () => undefined,
    },
    g.signal,
  );
  try {
    assert.equal(x.vm.starts.at(-1)?.copyFirst, true);
  } finally {
    await server.end();
  }
});

test('work.order: a failed look leaves the next job its turn', async (t) => {
  const x = await opened(t);
  await x.start();
  const second = await x.start();
  x.work.ends(x.work.last, 0);
  x.work.fails.set('vm.job_look', { code: 'timeout' });
  await until('second finished', () => x.mac.rows.read(second.id)?.endedBy === 'exit', 15000);
  assert.equal(x.work.calls.filter((m) => m === 'vm.job_look').length, 2);
});

test('work.order: an offline test starts once more in a new guest, never twice', async (t) => {
  const x = await opened(t);
  const job = await x.start('swift test');
  x.vm.run = null;
  await until(
    'restarted or lost',
    () => x.work.last.asked.attempt !== job.attempt || x.jobs()[0]?.['state'] === 'lost',
    60000,
  );
  assert.notEqual(x.work.last.asked.attempt, job.attempt);
  assert.equal(x.work.last.asked.job, job.id);
  assert.equal(x.work.last.asked.argv.at(-1), 'swift test');
  x.vm.run = null;
  await until('only once', () => x.jobs()[0]?.['state'] === 'lost', 60000);
  assert.equal(x.work.calls.filter((m) => m === 'vm.job_start').length, 2);
  assert.equal(x.d.rows("SELECT id FROM cards WHERE json_extract(body,'$.code')='mac_job_lost'").length, 1);
});

test('work.order: a compound command waits for the owner to choose Start again', async (t) => {
  const x = await opened(t);
  await x.start('swift test && echo done >> results');
  x.vm.run = null;
  await until('the old work ended', () => x.jobs()[0]?.['state'] === 'lost', 60000);
  const [card] = x.d.rows(
    "SELECT id,json_extract(body,'$.other.label') AS label FROM cards WHERE json_extract(body,'$.code')='mac_job_lost'",
  );
  assert.equal(card?.['label'], 'Start again');
  assert.equal(x.work.calls.filter((m) => m === 'vm.job_start').length, 1);
  await x.d.phone.answer(String(card?.['id']), { action: 'other' });
  await until(
    'the owner prompted recovery through the normal tool',
    () => x.d.script.seen.some((s) => s.blocks.some((b) => b.body.includes('The owner chose Start again'))),
    60000,
  );
});

test('work.order: the guest gives a next step after a timeout', async () => {
  const guest = new FakeWork();
  guest.fails.set('vm.job_end', { code: 'timeout' });
  await assert.rejects(
    askGuest(guest, 'vm.job_end', { job: 'djb_' + '0'.repeat(26), attempt: 1 }),
    /Check what finished/,
  );
});

test('work.order: a silent stop cannot be mistaken for a delivered notice', async (t) => {
  const x = await opened(t);
  const job = await x.start();
  await x.mac.stop(job.id);
  assert.notEqual(x.jobs()[0]?.['is_told'], 1);
  assert.equal(x.d.rows('SELECT id FROM runs WHERE thread_id=?', x.thread).length, 1);
});
