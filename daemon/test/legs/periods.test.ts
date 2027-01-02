import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { NoticeCard } from '@xinu/proto';
import { leftToday } from '../../src/engine/budget.ts';
import { periodsNow } from '../../src/engine/periods.ts';
import { ALL, kept } from '../../src/engine/usage.ts';
import { gather } from '../../src/model-control/automatic-facts.ts';
import type { FactsParts } from '../../src/model-control/automatic-facts.ts';
import { readBounds, todayOf } from '../../src/model-control/bounds.ts';
import { useView } from '../../src/model-control/usage.ts';
import type { ModelControl } from '../../src/models/types.ts';
import { openDatabase } from '../../src/store/driver-node-sqlite.ts';
import { migrate, shippedMigrations } from '../../src/store/migrate.ts';
import { type AtWork, atWork, phone, queueRun, rest } from '../support/engine-start.ts';
import { DOLLAR, HOUR, type LegsTest, legsLab, legsOfRun } from '../support/legs-lab.ts';
import { DEVICE } from '../support/temp-store.ts';

// To which day the money of a leg belongs, and when it is let go and taken again (L87, rules 4 and 15). A day in these
// tests ends sixteen hours after they begin.

const TO_EVENING = 12 * HOUR;
const TO_MIDNIGHT = 4 * HOUR;

/** What all legs keep in the day of now. */
const keeps = (x: LegsTest): number =>
  x.store.readTx((r) => kept(r, { ...ALL, period: periodsNow(r, x.clock.now()).day }));
const asks = (w: AtWork, dollars: number) =>
  w.ctx.budget.reserve({
    ...{ runId: w.run.id, stepId: 'more', attempt: 1, priceVersion: 1 },
    amountMicro: dollars * DOLLAR,
  });
/** A request that is out: nobody knows yet what it will cost. */
function out(w: AtWork, dollars: number): string {
  const got = asks(w, dollars);
  assert.ok(got.ok, JSON.stringify(got));
  return got.id;
}
const costs = (w: AtWork, id: string, dollars: number): void =>
  w.ctx.budget.settle(id, {
    ...{ provider: 'p', model: 'm', input: 1, cachedRead: 0, cacheWrite: 0, output: 1, units: {} },
    ...{ requestBytes: 4, costMicro: dollars * DOLLAR, estimated: false },
  });
/** The first leg, of so many dollars, and the next one is open. */
async function inSecond(x: LegsTest, dollars = 1): Promise<AtWork> {
  const w = await atWork(x);
  assert.equal(x.leg(w.ctx, { micro: dollars * DOLLAR }), null);
  assert.equal(x.run(w.run.id).leg, 2);
  return w;
}
/**
 * The same, and time went by between the request of the first leg, the start of the second one, and the request in that. The
 * state before 0113 did not write down whose a request is, so only its time says so.
 */
async function longAgo(x: LegsTest): Promise<AtWork> {
  const w = await atWork(x);
  x.spend(w.ctx, DOLLAR);
  x.clock.set(1000);
  x.toEnd(w.ctx);
  x.write(w.ctx);
  assert.equal(
    legsOfRun(w.ctx).next(() => undefined),
    null,
  );
  x.clock.set(1000);
  x.spend(w.ctx, 0.25 * DOLLAR);
  return w;
}
const stands = (x: LegsTest, id: string): unknown[] => {
  const { state, needs, waitRef, leg } = x.run(id);
  return [state, needs, waitRef, leg];
};
const WAITS = ['needs_owner', 'limit', 'budget', 2];
const day = (x: LegsTest) => {
  const found = x.e.budget.report().limits.find((l) => l.limit === 'day');
  assert.ok(found !== undefined);
  return found;
};
const cardOf = (x: LegsTest, id: string): NoticeCard => {
  const open = x.holds(id).filter((c) => c.state === 'open');
  assert.equal(open.length, 1, 'one card waits');
  return open[0]?.body as unknown as NoticeCard;
};

const hands = { state: 'needs_owner', needs: 'owner_takeover', ref: 'x', until: null } as const;
const givesBack = (x: LegsTest, id: string) => (): void => x.tx((tx) => x.e.signals.handedBack(tx, id));

