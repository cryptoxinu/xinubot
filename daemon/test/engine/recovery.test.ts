import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dirname } from 'node:path';
import { mkdirSync } from 'node:fs';
import {
  type AtWork,
  allRuns,
  allowed,
  aroundReconcile,
  atWork,
  engineStart,
  rest,
  until,
} from '../support/engine-start.ts';
import { startService } from '../support/counting-service.ts';
import {
  type KillCase,
  inLanes,
  killAndCheck,
  left,
  notReadAsSaid,
  runDaemon,
} from '../support/fault-harness.ts';
import { at } from '../support/race.ts';
import { sayMetric } from '../../../evals/src/say.ts';
import { codeIs, randomFrom, tempRoot } from '../support/temp-store.ts';

/** The daemons mostly wait, so there may be more of them than processors are free. */
const LANES = 12;
const RANDOM_KILLS = 100;

test('recovery.checker: a message that another run has read counts as lost', () => {
  const said = ['points 3', 'accepted one run_1', 'accepted two run_2', 'accepted one run_1'];
  const read = (one: string | null, two: string | null) => [
    { client_op_id: 'one', run_id: one },
    { client_op_id: 'two', run_id: two },
  ];
  assert.deepEqual(notReadAsSaid(read('run_1', 'run_2'), said), []);
  assert.deepEqual(notReadAsSaid(read('run_2', 'run_1'), said), ['one', 'two']);
  assert.deepEqual(notReadAsSaid(read('run_1', null), said), ['two']);
});

test('recovery.kill_matrix', async (t) => {
  const parent = dirname(tempRoot(t));
  mkdirSync(parent, { recursive: true });
  const port = await startService(t);
  const at = { root: `${parent}/first/data`, port, client: 'first', began: Date.now() };
  mkdirSync(`${parent}/first`);
  const listed = await runDaemon({ ...at, list: true });
  // This daemon has no work in legs: `legs/kills.test.ts` kills one at the points between two of them.
  const points = (listed.said[0] ?? '').split(' ').filter((p) => !/_(checkpoint|leg)_commit$/.test(p));
  assert.ok(points.length >= 30, listed.errors);
  const whole = await runDaemon(at);
  const met = Number(whole.said.find((l) => l.startsWith('points '))?.split(' ')[1]);
  assert.ok(met > 100, whole.errors);

  await t.test('at every fault point', async () => {
    const missed: string[] = [];
    const cases = points.flatMap((p): KillCase[] => [
      { name: `${p} first`, faults: [`${p}:1`], canLook: true },
      { name: `${p} later`, faults: [`${p}:2`], canLook: false },
    ]);
    await inLanes(LANES, cases, async (c) => {
      if ((await killAndCheck(parent, port, c)) === 0 && c.canLook) missed.push(c.name);
    });
    assert.deepEqual(missed, [], 'every point is met at least once');
  });
  await t.test(`at ${RANDOM_KILLS} random points`, async (t) => {
    const seed = Number(process.env['XINU_SEED'] ?? Date.now() % 1_000_000);
    t.diagnostic(`SEED ${seed}`);
    const random = randomFrom(seed);
    const cases = Array.from({ length: RANDOM_KILLS }, (_, i): KillCase => {
      const kill = (): string => `*:${1 + random(met)}`;
      // Every third one is killed again while it recovers or soon after.
      const faults = i % 3 === 0 ? [kill(), `*:${1 + random(40)}`] : [kill()];
      return { name: `random ${i}`, faults, canLook: random(2) === 0 };
    });
    let kills = 0;
    await inLanes(LANES, cases, async (c) => {
      const n = await killAndCheck(parent, port, c);
      kills += n;
    });
    t.diagnostic(`${kills} kills`);
    assert.ok(kills >= RANDOM_KILLS * 0.7, `only ${kills} kills`);
  });
  sayMetric(t, 'recovery.double_effects', left.doubled, left.cases);
  sayMetric(t, 'recovery.lost_messages', left.lost, left.cases);
});

test('recovery.accept_atomic', async (t) => {
  const parent = dirname(tempRoot(t));
  const port = await startService(t);
  mkdirSync(`${parent}/first`);
  const whole = await runDaemon({
    ...{ root: `${parent}/first/data`, port, client: 'first', began: Date.now() },
    fault: 'none ',
  });
  const writes = Number(whole.said.find((l) => l.startsWith('writes '))?.split(' ')[1]);
  assert.ok(writes >= 7, `${writes} writes ${whole.errors}`);
  const kept: string[] = [];
  const cases = Array.from({ length: writes }, (_, i) => [`before ${i + 1}`, `after ${i + 1}`])
    .flat()
    .map((point): KillCase => ({
      ...{ name: point, faults: [point], canLook: true },
      left(db) {
        const count = (sql: string): number =>
          Number(db.prepare(`SELECT count(*) AS n FROM ${sql}`).get()?.['n']);
        const there = [
          count("messages WHERE role = 'owner'"),
          count('client_ops'),
          count("runs WHERE state = 'queued'"),
          count("events WHERE type = 'message.created'"),
          count("events WHERE type = 'run.state'"),
        ];
        assert.equal(new Set(there).size, 1, `all or nothing: ${there.join(', ')}`);
        if (there[0] === 1) kept.push(point);
      },
    }));
  // The daemon that starts then sends every message again, and `killAndCheck` finds each one there once, with one run.
  await inLanes(LANES, cases, async (c) => {
    const kills = await killAndCheck(parent, port, c);
    assert.equal(kills, 1, c.name);
  });
  // The last one counted is the moment after the commit.
  assert.deepEqual(kept.sort(), [`after ${writes}`, `before ${writes}`]);
});

