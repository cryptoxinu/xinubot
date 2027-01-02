import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openPeriods, setClockRight } from '../../src/engine/periods.ts';
import { reconcilePlanTurns } from '../../src/engine/recovery.ts';
import { PlanLeaves, type Work } from '../../src/runtime/plan-leaves.ts';
import { tempStore } from '../support/temp-store.ts';

/** A run row, with the few fields a leave cares about; everything else is a harmless default. */
function run(
  s: ReturnType<typeof tempStore>,
  over: {
    id?: string;
    rootId?: string;
    parentId?: string | null;
    origin?: 'owner' | 'job_fired' | 'other';
    bot?: string;
    automation?: string | null;
    mandate?: string | null;
    link?: 'handoff' | null;
    attended?: boolean;
  } = {},
): string {
  const id = over.id ?? s.newId('run');
  const now = s.clock.now();
  const threadId = s.thread();
  s.store.tx((t) =>
    t
      .prepare(
        `INSERT INTO runs (id, root_id, parent_id, thread_id, bot, space, source, automation, mode, attended, state,
           model, lane, budget_micro, spent_micro, generation, created_at, origin, mandate, link)
         VALUES (?, ?, ?, ?, ?, 'work', 'automation', ?, 'ask', ?, 'running', 'p/m', 'runtime', 0, 0, 0, ?, ?, ?, ?)`,
      )
      .run([
        ...[
          id,
          over.rootId ?? id,
          over.parentId ?? null,
          threadId,
          over.bot ?? 'helper',
          over.automation ?? null,
        ],
        ...[
          over.attended === true ? 1 : 0,
          now,
          over.origin ?? 'owner',
          over.mandate ?? null,
          over.link ?? null,
        ],
      ]),
  );
  return id;
}

const planLeaves = (s: ReturnType<typeof tempStore>): PlanLeaves =>
  new PlanLeaves({ store: () => s.store, clock: s.clock });

const turnsOn = (
  s: ReturnType<typeof tempStore>,
  account: string,
  work: string,
): { state: string; marked: boolean }[] =>
  s.store.readTx((r) =>
    r
      .prepare(
        'SELECT state, marked_at AS m FROM plan_turns WHERE account_id = ? AND work = ? ORDER BY created_at',
      )
      .all([account, work])
      .map((row) => ({ state: String(row['state']), marked: row['m'] !== null })),
  );

test('plan-leaves.named: an owner-origin automation turn under an all-leave reserves', (t) => {
  const s = tempStore(t);
  const pl = planLeaves(s);
  pl.grant({ account: 'acc', work: 'all', turnsPerDay: 20 });
  const id = run(s, { automation: 'morning' });
  const res = pl.reserve({ runId: id, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false });
  assert.ok('turn' in res, 'a turn is reserved');
});

test('plan-leaves.hosted: a copied allowance is inactive on another person’s computer', (t) => {
  const s = tempStore(t);
  const own = planLeaves(s);
  const grant = { account: 'acc', work: 'all', turnsPerDay: 1 };
  own.grant(grant);
  const hosted = new PlanLeaves({ store: () => s.store, clock: s.clock, isHosted: () => true });
  const input = { runId: run(s), stepId: 'stp_1', attempt: 0, account: 'acc', attended: false };
  assert.throws(() => s.store.tx((tx) => hosted.grantIn(tx, grant)), { code: 'unsupported' });
  assert.deepEqual(
    s.store.readTx((r) => hosted.standing(r)),
    [],
  );
  assert.deepEqual(hosted.reserve(input), { refused: 'no_leave' });
  const reserved = own.reserve(input);
  assert.ok('turn' in reserved);
  assert.equal(hosted.waitForPlan({ id: input.runId, attended: false }, ['acc']), null);
  assert.deepEqual(hosted.send(reserved.turn.id, 'acc'), { refused: 'no_leave' });
});

test('plan-leaves.unattended: without a leave an owner-origin unattended turn is refused', (t) => {
  const s = tempStore(t);
  const pl = planLeaves(s);
  const id = run(s, { automation: 'morning' });
  const res = pl.reserve({ runId: id, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false });
  assert.deepEqual(res, { refused: 'no_leave' });
  assert.equal(pl.probe({ id, attended: false }, 'acc'), false);
});