/** The columns of these tables, and all indexes and triggers. */
const shapeOf = (db: Pick<DatabaseSync, 'prepare'>): unknown[] => [
  ...['run_legs', 'reservations', 'runs', 'policy_items'].map((table) =>
    db
      .prepare(`PRAGMA table_xinfo(${table})`)
      .all()
      .map((c) => [c['name'], c['type'], c['notnull']]),
  ),
  db.prepare("SELECT name FROM sqlite_schema WHERE type IN ('index', 'trigger') ORDER BY name").all(),
];
/** The daemon ends without a word, and its database is as the state before these migrations has left it. */
function before(x: LegsTest, versions: readonly number[], back: string): void {
  const file = x.dir.database;
  const earlier = shippedMigrations().filter((m) => !versions.includes(m.version));
  x.e.stopping = true;
  x.e.queue.close();
  x.e.wakes.close();
  x.f.abandon();
  const db = new DatabaseSync(file);
  const guard = db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'meta_no_delete'").get()?.['sql'];
  db.exec(`DROP TRIGGER meta_no_delete; ${back}
    ALTER TABLE runs DROP COLUMN limit_seq; ALTER TABLE policy_items DROP COLUMN seq;
    DELETE FROM meta WHERE key IN (${versions.map((v) => `'migration:${v}'`).join()});
    UPDATE meta SET value = '${Math.max(...earlier.map((m) => m.version))}' WHERE key = 'schema_version';
    ${String(guard)}`);
  const old = openDatabase(':memory:', { waitMs: 0 });
  migrate(old, earlier, 0);
  assert.deepEqual(shapeOf(db), shapeOf(old as unknown as DatabaseSync));
  old.close();
  db.close();
}

const before0097 = (x: LegsTest): void =>
  before(
    x,
    [97, 113, 139],
    `DROP INDEX run_legs_open; DROP INDEX usage_of_reservation;
     ALTER TABLE run_legs DROP COLUMN reserved_from; ALTER TABLE reservations DROP COLUMN leg;`,
  );
/** There each open leg had an amount, also one that waited and whose money counted for nobody: its run said so. */
const before0139 = (x: LegsTest): void => {
  const began = x.store.readTx((r) => periodsNow(r, x.clock.now()).day.from);
  before(
    x,
    [139],
    `ALTER TABLE run_legs DROP COLUMN reserved_from; ALTER TABLE run_legs ADD COLUMN reserved_micro INTEGER CHECK (reserved_micro >= 0);
     ALTER TABLE run_legs ADD COLUMN reserved_from INTEGER;
     UPDATE run_legs SET reserved_micro = 1000000, reserved_from = ${began} WHERE ended_at IS NULL AND leg > 1;`,
  );
};

test('legs.upgrade: from 0113 on, those keep their money that had it, and nobody else', async (t) => {
  const x = await legsLab(t, { stepLimit: 3 });
  const [works, waits, lent, short] = [
    await inSecond(x),
    await inSecond(x),
    await inSecond(x),
    await inSecond(x),
  ];
  x.spend(works.ctx, 0.25 * DOLLAR);
  // One waits for a model, the owner has the computer of another, and one waits for money.
  await waits.end({
    state: 'needs_owner',
    needs: 'limit',
    ref: 'provider',
    until: x.clock.now() + 20 * HOUR,
  });
  await lent.end(hands);
  x.limit(`run:${short.run.id}`, 1.5);
  assert.equal(asks(short, 1).ok, false);
  await short.end({ state: 'out_of_budget', limit: 'run' });
  const kept = keeps(x);
  assert.equal(kept, 1.75 * DOLLAR);

  before0139(x);
  const again = await atWork(x, () => x.start());
  assert.equal(again.run.id, works.run.id);
  assert.equal(keeps(x), kept);
  assert.deepEqual(
    [waits, lent, short].map((w) => x.run(w.run.id).state),
    ['needs_owner', 'needs_owner', 'needs_owner'],
  );
  // The one whose computer comes back takes its money again.
  await atWork(x, givesBack(x, lent.run.id));
  assert.equal(keeps(x), kept + DOLLAR);
});

test('legs.upgrade: a limit that was signed before 0139 is newer than what was said before it', async (t) => {
  const x = await legsLab(t, { stepLimit: 3 });
  x.limit('run', 4);
  const w = await atWork(x, () => x.say(x.thread(), 'Sort the archive. Take up to 2 dollars.'));
  x.limit(`run:${w.run.id}`, 9);
  before0139(x);
  const again = await atWork(x, () => x.start());
  assert.equal(again.run.id, w.run.id);
  const no = asks(again, 50);
  assert.ok(!no.ok);
  assert.deepEqual([no.limit, no.ceiling], ['run', 9 * DOLLAR]);
});

