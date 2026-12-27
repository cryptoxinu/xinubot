import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { onArchive, registerSystemJob, setAutomationGate } from '../../src/engine/module.ts';
import { nextDue } from '../../src/engine/jobs.ts';
import {
  type EngineTest,
  GB,
  allRuns,
  allowed,
  aroundReconcile,
  atWork,
  engineStart,
  queueRun,
  rest,
  until,
} from '../support/engine-start.ts';
import { fakeModule } from '../support/fake-start.ts';
import { DEVICE, codeIs } from '../support/temp-store.ts';

const MB = 1024 ** 2;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

test('limits.survive_restart', async (t) => {
  const call = { kind: 'tool', tool: 'x', operation: 'y', argsDigest: 'd' } as const;
  type Steps = (ctx: Parameters<EngineTest['worker']['usual']>[0], i: number) => void;
  const cases: [string, number, Steps][] = [
    [
      'step_limit',
      50,
      (ctx, i) => ctx.endStep(ctx.beginStep({ ...call, argsDigest: `d${i}` }).id, { status: 'done' }),
    ],
    ['repeated_call', 3, (ctx) => ctx.endStep(ctx.beginStep(call).id, { status: 'done' })],
    [
      'failure_limit',
      5,
      (ctx, i) => ctx.endStep(ctx.beginStep({ ...call, argsDigest: `d${i}` }).id, { status: 'failed' }),
    ],
  ];
  for (const [reason, limit, step] of cases)
    await t.test(reason, async (t) => {
      const x = await engineStart(t);
      const w = await atWork(x);
      const before = Math.ceil(limit / 2);
      for (let i = 0; i < before; i++) step(w.ctx, i);
      let made = before;
      x.worker.usual = (ctx) => {
        for (; ; made++) step(ctx, made);
      };
      await x.crash();
      await rest();
      assert.deepEqual([made, x.run(w.run.id).state, x.run(w.run.id).stateReason], [limit, 'failed', reason]);
    });
  await t.test('timeout', async (t) => {
    const x = await engineStart(t);
    const w = await atWork(x);
    await x.clock.advance(20 * MINUTE);
    x.worker.usual = () => new Promise(() => undefined);
    await x.crash();
    await x.clock.advance(9 * MINUTE);
    assert.equal(x.run(w.run.id).state, 'running');
    await x.clock.advance(2 * MINUTE);
    assert.deepEqual([x.run(w.run.id).state, x.run(w.run.id).stateReason], ['failed', 'timeout']);
  });
  await t.test('crash_loop', async (t) => {
    const x = await engineStart(t);
    x.worker.usual = () => new Promise(() => undefined);
    const w = await atWork(x);
    for (let i = 1; i <= 3; i++) {
      await x.crash();
      assert.deepEqual([x.run(w.run.id).state, x.run(w.run.id).recoveries], ['running', i]);
      assert.equal(x.worker.seen.at(-1)?.resumed?.by, 'crash');
    }
    await x.crash();
    assert.deepEqual([x.run(w.run.id).state, x.run(w.run.id).stateReason], ['failed', 'crash_loop']);
  });
});

const systemTexts = (x: EngineTest): string[] =>
  x.store
    .readTx((r) => r.prepare("SELECT blocks FROM messages WHERE role = 'system'").all())
    .map((m) => (JSON.parse(String(m['blocks'])) as { text: string }[])[0]?.text ?? '');