test('plan-leaves.other_origin: a run that the owner did not begin never uses a leave', (t) => {
  const s = tempStore(t);
  const pl = planLeaves(s);
  pl.grant({ account: 'acc', work: 'all', turnsPerDay: 20 });
  for (const origin of ['other', 'job_fired'] as const) {
    const id = run(s, { origin, automation: 'morning' });
    assert.deepEqual(
      pl.reserve({ runId: id, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false }),
      {
        refused: 'foreign_origin',
      },
    );
    assert.equal(pl.probe({ id, attended: false }, 'acc'), false);
  }
});

test('plan-leaves.share: the 21st turn of the day is refused (share used)', (t) => {
  const s = tempStore(t);
  const pl = planLeaves(s);
  pl.grant({ account: 'acc', work: 'all', turnsPerDay: 20 });
  for (let n = 0; n < 20; n++) {
    const id = run(s, { automation: 'morning' });
    const res = pl.reserve({ runId: id, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false });
    assert.ok('turn' in res);
    if ('turn' in res) pl.settle(res.turn.id);
  }
  const id = run(s, { automation: 'morning' });
  assert.deepEqual(pl.reserve({ runId: id, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false }), {
    refused: 'share_used',
  });
});

test('plan-leaves.last_turn: two runs that ask at once for the last turn, one gets it', (t) => {
  const s = tempStore(t);
  const pl = planLeaves(s);
  pl.grant({ account: 'acc', work: 'all', turnsPerDay: 1 });
  const a = run(s, { automation: 'morning' });
  const b = run(s, { automation: 'morning' });
  const ra = pl.reserve({ runId: a, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false });
  const rb = pl.reserve({ runId: b, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false });
  assert.ok('turn' in ra && 'refused' in rb && rb.refused === 'waits', 'one reserved, one refused');
  pl.settle(ra.turn.id);
  assert.deepEqual(pl.reserve({ runId: b, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false }), {
    refused: 'share_used',
  });
});

test('plan-leaves.one_at_a_time: a sign-in has one turn from its reservation on, for who reserves and for who sends', (t) => {
  const s = tempStore(t);
  const pl = planLeaves(s);
  for (const account of ['acc', 'second']) pl.grant({ account, work: 'all', turnsPerDay: 20 });
  const [a, b] = [run(s, { automation: 'morning' }), run(s, { automation: 'evening' })];
  const ask = (runId: string, account = 'acc') =>
    pl.reserve({ runId, stepId: 'stp_1', attempt: 0, account, attended: false });
  const first = ask(a);
  assert.ok('turn' in first);
  assert.deepEqual(ask(b), { refused: 'waits' }, 'the first has not sent anything yet');
  assert.ok('turn' in ask(run(s, { automation: 'noon' }), 'second'), 'another sign-in is free');
  assert.equal(pl.ownerBusy('acc', b), true, 'who waits for it asks the same');
  assert.deepEqual(pl.send(first.turn.id, 'acc'), { ok: true });
  assert.deepEqual(ask(b), { refused: 'waits' });
  pl.settle(first.turn.id);
  const next = ask(b);
  assert.ok('turn' in next);
  // However two came to hold one each, neither goes out beside the other.
  s.store.tx((tx) =>
    tx.prepare("UPDATE plan_turns SET state = 'held', marked_at = NULL WHERE id = ?").run([first.turn.id]),
  );
  assert.deepEqual(pl.send(next.turn.id, 'acc'), { refused: 'waits' });
  pl.release(first.turn.id);
  assert.deepEqual(pl.send(next.turn.id, 'acc'), { ok: true });
});

test('plan-leaves.checked_again: the same identity, checked again, takes no second turn', (t) => {
  const s = tempStore(t);
  const pl = planLeaves(s);
  pl.grant({ account: 'acc', work: 'all', turnsPerDay: 20 });
  const id = run(s, { automation: 'morning' });
  const first = pl.reserve({ runId: id, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false });
  const again = pl.reserve({ runId: id, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false });
  assert.ok('turn' in first && 'turn' in again && first.turn.id === again.turn.id, 'same reservation');
  assert.equal(turnsOn(s, 'acc', 'all').length, 1, 'one turn only');
});