test('legs.upgrade: a leg from before there were reservations gets one as a start takes the run up', async (t) => {
  await t.test('with room it keeps the rest of what the dearest leg has cost', async (t) => {
    const x = await legsLab(t, { stepLimit: 3 });
    x.limit('day', 3.5);
    const a = await longAgo(x);
    before0097(x);
    const again = await atWork(x, () => x.start());
    assert.deepEqual([again.run.id, again.run.leg, keeps(x)], [a.run.id, 2, 0.75 * DOLLAR]);
    x.spend(again.ctx, 0.25 * DOLLAR);
    assert.equal(keeps(x), 0.5 * DOLLAR);
    assert.equal(day(x).leftMicro, 1.5 * DOLLAR);
  });
  await t.test(
    'without room it waits for money, does nothing meanwhile, and goes on by itself',
    async (t) => {
      const x = await legsLab(t, { stepLimit: 3 });
      x.limit('day', 3);
      const a = await longAgo(x);
      x.limit('day', 1.5);
      before0097(x);
      const seen = x.worker.seen.length;
      await x.start();
      assert.deepEqual(stands(x, a.run.id), WAITS);
      assert.equal(x.worker.seen.length, seen, 'its worker has not begun');
      assert.equal(keeps(x), 0);
      assert.equal(cardOf(x, a.run.id).raise?.limit, 'day');
      const again = await atWork(x, () => x.clock.advance(TO_EVENING + TO_MIDNIGHT));
      assert.deepEqual([again.run.id, x.run(a.run.id).leg, keeps(x)], [a.run.id, 2, 0.75 * DOLLAR]);
    },
  );
});

test('legs.period: over midnight a leg keeps its money anew, and an open request ends in the day it began', async (t) => {
  const x = await legsLab(t, { stepLimit: 3 });
  await x.clock.advance(TO_EVENING);
  x.limit('day', 2);
  const a = await inSecond(x);
  const open = out(a, 0.6);
  assert.deepEqual([keeps(x), day(x).leftMicro], [0.4 * DOLLAR, 0]);

  await x.clock.advance(TO_MIDNIGHT);
  // Before anybody has asked for anything in the new day. The open request is no part of it.
  assert.deepEqual([keeps(x), day(x).heldMicro, day(x).leftMicro], [DOLLAR, DOLLAR, DOLLAR]);
  const b = await atWork(x);
  const no = asks(b, 1.1);
  assert.ok(!no.ok && no.limit === 'day');
  assert.equal(no.spent, DOLLAR);
  const other = out(b, 1);
  assert.equal(day(x).leftMicro, 0);

  // Its bill is smaller than what was held for it, and gives the leg nothing more in this day: it has cost that much.
  costs(a, open, 0.1);
  assert.deepEqual(
    [keeps(x), day(x).spentMicro, day(x).leftMicro],
    [0.9 * DOLLAR, 0, 2 * DOLLAR - 1.9 * DOLLAR],
  );
  const [yesterday, today] = x.e.budget.report().byDay.slice(-2);
  assert.deepEqual([yesterday?.costMicro, today?.costMicro], [1.1 * DOLLAR, 0]);
  costs(b, other, 1);
  x.spend(a.ctx, DOLLAR);
  assert.deepEqual([keeps(x), day(x).spentMicro, day(x).leftMicro], [0, 2 * DOLLAR, 0]);
});

test('legs.period: a leg that finds no room in the new day waits with its next request, and goes on by itself', async (t) => {
  const x = await legsLab(t, { stepLimit: 3 });
  await x.clock.advance(TO_EVENING);
  x.limit('day', 4);
  const a = await inSecond(x);
  const b = await inSecond(x);
  assert.equal(keeps(x), 2 * DOLLAR);
  x.limit('day', 1.5);
  await x.clock.advance(TO_MIDNIGHT);
  assert.equal(keeps(x), DOLLAR, 'the one that began its leg first');
  // The amount alone would find room. The leg does not.
  const no = asks(b, 0.2);
  assert.ok(!no.ok && no.limit === 'day');
  await b.end({ state: 'out_of_budget', limit: no.limit });
  assert.deepEqual(stands(x, b.run.id), WAITS);
  x.spend(a.ctx, 0.25 * DOLLAR);
  let ended: Promise<unknown> = Promise.resolve();
  const again = await atWork(x, () => (ended = a.end()));
  await ended;
  assert.deepEqual([again.run.id, keeps(x), day(x).leftMicro], [b.run.id, DOLLAR, 0.25 * DOLLAR]);
});