test('disk.owner_answer', async (t) => {
  for (const free of [4 * GB, 501 * MB, 499 * MB])
    await t.test(`${Math.round(free / MB)} MB free`, async (t) => {
      const x = await engineStart(t);
      const before = await atWork(x);
      x.host.freeDiskBytes = free;
      const run = x.say(x.thread(), 'What is on today?');
      const other = queueRun(x, { thread: x.thread(), source: 'webhook' });
      await rest();
      assert.equal(x.run(other).state, 'queued');
      if (free < 500 * MB) {
        assert.equal(x.run(run).state, 'queued');
        assert.deepEqual(systemTexts(x), []);
      } else {
        assert.equal(x.run(run).state, 'succeeded');
        assert.equal(x.worker.seen.at(-1)?.lowDisk, true);
        assert.equal(systemTexts(x).length, 1);
      }
      for (const kind of ['files', 'browser'] as const)
        assert.throws(() => x.e.quotas.assertRoom(kind), codeIs('disk_low'));
      x.e.quotas.assertRoom('engine');
      // What is under way ends, with its receipt and its audit rows, and no message is refused.
      const a = await allowed(x, before);
      assert.equal((await x.send(before.ctx, a.id)).state, 'confirmed');
      assert.equal(x.audit.entries.length, 2);
      assert.equal((await before.end()).state, 'succeeded');
      assert.deepEqual(
        x.cards('notice').map((c) => c.body['code']),
        ['disk_low'],
      );

      // It goes on by itself one gigabyte above the floor.
      x.host.freeDiskBytes = 5.5 * GB;
      await x.clock.advance(MINUTE);
      assert.equal(x.run(other).state, 'queued');
      assert.equal(x.run(run).state, 'succeeded');
      x.host.freeDiskBytes = 6 * GB;
      await x.clock.advance(MINUTE);
      await rest();
      assert.equal(x.run(other).state, 'succeeded');
      assert.deepEqual(
        x.events('health.changed').map((e) => e['state']),
        free < 500 * MB ? ['critical', 'degraded', 'ok'] : ['degraded', 'ok'],
      );
    });
});

test('disk.fills_further: the owner hears it when questions are no longer answered, once', async (t) => {
  const x = await engineStart(t);
  const texts = () => x.cards('notice').map((c) => (c.body as { text: string }).text);
  // A notice needs a conversation to stand in.
  x.thread();
  const now = async (free: number): Promise<void> => {
    x.host.freeDiskBytes = free;
    await x.clock.advance(MINUTE);
    await rest();
  };
  await now(4 * GB);
  assert.match(texts().join(), /answers your questions/);
  await now(499 * MB);
  assert.match(texts()[1] ?? '', /starts nothing new until there is room/);
  await now(501 * MB);
  await now(499 * MB);
  assert.equal(texts().length, 2);
  await now(100 * GB);
  await now(499 * MB);
  assert.equal(texts().length, 3);
});

test('disk.health: a disk so full that nothing can be written is said in Health all the same, until there is room', async (t) => {
  const x = await engineStart(t);
  assert.deepEqual(x.e.host.health(), []);
  const written = t.mock.method(x.e.store, 'tx', () => {
    throw new Error('the disk is full');
  });
  x.host.freeDiskBytes = 100 * MB;
  await x.e.host.look();
  assert.deepEqual(x.events('health.changed'), [], 'the event could not be written');
  const detail = 'The disk is full. Xinu Bot starts nothing new until there is room.';
  assert.deepEqual(x.e.host.health(), [{ component: 'disk', state: 'critical', detail }]);
  written.mock.restore();
  x.host.freeDiskBytes = 5.5 * GB;
  await x.e.host.look();
  assert.equal(x.e.host.health()[0]?.state, 'degraded', 'it has to have some room to spare');
  x.host.freeDiskBytes = 100 * GB;
  await x.e.host.look();
  assert.deepEqual(x.e.host.health(), []);
});

test('disk.floor_and_quota', async (t) => {
  const x = await engineStart(t);
  x.e.quotas.report('files', 20 * GB - 1);
  x.e.quotas.assertRoom('files');
  x.e.quotas.report('files', 20 * GB);
  x.e.quotas.report('files', 21 * GB);
  assert.throws(() => x.e.quotas.assertRoom('files'), codeIs('disk_low'));
  for (const kind of ['engine', 'browser', 'logs'] as const) x.e.quotas.assertRoom(kind);
  assert.equal(x.events('health.changed').length, 1);
  x.e.quotas.report('files', GB);
  x.e.quotas.assertRoom('files');
  x.e.quotas.report('engine', 1000 * GB);
  x.e.quotas.assertRoom('engine');
  assert.deepEqual(
    x.events('health.changed').map((e) => [e['component'], e['state']]),
    [
      ['quota.files', 'degraded'],
      ['quota.files', 'ok'],
    ],
  );
});