test('plan-leaves.revoked_before_send: a leave taken back while the prompt is readied sends nothing', (t) => {
  const s = tempStore(t);
  const pl = planLeaves(s);
  pl.grant({ account: 'acc', work: 'all', turnsPerDay: 20 });
  const id = run(s, { automation: 'morning' });
  const res = pl.reserve({ runId: id, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false });
  assert.ok('turn' in res);
  if (!('turn' in res)) return;
  pl.end('acc', 'owner');
  assert.deepEqual(pl.send(res.turn.id, 'acc'), { refused: 'no_leave' });
  assert.deepEqual(
    turnsOn(s, 'acc', 'all'),
    [{ state: 'released', marked: false }],
    'the turn is given back',
  );
});

test('plan-leaves.account_replaced: the sign-in is another account by the mark, nothing is sent', (t) => {
  const s = tempStore(t);
  const pl = planLeaves(s);
  pl.grant({ account: 'acc', work: 'all', turnsPerDay: 20 });
  const id = run(s, { automation: 'morning' });
  const res = pl.reserve({ runId: id, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false });
  assert.ok('turn' in res);
  if (!('turn' in res)) return;
  assert.deepEqual(pl.send(res.turn.id, 'other-account'), { refused: 'account_changed' });
  assert.equal(turnsOn(s, 'acc', 'all')[0]?.state, 'released');
});

test('plan-leaves.send_binds_revision: a leave re-signed while the prompt is readied does not carry the turn', (t) => {
  const s = tempStore(t);
  const pl = planLeaves(s);
  pl.grant({ account: 'acc', work: 'all', turnsPerDay: 20 });
  const id = run(s, { automation: 'morning' });
  const res = pl.reserve({ runId: id, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false });
  assert.ok('turn' in res);
  if (!('turn' in res)) return;
  // The owner revokes the reserved leave and signs a fresh one of the same scope before the mark.
  pl.end('acc', 'owner');
  pl.grant({ account: 'acc', work: 'all', turnsPerDay: 20 });
  // The mark binds to the leave it reserved against (now ended), never the replacement: nothing is sent, the turn returns.
  assert.deepEqual(pl.send(res.turn.id, 'acc'), { refused: 'no_leave' });
  assert.equal(turnsOn(s, 'acc', 'all')[0]?.state, 'released', 'the turn is given back');
});

test('plan-leaves.send_narrowed: a narrower leave added before the mark undercuts a broad reservation', (t) => {
  const s = tempStore(t);
  const pl = planLeaves(s);
  pl.grant({ account: 'acc', work: 'all', turnsPerDay: 20 });
  const id = run(s, { bot: 'helper', automation: 'morning' });
  const res = pl.reserve({ runId: id, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false });
  assert.ok('turn' in res && res.turn.work === 'all');
  if (!('turn' in res)) return;
  // A narrower leave for exactly this automation now governs (point 7); the broad reservation no longer is the narrowest.
  pl.grant({ account: 'acc', work: 'helper/morning', turnsPerDay: 5 });
  assert.deepEqual(pl.send(res.turn.id, 'acc'), { refused: 'no_leave' });
  assert.equal(turnsOn(s, 'acc', 'all')[0]?.state, 'released');
});

test('plan-leaves.send_missing_ancestor: a run whose root is gone by the mark sends nothing (fail closed)', (t) => {
  const s = tempStore(t);
  const pl = planLeaves(s);
  pl.grant({ account: 'acc', work: 'all', turnsPerDay: 20 });
  const id = run(s, { automation: 'morning' });
  const res = pl.reserve({ runId: id, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false });
  assert.ok('turn' in res);
  if (!('turn' in res)) return;
  s.store.tx((tx) => tx.prepare('DELETE FROM runs WHERE id = ?').run([id]));
  assert.deepEqual(pl.send(res.turn.id, 'acc'), { refused: 'foreign_origin' });
  assert.equal(turnsOn(s, 'acc', 'all')[0]?.state, 'released');
});