test('recovery.receipt_lost', async (t) => {
  for (const canLook of [true, false])
    await t.test(canLook ? 'the service can be asked' : 'it cannot', async (t) => {
      const x = await engineStart(t);
      x.service.canLook = canLook;
      const w = await atWork(x);
      const a = await allowed(x, w);
      let down: Promise<void> | undefined;
      at('after_effect_call', () => (down = x.crash()));
      void x.send(w.ctx, a.id).catch(() => undefined);
      await until('it crashes', () => down !== undefined);
      await down;
      await rest();
      assert.equal(x.state(a.id), canLook ? 'confirmed' : 'unconfirmed');
      await x.clock.advance(60_000);
      await x.crash();
      await x.clock.advance(60_000);
      assert.equal(x.service.done.length, 1);
      // Its run was over before anybody knew, so a card says how it ended.
      assert.deepEqual(
        x.cards('notice').map((c) => c.body['code']),
        [canLook ? 'outcome_done' : 'outcome_unknown'],
      );
    });
});

test('recovery.errand_release', async (t) => {
  for (const canLook of [true, false])
    await t.test(canLook ? 'the site can be asked' : 'it cannot', async (t) => {
      const x = await engineStart(t);
      x.service.canLook = canLook;
      const target = { kind: 'site', origin: 'https://forms.example.com', formDigest: 'form-1' };
      const release = (n: string, text: string) => ({
        ...{ target, binding: 0, text, intentId: `errand:ern_1:${n}` },
        stepId: x.e.newId('stp'),
      });
      const w = await atWork(x);
      const page = await allowed(x, w, release('1', 'page 1'));
      assert.equal((await x.send(w.ctx, page.id)).state, 'confirmed');
      // The second release of the same form is another intent, so the first does not stand in its way.
      const final = await allowed(x, w, release('final', 'the final press'));
      let down: Promise<void> | undefined;
      at('after_effect_call', () => (down = x.crash()));
      void x.send(w.ctx, final.id).catch(() => undefined);
      await until('it crashes', () => down !== undefined);
      await down;
      await x.clock.advance(60_000);
      await rest();
      assert.equal(x.state(final.id), canLook ? 'confirmed' : 'unconfirmed');
      assert.deepEqual(x.service.texts(), ['page 1', 'the final press']);
      if (canLook) return;
      // A later run that wants the same press finds the first one, whatever its page says now.
      const later = await atWork(x);
      const again = await allowed(x, later, release('final', 'the final press, one field changed'));
      await assert.rejects(x.send(later.ctx, again.id), codeIs('duplicate_unresolved'));
      assert.equal(x.service.done.length, 2);
      assert.deepEqual(x.gate.asked.at(-1)?.target, target);
    });
});

test('recovery.local_only', async (t) => {
  const x = await engineStart(t);
  const threads: AtWork[] = [];
  x.service.gate = new Promise(() => undefined);
  // Four runs at a time, each with sends that hang.
  for (let i = 0; i < 4; i++) {
    const w = await atWork(x);
    threads.push(w);
    for (let j = 0; j < 13; j++) {
      const a = await allowed(x, w, {
        text: `text ${i} ${j}`,
        intentId: `msg:${i}-${j}`,
        stepId: `stp_${i}_${j}`,
      });
      void x.send(w.ctx, a.id).catch(() => undefined);
    }
  }
  await until('all are out', () => x.service.done.length === 52);
  x.worker.usual = () => ({ state: 'succeeded' });
  const looks: PromiseWithResolvers<'applied'>[] = [];
  let looking = false;
  x.service.look = () => {
    looking = true;
    const one = Promise.withResolvers<'applied'>();
    looks.push(one);
    return one.promise;
  };
  const during: boolean[] = [];
  aroundReconcile(x, (reconcile) => {
    reconcile();
    during.push(looking);
  });
  await x.crash();
  assert.deepEqual(during, [false], 'the reconciling asked nobody');
  await rest();
  assert.equal(looks.length, 52, 'the look-ups begin in work, side by side');
  const run = x.say(x.thread(), 'Are you there?');
  await rest();
  assert.equal(x.run(run).state, 'succeeded', 'the owner is answered meanwhile');
  const before = x.store.head().seq;

  // The next start is there. What the old one still hears changes nothing.
  const old = looks.splice(0);
  await x.crash();
  await rest();
  const states = (): string[] =>
    x.store
      .readTx((r) => r.prepare('SELECT state FROM actions ORDER BY id').all())
      .map((a) => String(a['state']));
  for (const l of old) l.resolve('applied');
  await rest();
  assert.deepEqual(new Set(states()), new Set(['unconfirmed']));
  assert.ok(x.store.head().seq >= before);
  for (const l of looks) l.resolve('applied');
  await rest();
  assert.deepEqual(new Set(states()), new Set(['confirmed']));
  assert.equal(x.service.done.length, 52);
  assert.ok(allRuns(x).every((r) => r.state !== 'running'));
});