test('jobs.registry', async (t) => {
  const ran: string[] = [];
  let fails = false;
  let gate: Promise<void> | null = null;
  const jobs = fakeModule('jobs', {
    wire: () => {
      registerSystemJob('five', 'every@5m', async () => {
        ran.push('five');
        await gate;
        if (fails) throw new Error('on purpose');
      });
      registerSystemJob('two', 'every@10m', () => {
        ran.push('two');
        return Promise.resolve();
      });
    },
  });
  const x = await engineStart(t, { more: [jobs] });
  await rest();
  assert.deepEqual(ran, []);
  await x.clock.advance(5 * MINUTE);
  assert.deepEqual(ran, ['five']);
  const first = Promise.withResolvers<void>();
  gate = first.promise;
  await x.clock.advance(5 * MINUTE);
  await x.clock.advance(20 * MINUTE);
  assert.deepEqual(ran, ['five', 'five'], 'one at a time');
  first.resolve();
  gate = null;
  await rest();
  await x.clock.advance(0);
  await rest();
  assert.deepEqual(ran.slice(2).sort(), ['five', 'two'], 'each that was missed runs once');

  // Missed while the daemon was down and paused: it waits as long as the pause stands, and then each runs once.
  ran.length = 0;
  x.e.queue.close();
  const paused = x.e.pause(DEVICE);
  await x.clock.advance(2000);
  await paused;
  x.e.wakes.close();
  await x.clock.advance(3 * HOUR);
  await x.crash();
  await x.clock.advance(2 * MINUTE);
  await rest();
  assert.deepEqual(ran, [], 'nothing begins by itself in a pause');
  await x.e.resume(DEVICE);
  await x.clock.advance(MINUTE);
  await rest();
  await x.clock.advance(0);
  await rest();
  assert.deepEqual(ran.sort(), ['five', 'two']);

  // Counted from a clock that ran a year ahead, with no run since: it does not wait until then.
  ran.length = 0;
  x.tx((t) =>
    t
      .prepare('UPDATE system_jobs SET last_run_at = NULL, next_due_at = next_due_at + ?')
      .run([365 * 24 * HOUR]),
  );
  await x.crash();
  await x.clock.advance(10 * MINUTE);
  await rest();
  assert.deepEqual([...new Set(ran)].sort(), ['five', 'two']);

  // The clock is put right while the daemon runs: a year back, and then forward again.
  for (const by of [-365 * 24 * HOUR, 365 * 24 * HOUR]) {
    ran.length = 0;
    x.clock.set(by);
    await x.clock.advance(5 * MINUTE);
    await rest();
    assert.deepEqual([...new Set(ran)].sort(), ['five', 'two'], `${by}`);
    const late = x.e.store.readTx((r) =>
      r.prepare('SELECT name FROM system_jobs WHERE next_due_at > ?').all([x.clock.now() + 24 * HOUR]),
    );
    assert.deepEqual(late, []);
    ran.length = 0;
    await x.clock.advance(10 * MINUTE);
    await rest();
    assert.deepEqual(ran.toSorted(), ['five', 'five', 'two'], 'and it goes on as before');
  }

  fails = true;
  await x.clock.advance(15 * MINUTE);
  await rest();
  const health = (): unknown[] => x.events('health.changed').map((e) => [e['component'], e['state']]);
  assert.deepEqual(health(), [['job.five', 'degraded']]);
  fails = false;
  await x.clock.advance(5 * MINUTE);
  await rest();
  assert.deepEqual(health(), [
    ['job.five', 'degraded'],
    ['job.five', 'ok'],
  ]);

  // At rest a job of ten minutes writes its due time and nothing else, and one of fewer minutes writes nothing.
  const changes = (): number =>
    Number(x.f.store?.readTx((r) => r.prepare('SELECT total_changes() AS n').get([]))?.['n']);
  ran.length = 0;
  const written = changes();
  await x.clock.advance(5 * MINUTE);
  await rest();
  assert.deepEqual([ran, changes() - written], [['five'], 0]);
  await x.clock.advance(5 * MINUTE);
  await rest();
  assert.deepEqual([ran.sort(), changes() - written], [['five', 'five', 'two'], 1]);
  // After a crash the first has no due time but an old one, so it runs once; that of the other was written.
  ran.length = 0;
  await x.crash();
  await x.clock.advance(0);
  await rest();
  assert.deepEqual(ran, ['five']);
  await x.clock.advance(5 * MINUTE);
  await rest();
  assert.deepEqual(ran, ['five', 'five']);

  const zone = 'Europe/Berlin';
  const at = (s: string): number => Temporal.PlainDateTime.from(s).toZonedDateTime(zone).epochMilliseconds;
  const due = (schedule: string, now: string): string =>
    Temporal.Instant.fromEpochMilliseconds(nextDue(schedule, at(now), zone))
      .toZonedDateTimeISO(zone)
      .toPlainDateTime()
      .toString({ smallestUnit: 'minute' });
  assert.equal(due('daily@04:10', '2027-01-15T04:09'), '2027-01-15T04:10');
  assert.equal(due('daily@04:10', '2027-01-15T04:10'), '2027-01-16T04:10');
  assert.equal(due('daily@02:30', '2027-03-27T12:00'), '2027-03-28T03:30');
  assert.equal(due('weekly@mon@09:00', '2027-01-15T12:00'), '2027-01-18T09:00');
  assert.equal(due('weekly@fri@12:00', '2027-01-15T12:00'), '2027-01-22T12:00');
  assert.equal(due('every@90m', '2027-01-15T12:00'), '2027-01-15T13:30');
});