test('plan-leaves.send_once: the mark is the one transition; a second call sends nothing more', (t) => {
  const s = tempStore(t);
  const pl = planLeaves(s);
  pl.grant({ account: 'acc', work: 'all', turnsPerDay: 20 });
  const id = run(s, { automation: 'morning' });
  const res = pl.reserve({ runId: id, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false });
  assert.ok('turn' in res);
  if (!('turn' in res)) return;
  assert.deepEqual(pl.send(res.turn.id, 'acc'), { ok: true });
  // A marked turn grants no fresh send, and a release cannot take back a prompt already on its way (point 9).
  assert.deepEqual(pl.send(res.turn.id, 'acc'), { refused: 'already' });
  pl.release(res.turn.id);
  assert.deepEqual(turnsOn(s, 'acc', 'all'), [{ state: 'held', marked: true }], 'still the one sent turn');
});

test('plan-leaves.goes_on: what follows the first request is asked about anew, and a no gives no turn back', (t) => {
  const s = tempStore(t);
  const pl = planLeaves(s);
  pl.grant({ account: 'acc', work: 'all', turnsPerDay: 20 });
  const id = run(s, { automation: 'morning' });
  const res = pl.reserve({ runId: id, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false });
  assert.ok('turn' in res);
  assert.deepEqual(pl.goesOn(res.turn.id, 'acc'), { refused: 'already' }, 'it stands in for no mark');
  assert.deepEqual(turnsOn(s, 'acc', 'all'), [{ state: 'held', marked: false }]);
  assert.deepEqual(pl.send(res.turn.id, 'acc'), { ok: true });
  assert.deepEqual(pl.goesOn(res.turn.id, 'acc'), { ok: true });
  pl.end('acc', 'owner');
  assert.deepEqual(pl.goesOn(res.turn.id, 'acc'), { refused: 'no_leave' });
  assert.deepEqual(turnsOn(s, 'acc', 'all'), [{ state: 'held', marked: true }], 'the turn is not given back');
  pl.settle(res.turn.id);
  assert.deepEqual(pl.goesOn(res.turn.id, 'acc'), { refused: 'already' });
});

test('plan-leaves.reserve_used: the identity of a sent turn grants no second reservation', (t) => {
  const s = tempStore(t);
  const pl = planLeaves(s);
  pl.grant({ account: 'acc', work: 'all', turnsPerDay: 20 });
  const id = run(s, { automation: 'morning' });
  const res = pl.reserve({ runId: id, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false });
  assert.ok('turn' in res);
  if (!('turn' in res)) return;
  assert.deepEqual(pl.send(res.turn.id, 'acc'), { ok: true });
  pl.settle(res.turn.id);
  assert.deepEqual(pl.reserve({ runId: id, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false }), {
    refused: 'already',
  });
});

test('plan-leaves.midnight: a turn reserved before midnight and sent after counts in the day before', (t) => {
  const s = tempStore(t);
  const pl = planLeaves(s);
  pl.grant({ account: 'acc', work: 'all', turnsPerDay: 20 });
  const id = run(s, { automation: 'morning' });
  const res = pl.reserve({ runId: id, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false });
  assert.ok('turn' in res);
  if (!('turn' in res)) return;
  const dayBefore = s.store.readTx((r) =>
    String(r.prepare('SELECT day FROM plan_turns WHERE id = ?').get([res.turn.id])?.['day']),
  );
  s.clock.set(26 * 60 * 60_000);
  assert.deepEqual(pl.send(res.turn.id, 'acc'), { ok: true });
  pl.settle(res.turn.id);
  const stored = s.store.readTx((r) =>
    String(r.prepare('SELECT day FROM plan_turns WHERE id = ?').get([res.turn.id])?.['day']),
  );
  assert.equal(stored, dayBefore, 'the turn stays in the day of its reservation');
});