test('legs.period: what a child of an earlier leg has cost in the end is what that leg has cost', async (t) => {
  const x = await legsLab(t, { stepLimit: 3 });
  x.limit('day', 3);
  const a = await atWork(x);
  const child = await atWork(x, () =>
    queueRun(x, { thread: x.thread(), parent: a.run.id, source: 'bot', attended: true }),
  );
  const open = out(child, 0.6);
  assert.equal(x.leg(a.ctx, { micro: 0.4 * DOLLAR }), null);
  assert.deepEqual([x.legs(a.run.id)[0]?.spentMicro, keeps(x)], [DOLLAR, DOLLAR]);
  assert.equal(day(x).leftMicro, DOLLAR);
  costs(child, open, 0.1);
  assert.deepEqual([keeps(x), day(x).leftMicro], [0.5 * DOLLAR, 2 * DOLLAR]);
  // What the child asks for now is part of this leg, and so is its bill.
  const next = out(child, 0.4);
  assert.equal(keeps(x), 0.1 * DOLLAR);
  costs(child, next, 0.2);
  assert.equal(keeps(x), 0.3 * DOLLAR);
  x.spend(a.ctx, 0.1 * DOLLAR);
  assert.equal(keeps(x), 0.2 * DOLLAR);
  await child.end();
  x.toEnd(a.ctx);
  assert.deepEqual(
    x.legs(a.run.id).map((l) => l.spentMicro),
    [0.5 * DOLLAR, 0.3 * DOLLAR],
  );
});

test('legs.takeover: while the owner has the computer its money is free, and it is taken again with the work', async (t) => {
  await t.test('with room it goes on, and nobody gets in between', async (t) => {
    const x = await legsLab(t, { stepLimit: 3 });
    x.limit('day', 2);
    const a = await inSecond(x);
    assert.equal(day(x).leftMicro, 0);
    await a.end(hands);
    assert.deepEqual([keeps(x), day(x).leftMicro], [0, DOLLAR]);
    const again = await atWork(x, givesBack(x, a.run.id));
    assert.deepEqual([again.ctx.resumed?.by, keeps(x), day(x).leftMicro], ['answer', DOLLAR, 0]);
  });
  await t.test('when it was spent meanwhile, the work waits for money and goes on by itself', async (t) => {
    const x = await legsLab(t, { stepLimit: 3 });
    x.limit('day', 2);
    const a = await inSecond(x);
    await a.end(hands);
    const b = await atWork(x);
    x.spend(b.ctx, 0.5 * DOLLAR);
    await b.end();
    const seen = x.worker.seen.length;
    givesBack(x, a.run.id)();
    await rest();
    assert.deepEqual(stands(x, a.run.id), WAITS);
    assert.equal(x.worker.seen.length, seen);
    assert.equal(cardOf(x, a.run.id).raise?.limit, 'day');
    const again = await atWork(x, () => x.clock.advance(TO_EVENING + TO_MIDNIGHT));
    assert.deepEqual([again.run.id, keeps(x)], [a.run.id, DOLLAR]);
  });
  await t.test('a wait for an approval keeps it', async (t) => {
    const x = await legsLab(t, { stepLimit: 3 });
    x.limit('day', 2);
    const a = await inSecond(x);
    await a.end({ state: 'needs_owner', needs: 'approval', ref: 'stp_x', until: null });
    assert.equal(x.run(a.run.id).state, 'needs_owner');
    assert.deepEqual([keeps(x), day(x).leftMicro], [DOLLAR, 0]);
  });
});