test('archive.once', async (t) => {
  const swept: string[] = [];
  const broken = new Set<string>();
  const x = await engineStart(t, {
    wire: () =>
      onArchive((run) => {
        if (broken.has(run)) return Promise.reject(new Error('on purpose'));
        swept.push(run);
        return Promise.resolve();
      }),
  });
  const [a, b] = [x.say(x.thread(), 'One'), x.say(x.thread(), 'Two')];
  await rest();
  const waits = await atWork(x);
  await waits.end({ state: 'needs_owner', needs: 'question', ref: 'c', until: x.clock.now() + 100 * DAY });
  await x.clock.jump(6 * DAY);
  await rest();
  assert.equal(swept.length, 0);
  broken.add(a);
  await x.clock.jump(2 * DAY);
  await rest();
  assert.ok(swept.includes(b) && !swept.includes(a));
  broken.clear();
  await x.clock.jump(DAY);
  await rest();
  await x.clock.jump(5 * DAY);
  await rest();
  assert.deepEqual(swept.sort(), [a, b].sort(), 'each once, and none that still waits');
});

test('admission.load', async (t) => {
  await t.test('a busy host', async (t) => {
    const x = await engineStart(t);
    x.host.loadPerCore = 1.5;
    const run = queueRun(x, { thread: x.thread(), source: 'webhook' });
    const owner = x.say(x.thread(), 'Hello');
    await rest();
    assert.deepEqual([x.run(run).state, x.run(owner).state], ['queued', 'succeeded']);
    x.host.loadPerCore = 1.4;
    await x.clock.advance(MINUTE);
    await rest();
    assert.equal(x.run(run).state, 'succeeded');
  });
  await t.test('a host that stays busy: ten minutes, then it runs', async (t) => {
    const x = await engineStart(t);
    x.host.loadPerCore = 4;
    const run = queueRun(x, { thread: x.thread(), source: 'webhook' });
    await x.clock.advance(9 * MINUTE);
    await rest();
    assert.equal(x.run(run).state, 'queued');
    await x.clock.advance(2 * MINUTE);
    await rest();
    assert.equal(x.run(run).state, 'succeeded');
  });
  await t.test('owner runs first, one for each thread, four at once', async (t) => {
    const x = await engineStart(t);
    x.host.freeDiskBytes = 1;
    x.worker.usual = () => new Promise(() => undefined);
    const thread = x.thread();
    const others = Array.from({ length: 3 }, () => queueRun(x, { thread: x.thread(), source: 'webhook' }));
    const second = queueRun(x, { thread, source: 'webhook' });
    const owners = Array.from({ length: 3 }, (_, i) => x.say(i === 0 ? thread : x.thread(), 'Hello'));
    x.host.freeDiskBytes = 100 * GB;
    await x.clock.advance(MINUTE);
    await rest();
    const running = allRuns(x)
      .filter((r) => r.state === 'running')
      .map((r) => r.id);
    assert.equal(running.length, 4);
    assert.ok(running.includes(others[0] ?? ''));
    assert.ok(!running.includes(second) || !running.includes(owners[0] ?? ''));
  });
  await t.test('an automation waits for its scheduler', async (t) => {
    const ready = Promise.withResolvers<void>();
    const scheduler = fakeModule('scheduler', {
      wire: () => setAutomationGate(() => null),
      work: () => ready.promise,
    });
    const x = await engineStart(t, { more: [scheduler] });
    const run = queueRun(x, { thread: x.thread(), automation: 'digest' });
    const owner = x.say(x.thread(), 'Hello');
    await x.clock.advance(1);
    await rest();
    assert.deepEqual([x.run(run).state, x.run(owner).state], ['queued', 'succeeded']);
    ready.resolve();
    await rest();
    assert.equal(x.run(run).state, 'succeeded');
  });
});