test('plan-leaves.two_leaves: the narrowest that fits counts, a used-up narrow one is not topped up', (t) => {
  const s = tempStore(t);
  const pl = planLeaves(s);
  pl.grant({ account: 'acc', work: 'helper/morning', turnsPerDay: 1 });
  pl.grant({ account: 'acc', work: 'all', turnsPerDay: 20 });
  const first = run(s, { bot: 'helper', automation: 'morning' });
  const r1 = pl.reserve({ runId: first, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false });
  assert.ok('turn' in r1 && r1.turn.work === 'helper/morning', 'the automation leave counts');
  if ('turn' in r1) pl.settle(r1.turn.id);
  // The narrow leave is used up; the wider all-leave does NOT step in for this automation.
  const second = run(s, { bot: 'helper', automation: 'morning' });
  assert.deepEqual(
    pl.reserve({ runId: second, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false }),
    {
      refused: 'share_used',
    },
  );
  // A different automation, with no narrow leave of its own, draws on the all-leave.
  const other = run(s, { bot: 'helper', automation: 'evening' });
  const ro = pl.reserve({ runId: other, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false });
  assert.ok('turn' in ro && ro.turn.work === 'all', 'another automation falls to the all-leave');
});

test('plan-leaves.same_day_new_leave: a new leave of the same work goes on with what the day used', (t) => {
  const s = tempStore(t);
  const pl = planLeaves(s);
  pl.grant({ account: 'acc', work: 'all', turnsPerDay: 2 });
  const a = run(s, { automation: 'morning' });
  const r1 = pl.reserve({ runId: a, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false });
  if ('turn' in r1) pl.settle(r1.turn.id);
  pl.end('acc', 'owner');
  pl.grant({ account: 'acc', work: 'all', turnsPerDay: 2 });
  // One used already today; the new leave has one left, not two.
  const b = run(s, { automation: 'morning' });
  const r2 = pl.reserve({ runId: b, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false });
  assert.ok('turn' in r2);
  if ('turn' in r2) pl.settle(r2.turn.id);
  const c = run(s, { automation: 'morning' });
  assert.deepEqual(pl.reserve({ runId: c, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false }), {
    refused: 'share_used',
  });
});

test('plan-leaves.mandate_ends: a leave that hangs on a mandate ends with it', (t) => {
  const s = tempStore(t);
  const pl = planLeaves(s);
  pl.grant({ account: 'acc', work: 'all', turnsPerDay: 20, mandateId: 'mnd_1' });
  const id = run(s, { automation: 'morning', mandate: 'mnd_1' });
  const had = pl.reserve({ runId: id, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false });
  assert.ok('turn' in had);
  pl.settle(had.turn.id);
  s.store.tx((tx) => pl.endForMandate(tx, 'mnd_1'));
  const next = run(s, { automation: 'morning', mandate: 'mnd_1' });
  assert.deepEqual(
    pl.reserve({ runId: next, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false }),
    {
      refused: 'no_leave',
    },
  );
});

test('plan-leaves.restart: the start sweep uses a marked turn, gives a bare one back, and names the crash', (t) => {
  const s = tempStore(t);
  const pl = planLeaves(s);
  for (const account of ['acc', 'second']) pl.grant({ account, work: 'all', turnsPerDay: 20 });
  const marked = run(s, { automation: 'morning' });
  const rm = pl.reserve({ runId: marked, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false });
  assert.ok('turn' in rm);
  // A second run holds a turn on another sign-in, as one has a turn at a time. Then the first is sent and the daemon dies.
  const bare = run(s, { automation: 'morning' });
  const rb = pl.reserve({ runId: bare, stepId: 'stp_1', attempt: 0, account: 'second', attended: false });
  assert.ok('turn' in rb);
  if ('turn' in rm) assert.deepEqual(pl.send(rm.turn.id, 'acc'), { ok: true });
  // The engine's one start sweep, from the stored mark alone (R-637 points 2, 9).
  const crashed = s.store.tx((tx) => reconcilePlanTurns(tx));
  const states = ['acc', 'second'].map((account) => turnsOn(s, account, 'all').map((x) => x.state));
  assert.deepEqual(states, [['used'], ['released']], 'the marked one is used, the bare one given back');
  assert.deepEqual(crashed, [marked], 'the marked-but-unanswered run is named for a Try again');
});

test('plan-leaves.handed_on: a hand-off draws on the leave of the automation that began it', (t) => {
  const s = tempStore(t);
  const pl = planLeaves(s);
  pl.grant({ account: 'acc', work: 'helper/morning', turnsPerDay: 20 });
  const starter = run(s, { bot: 'helper', automation: 'morning' });
  // Another bot the first handed the work to: a new root, link handoff, parent the starter.
  const handed = run(s, {
    bot: 'other',
    automation: null,
    link: 'handoff',
    parentId: starter,
    origin: 'owner',
  });
  const res = pl.reserve({ runId: handed, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false });
  assert.ok(
    'turn' in res && res.turn.work === 'helper/morning',
    'the hand-off draws on the starter automation leave',
  );
});