test('legs.zone: after a change of the time zone all of them speak of the day in which money counts', async (t) => {
  const x = await legsLab(t, { stepLimit: 3 });
  x.limit('day', 10);
  x.limit('run', 20);
  const w = await atWork(x);
  x.spend(w.ctx, 9 * DOLLAR);
  // There it is one in the morning of the next day, and by that calendar the nine dollars were spent the day before.
  await x.clock.advance(3 * HOUR);
  phone(x, 'Pacific/Kiritimati');

  const left = DOLLAR;
  const no = asks(w, 1.5);
  assert.ok(!no.ok && no.limit === 'day');
  assert.deepEqual([no.spent, no.ceiling], [9 * DOLLAR, 10 * DOLLAR], 'what lets a request out');
  const today = day(x);
  assert.deepEqual([today.spentMicro, today.leftMicro], [9 * DOLLAR, left], 'the page of what was spent');
  assert.equal(x.e.budget.report().byDay.at(-1)?.costMicro, 9 * DOLLAR);
  x.store.readTx((r) => {
    assert.equal(leftToday(r, x.run(w.run.id), x.clock.now()), left);
    assert.equal(todayOf(r, readBounds(r), x.clock.now()).spent, 9 * DOLLAR, 'what Automatic goes by');
    const models = useView(r, {
      ...{ clock: x.clock, control: noModels(x).control() as ModelControl },
      ...{ bots: ['primary'], deviceId: DEVICE },
    });
    assert.equal(models.bots[0]?.today.costMicro, 9 * DOLLAR, 'the page of the models');
  });

  const outcome = x.leg(w.ctx);
  assert.ok(outcome !== null);
  assert.equal(x.lines(w.run.id)[0]?.['limitMicro'], 10 * DOLLAR, 'the line of the work');
  await w.end(outcome);
  const card = cardOf(x, w.run.id);
  assert.match(card.text, /It has spent \$9\.00 of \$10\.00\./);
  assert.match(card.text, /The daily spending limit has too little left .*: \$9\.00 of \$10\.00\./);
  assert.equal(card.raise?.limit, 'day');

  // One that begins now is told of the dollar that is there.
  const next = await atWork(x);
  assert.equal(x.leg(next.ctx), null);
  assert.equal(x.lines(next.run.id)[0]?.['limitMicro'], left);
});

test('legs.signed_limit: work that began beside another one has its whole limit once there is room again', async (t) => {
  const x = await legsLab(t, { stepLimit: 3 });
  await x.clock.advance(TO_EVENING);
  x.limit('run', 4);
  x.limit('day', 3);
  const a = await inSecond(x);
  // One dollar is spent and one is kept, so it begins with the last one of the day.
  const b = await atWork(x);
  assert.equal(x.run(b.run.id).budgetMicro, 4 * DOLLAR);
  const outcome = x.leg(b.ctx, { micro: DOLLAR });
  assert.ok(outcome !== null);
  assert.match(
    JSON.stringify(x.lines(b.run.id)[0]?.['line']),
    /^"The limit is \$1\.00, which is all that is left/,
  );
  await b.end(outcome);
  assert.equal(cardOf(x, b.run.id).raise?.limit, 'day', 'its own limit is not what holds it');

  let ended: Promise<unknown> = Promise.resolve();
  const again = await atWork(x, () => (ended = a.end()));
  await ended;
  assert.equal(again.run.id, b.run.id);
  assert.equal(
    legsOfRun(again.ctx).next(() => undefined),
    null,
  );
  x.spend(again.ctx, DOLLAR);
  assert.equal(day(x).leftMicro, 0);
  // In the new day it has what is left of its own limit, and no more.
  await x.clock.advance(TO_MIDNIGHT);
  x.spend(again.ctx, 1.5 * DOLLAR);
  const no = asks(again, 0.6);
  assert.ok(!no.ok);
  assert.deepEqual([no.limit, no.spent, no.ceiling], ['run', 3.5 * DOLLAR, 4 * DOLLAR]);
  const signed = x.store.readTx((r) =>
    r.prepare("SELECT count(*) AS n FROM policy_items WHERE kind = 'limit' AND key LIKE 'run:%'").get(),
  );
  assert.equal(signed?.['n'], 0);
});

/** A choice among no models at all, which still says what may be spent. */
const noModels = (x: LegsTest): FactsParts =>
  ({
    clock: x.clock,
    control: () => ({ choices: () => [], profiles: () => [] }),
    facts: () => ({ all: () => [] }),
  }) as unknown as FactsParts;

test('legs.automatic: the choice of a model counts on nothing that other work keeps', async (t) => {
  const x = await legsLab(t, { stepLimit: 3 });
  x.limit('day', 3.5);
  const a = await inSecond(x);
  const b = await atWork(x);
  const left = (w: AtWork | null): number | null | undefined =>
    x.store.readTx(
      (r) =>
        gather(r, noModels(x), 'talk', {
          space: 'work',
          ...(w === null ? {} : { runId: w.run.id, threadId: w.run.threadId }),
        })?.facts.leftMicro,
    );
  assert.equal(left(b), 1.5 * DOLLAR);
  assert.equal(left(null), 1.5 * DOLLAR, 'a request of no run');
  assert.equal(left(a), 2.5 * DOLLAR, 'what it keeps is its own');
});