test('host.late_probe', async (t) => {
  const x = await engineStart(t);
  let asked = 0;
  const hangs = (): Promise<never> => {
    asked += 1;
    return new Promise(() => undefined);
  };
  x.sample = hangs;
  const started = x.crash();
  // The time it is given runs from the question on.
  await until('the host is asked', () => asked === 1);
  await x.clock.advance(2000);
  await started;
  assert.equal(asked, 1);
  // Nobody waits for it a second time, neither now nor while it is asked again.
  const answered = async (): Promise<string> => {
    const run = x.say(x.thread(), 'Are you there?');
    await rest();
    return x.run(run).state;
  };
  assert.deepEqual([await answered(), asked], ['succeeded', 1]);
  await x.clock.advance(60_000);
  assert.deepEqual([await answered(), asked], ['succeeded', 2]);
  // It is trusted again as soon as it answers.
  x.host.freeDiskBytes = 1 * GB;
  x.sample = () => Promise.resolve({ ...x.host });
  await x.clock.advance(62_000);
  assert.equal(x.e.host.room, 'low');
  x.host.freeDiskBytes = 100 * GB;
  assert.equal(await answered(), 'succeeded');
  assert.equal(x.e.host.room, 'enough');
});

/** Counts what goes to the database. */
function counted(x: EngineTest): { statements: number } {
  const c = { statements: 0 };
  const tx = x.store.tx.bind(x.store);
  const readTx = x.store.readTx.bind(x.store);
  x.store.tx = (fn) => {
    c.statements += 1;
    return tx(fn);
  };
  x.store.readTx = (fn) => {
    c.statements += 1;
    return readTx(fn);
  };
  return c;
}

test('idle', async (t) => {
  const x = await engineStart(t);
  x.say(x.thread(), 'Hello');
  await rest();
  await x.clock.advance(1000);
  const c = counted(x);
  const reads = process.getActiveResourcesInfo().filter((r) => r === 'ProcessWrap').length;
  for (let i = 0; i < 60; i++) {
    await x.clock.advance(1000);
    assert.ok(x.clock.waiting <= 1, `${x.clock.waiting} timers`);
  }
  assert.equal(c.statements, 0);
  assert.equal(process.getActiveResourcesInfo().filter((r) => r === 'ProcessWrap').length, reads);
});