test('plan-leaves.clock_right: a turn on a day that never came moves onto the day that counts now', (t) => {
  const s = tempStore(t);
  const pl = planLeaves(s);
  const leaveId = pl.grant({ account: 'acc', work: 'all', turnsPerDay: 20 });
  const now = s.clock.now();
  const future = now + 3 * 24 * 60 * 60_000; // the clock was once trusted three days ahead, so `now` is a set-back
  s.store.tx((tx) => {
    tx.prepare(
      "INSERT INTO meta (key, value, created_at) VALUES ('trusted_time', ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    ).run([String(future), future]);
    tx.prepare(
      `INSERT INTO plan_turns (id, leave_id, account_id, work, day, run_id, root_id, step_id, attempt, state, created_at)
       VALUES ('plt_future', ?, 'acc', 'all', '2099-01-01', 'run_x', 'run_x', 'stp_1', 0, 'used', ?)`,
    ).run([leaveId, future]);
  });
  s.store.tx((tx) => setClockRight(tx, now));
  const row = s.store.readTx((r) =>
    r.prepare('SELECT day, created_at AS at FROM plan_turns WHERE id = ?').get(['plt_future']),
  );
  assert.notEqual(String(row?.['day']), '2099-01-01', 'no longer sits on the day the correction took away');
  assert.equal(Number(row?.['at']), now, 're-dated to the moment the clock was set right');
});

test('plan-leaves.idle: no reservation is written for an idle look (still day stays at 0)', (t) => {
  const s = tempStore(t);
  const pl = planLeaves(s);
  pl.grant({ account: 'acc', work: 'all', turnsPerDay: 20 });
  const id = run(s, { automation: 'morning' });
  assert.equal(pl.probe({ id, attended: false }, 'acc'), true);
  assert.equal(turnsOn(s, 'acc', 'all').length, 0, 'look writes nothing');
});

test('plan-leaves.sheet: work that has no run yet is covered by its narrowest leave, whatever today has used', (t) => {
  const s = tempStore(t);
  const pl = planLeaves(s);
  const work: Work = { bot: 'helper', automation: 'morning', mandate: null };
  const covers = (o: Partial<Work> = {}, account = 'acc'): boolean =>
    s.store.readTx((r) => pl.coversWork(r, { ...work, ...o }, account));
  assert.equal(covers(), false, 'nobody has signed one');
  pl.grant({ account: 'acc', work: 'helper/morning', turnsPerDay: 1 });
  assert.deepEqual([covers(), covers({ automation: 'evening' }), covers({}, 'other')], [true, false, false]);
  const id = run(s, { automation: 'morning' });
  assert.ok(
    'turn' in pl.reserve({ runId: id, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false }),
  );
  assert.equal(covers(), true, 'its share of tomorrow is there');
  pl.grant({ account: 'acc', work: 'mandate:m', mandateId: 'm', turnsPerDay: 1 });
  assert.deepEqual(
    [covers({ automation: 'evening', mandate: 'm' }), covers({ automation: 'evening' })],
    [true, false],
  );
  pl.end('acc', 'owner');
  assert.equal(covers(), false, 'they took it back');
});

test('plan-leaves.priority: an owner arriving between reservation and send takes precedence', (t) => {
  const s = tempStore(t);
  let queued = false;
  const pl = new PlanLeaves({ store: () => s.store, clock: s.clock, queuedBusy: () => queued });
  pl.grant({ account: 'acc', work: 'all', turnsPerDay: 5 });
  const held = pl.reserve({ runId: run(s), stepId: 'stp_1', attempt: 0, account: 'acc', attended: false });
  assert.ok('turn' in held);
  queued = true;
  assert.deepEqual(pl.send(held.turn.id, 'acc'), { refused: 'waits' });
  queued = false;
  const owner = run(s, { attended: true });
  s.store.tx((tx) => tx.prepare("UPDATE runs SET plan_account = 'acc' WHERE id = ?").run([owner]));
  assert.deepEqual(pl.send(held.turn.id, 'acc'), { refused: 'waits' });
  assert.deepEqual(turnsOn(s, 'acc', 'all'), [{ state: 'held', marked: false }]);
});

test('plan-leaves.across: a narrow share only shadows a wider one on the same sign-in', (t) => {
  const s = tempStore(t);
  const pl = planLeaves(s);
  const work = { id: run(s, { automation: 'shop' }), attended: false };
  pl.grant({ account: 'first', work: 'helper/shop', turnsPerDay: 1 });
  pl.grant({ account: 'first', work: 'all', turnsPerDay: 5 });
  const held = pl.reserve({ runId: work.id, stepId: 'stp_1', attempt: 0, account: 'first', attended: false });
  assert.ok('turn' in held);
  assert.equal(pl.probe(work), false);
  pl.grant({ account: 'second', work: 'all', turnsPerDay: 5 });
  assert.equal(pl.probe(work), true);
  assert.equal(pl.probe(work, 'first'), false);
});

test('plan-leaves.clock: a day in doubt does not claim its turns were spent', (t) => {
  const s = tempStore(t);
  const pl = planLeaves(s);
  const id = run(s);
  pl.grant({ account: 'acc', work: 'all', turnsPerDay: 5 });
  s.store.tx((tx) => {
    openPeriods(tx, s.clock.now());
    tx.prepare("UPDATE periods SET unsure = 2 WHERE kind = 'day'").run();
  });
  assert.ok(pl.waitForPlan({ id, attended: false }, ['acc']));
  const message = s.store.readTx((r) =>
    r
      .prepare(
        "SELECT json_extract(body,'$.text') AS text FROM cards WHERE json_extract(body,'$.code') = 'plan_share_used:acc'",
      )
      .get(),
  );
  assert.match(String(message?.['text']), /clock/);
  assert.doesNotMatch(String(message?.['text']), /used its turns/);
});

test('plan-leaves.would_wait: to ask whether a run would wait begins no wait and tells nobody', (t) => {
  const s = tempStore(t);
  const pl = planLeaves(s);
  const asks = { id: run(s, { automation: 'morning' }), attended: false };
  const left = (): number =>
    s.store.readTx((r) =>
      Number(
        r.prepare('SELECT (SELECT count(*) FROM plan_waits) + (SELECT count(*) FROM cards) AS n').get()?.[
          'n'
        ],
      ),
    );
  assert.equal(pl.wouldWait(asks, ['acc']), false, 'no leave covers it');
  pl.grant({ account: 'acc', work: 'all', turnsPerDay: 1 });
  assert.equal(pl.wouldWait(asks, ['acc']), false, 'a turn is left');
  const turn = { runId: asks.id, stepId: 'stp_1', attempt: 0, account: 'acc', attended: false };
  assert.ok('turn' in pl.reserve(turn));
  assert.equal(pl.wouldWait(asks, ['acc']), true);
  assert.equal(left(), 0);
  assert.ok(pl.waitForPlan(asks, ['acc']));
  assert.equal(left(), 2, 'the wait itself is written, and the owner is told');
});

test('plan-leaves.today_share: four of twenty and a smaller allowance before send', (t) => {
  const s = tempStore(t);
  const pl = planLeaves(s);
  pl.grant({ account: 'acc', work: 'all', turnsPerDay: 20 });
  const reserve = (n: number) =>
    pl.reserve({ runId: run(s), stepId: 'today:' + String(n), attempt: 0, account: 'acc', attended: false });
  for (let i = 0; i < 4; i++) {
    const hold = reserve(i);
    assert.ok('turn' in hold);
    assert.deepEqual(pl.send(hold.turn.id, 'acc'), { ok: true });
    pl.settle(hold.turn.id);
  }
  assert.ok('refused' in reserve(4));
  pl.grant({ account: 'acc', work: 'all', turnsPerDay: 25 });
  const last = reserve(5);
  assert.ok('turn' in last);
  s.store.tx((tx) => pl.narrowIn(tx, { account: 'acc', work: 'all', turnsPerDay: 20 }));
  assert.deepEqual(pl.send(last.turn.id, 'acc'), { refused: 'waits' });
});