test('recovery.timing', async (t: TestContext) => {
  const x = await engineStart(t);
  x.worker.usual = () => new Promise(() => undefined);
  x.tx((tx) => {
    const run = tx.prepare(
      `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, needs, wait_ref, wait_until, model,
         lane, budget_micro, spent_micro, generation, ended_at, created_at)
       VALUES (?, ?, ?, 'primary', 'work', 'owner', 'ask', 1, ?, ?, ?, ?, 'm', 'native', 0, 0, 1, ?, 0)`,
    );
    const step = tx.prepare(
      `INSERT INTO steps (id, run_id, n, kind, labels, status, started_at, created_at) VALUES (?, ?, 1, 'model', '{}', ?, 0, 0)`,
    );
    const threads = Array.from({ length: 200 }, () => x.childThread(tx, 'x'));
    for (let i = 0; i < 10_050; i++) {
      const id = x.e.newId('run');
      const state = i < 10_000 ? 'succeeded' : i % 2 === 0 ? 'running' : 'needs_owner';
      const waits = state === 'needs_owner';
      const thread = threads[i < 10_000 ? i % 150 : 150 + (i % 50)] ?? '';
      run.run([
        id,
        id,
        thread,
        state,
        waits ? 'question' : null,
        waits ? 'c' : null,
        waits ? 1e15 : null,
        state === 'succeeded' ? 1 : null,
      ]);
      step.run([x.e.newId('stp'), id, state === 'running' ? 'started' : 'done']);
      if (i % 5 === 0) tx.append({ type: 'run.state', threadId: thread, payload: { runId: id, state } });
    }
  });
  let took = Infinity;
  aroundReconcile(x, (reconcile) => {
    const began = performance.now();
    reconcile();
    took = performance.now() - began;
  });
  await x.crash();
  t.diagnostic(`reconcile took ${Math.round(took)} ms`);
  assert.ok(took < 1000, `${took} ms`);
  assert.equal(allRuns(x).filter((r) => r.state === 'running').length, 25);
});

test('jobs.clock: a clock that was ahead for a while leaves no job waiting for that time, with a restart and without (OA-6)', async (t) => {
  const ran: string[] = [];
  const add = (name: string, schedule: string): void =>
    registerSystemJob(name, schedule, () => {
      ran.push(name);
      return Promise.resolve();
    });
  const jobs = fakeModule('jobs', {
    wire: () => {
      add('minute', 'every@1m');
      add('daily', 'daily@04:40');
      add('weekly', 'weekly@sun@03:00');
    },
  });
  const YEAR = 365 * DAY;
  for (const restart of [false, true]) {
    const x = await engineStart(t, { more: [jobs] });
    const due = (): number[] =>
      x.store.readTx((r) =>
        r
          .prepare(
            "SELECT next_due_at AS at FROM system_jobs WHERE name IN ('minute', 'daily', 'weekly') ORDER BY name",
          )
          .all()
          .map((row) => Number(row['at'])),
      );
    await rest();
    const before = due();
    x.clock.set(YEAR);
    await x.clock.advance(2 * MINUTE);
    await rest();
    // The due time of the job of each minute is in memory, so its row says nothing of it: that it ran twice does.
    const [dailyAhead = 0, , weeklyAhead = 0] = due();
    assert.ok([dailyAhead, weeklyAhead].every((at) => at > x.clock.now() - MINUTE));
    assert.deepEqual([...ran].sort(), ['daily', 'minute', 'minute', 'weekly']);
    x.clock.set(-YEAR);
    if (restart) {
      // The daemon goes down in the wrong time, and the clock is right at the next start.
      await x.crash();
      await rest();
    } else await x.clock.advance(11 * MINUTE);
    ran.length = 0;
    const [daily = 0, minute = 0, weekly = 0] = due();
    assert.deepEqual([daily, weekly], [before[0], before[2]]);
    assert.ok(minute <= x.clock.now() + MINUTE);
    await x.clock.advance(5 * MINUTE);
    // A job whose last run lies ahead of now runs once at once, and then at its times.
    const times = (name: string): number => ran.filter((n) => n === name).length;
    assert.ok([5, 6].includes(times('minute')) && times('daily') <= 1, ran.join());
    ran.length = 0;
    await x.clock.advance(DAY);
    assert.equal(times('daily'), 1);
    ran.length = 0;
  }
});
