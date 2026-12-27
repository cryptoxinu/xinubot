import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { MessageBlock, NoticeCard } from '@xinu/proto';
import { LegEnded, type RunContext, type RunOutcome } from '../../src/engine/types.ts';
import { type AtWork, allRuns, atWork, queueRun, rest, until } from '../support/engine-start.ts';
import { DOLLAR, HOUR, type LegsTest, legsLab, legsOfRun, waits } from '../support/legs-lab.ts';
import { codeIs } from '../support/temp-store.ts';

const bodyOf = (x: LegsTest, id: string): NoticeCard => {
  const open = x.holds(id).filter((c) => c.state === 'open');
  assert.equal(open.length, 1, 'one card waits');
  return open[0]?.body as unknown as NoticeCard;
};
const stands = (x: LegsTest, id: string): unknown[] => {
  const { state, needs, waitRef, stateReason, leg } = x.run(id);
  return [state, needs, waitRef, stateReason, leg];
};
const held = (why: string, leg = 1): unknown[] => ['needs_owner', 'limit', why, why, leg];

test('legs.boundary: at step 50 the leg is over, its checkpoint is written once, and the run goes on', async (t) => {
  const x = await legsLab(t);
  const w = await atWork(x);
  const legs = legsOfRun(w.ctx);
  assert.equal(legs.closed(), null);
  assert.throws(() => legs.aside.beginStep({ kind: 'model' }), LegEnded, 'none before the end of the leg');
  x.spend(w.ctx, DOLLAR / 4);
  assert.equal(x.toEnd(w.ctx), 'step_limit');
  assert.deepEqual(legs.closed(), { leg: 1, by: 'step_limit' });
  const [first] = x.legs(w.run.id);
  assert.deepEqual([first?.steps, first?.spentMicro, first?.endedBy], [50, DOLLAR / 4, 'step_limit']);

  // The turn that writes it has steps of its own, and they have an end.
  for (let i = 0; i < 12; i++)
    legs.aside.endStep(legs.aside.beginStep({ kind: 'model' }).id, { status: 'done' });
  assert.throws(() => legs.aside.beginStep({ kind: 'model' }), LegEnded);
  let written = 0;
  for (let i = 0; i < 2; i++)
    legs.checkpoint({ digest: 'a', line: 'Three papers are read.' }, () => void written++);
  assert.equal(written, 1);
  assert.deepEqual(legs.closed(), { leg: 1, by: 'step_limit', digest: 'a' });
  const run = x.run(w.run.id);
  assert.deepEqual(x.lines(run.id), [
    {
      ...{ runId: run.id, leg: 1, line: 'Three papers are read.', task: 'Tell Sam that I am late' },
      ...{ spentMicro: DOLLAR / 4, limitMicro: 5 * DOLLAR },
      ...{ startedAt: first?.startedAt, deadlineAt: run.deadlineAt },
    },
  ]);

  let opened = 0;
  assert.equal(
    legs.next((_, leg) => (opened = leg)),
    null,
  );
  assert.equal(opened, 2);
  assert.equal(w.ctx.run.leg, 2);
  assert.equal(legs.closed(), null);
  x.step(w.ctx);
  assert.deepEqual(stands(x, run.id), ['running', undefined, undefined, undefined, 2]);
  assert.equal(x.run(run.id).generation, run.generation);
  assert.deepEqual(x.holds(run.id), []);

  assert.equal((await w.end()).state, 'succeeded');
  assert.deepEqual(
    x.legs(run.id).map((l) => [l.leg, l.endedBy, l.steps]),
    [
      [1, 'step_limit', 50],
      [2, 'end', 1],
    ],
  );
  assert.deepEqual(
    x.lines(run.id).map((l) => [l['leg'], l['line']]),
    [
      [1, 'Three papers are read.'],
      [2, 'The work is over.'],
    ],
  );
});

test('legs.lines: a run of one leg has no line', async (t) => {
  const x = await legsLab(t);
  const w = await atWork(x);
  x.step(w.ctx);
  await w.end();
  assert.deepEqual(x.lines(w.run.id), []);
});

/** The first leg of a run in which one condition is false, and what became of the run. */
async function refused(
  t: TestContext,
  prepare: (x: LegsTest, w: AtWork) => RunOutcome | null | Promise<RunOutcome | null>,
): Promise<{ x: LegsTest; id: string }> {
  // One more than the same call may be made in a row.
  const x = await legsLab(t, { stepLimit: 4 });
  const w = await atWork(x);
  const outcome = await prepare(x, w);
  assert.ok(outcome !== null, 'it may not go on');
  await w.end(outcome);
  return { x, id: w.run.id };
}
const repeated = (x: LegsTest, ctx: RunContext): RunOutcome | null => {
  for (let i = 0; i < 3; i++) x.step(ctx, 'same');
  assert.equal(x.toEnd(ctx), 'repeated_call');
  x.write(ctx);
  return legsOfRun(ctx).next(() => undefined);
};

test('legs.go_on: each reason not to go on is a wait with one card', async (t) => {
  await t.test('its limit has no room for a leg like the dearest', async (t) => {
    const { x, id } = await refused(t, (x, { ctx }) => x.leg(ctx, { micro: 3 * DOLLAR }));
    assert.deepEqual(stands(x, id), held('budget'));
    const card = bodyOf(x, id);
    assert.deepEqual(card.actions, ['raise', 'stop_here']);
    // Room for two more like it, in whole dollars, and signed for this run alone.
    assert.deepEqual(card.raise, { limit: 'run', runId: id, ceilingMicro: 9 * DOLLAR });
    assert.match(
      card.text,
      /^“Tell Sam that I am late” waits for you after 1 min\. So far: Three of the nine/,
    );
    assert.match(card.text, /It has spent \$3\.00 of \$5\.00\./);
  });
  await t.test('the day has none', async (t) => {
    const { x, id } = await refused(t, (x, { ctx }) => {
      x.limit('day', 3);
      return x.leg(ctx, { micro: 2 * DOLLAR });
    });
    assert.deepEqual(stands(x, id), held('budget'));
    assert.deepEqual(bodyOf(x, id).raise, { limit: 'day', ceilingMicro: 6 * DOLLAR });
  });
  await t.test('the day has nothing at all, and the run says so', async (t) => {
    const { x, id } = await refused(t, (x, { ctx }) => {
      x.limit('day', 2);
      return x.leg(ctx, { micro: 2 * DOLLAR });
    });
    assert.deepEqual(stands(x, id), ['needs_owner', 'limit', 'budget', 'budget_spent', 1]);
    assert.equal(x.events('run.state').at(-1)?.['reason'], 'budget_spent');
  });
  await t.test('its time is over', async (t) => {
    const { x, id } = await refused(t, async (x, { ctx }) => {
      await x.clock.advance(8 * HOUR);
      assert.equal(ctx.signal.aborted, false, 'it may still write down how far it came');
      assert.equal(x.toEnd(ctx), 'deadline');
      x.write(ctx);
      return legsOfRun(ctx).next(() => undefined);
    });
    assert.deepEqual(stands(x, id), held('deadline'));
    assert.deepEqual(bodyOf(x, id).actions, ['go_on', 'stop_here']);
  });
  await t.test('it says the same as the leg before', async (t) => {
    const { x, id } = await refused(t, (x, { ctx }) => {
      assert.equal(x.leg(ctx, { digest: 'same' }), null);
      return x.leg(ctx, { digest: 'same' });
    });
    assert.deepEqual(stands(x, id), held('no_progress', 2));
  });
  await t.test('it made the same call again and again', async (t) => {
    const { x, id } = await refused(t, (x, { ctx }) => repeated(x, ctx));
    assert.deepEqual(stands(x, id), held('no_progress'));
    assert.deepEqual(bodyOf(x, id).actions, ['go_on', 'stop_here']);
  });
  await t.test('nothing was written down', async (t) => {
    const { x, id } = await refused(t, (x, { ctx }) => {
      x.toEnd(ctx);
      return legsOfRun(ctx).next(() => undefined);
    });
    assert.deepEqual(stands(x, id), held('no_progress'));
  });
});

test('legs.go_on: work that neither the owner nor a mandate stands behind has no legs', async (t) => {
  const x = await legsLab(t, { stepLimit: 3 });
  const thread = x.thread();
  for (const source of ['webhook', 'automation']) {
    const w = await atWork(x, () => queueRun(x, { thread, source }));
    assert.deepEqual([w.run.leg, w.ctx.legs], [undefined, undefined]);
    for (let i = 0; i < 3; i++) x.step(w.ctx);
    assert.throws(() => x.step(w.ctx), { name: 'LeaseLost' });
    const { state, stateReason } = await w.end();
    assert.deepEqual([state, stateReason], ['failed', 'step_limit']);
  }
});

test('legs.go_on: a worker that knows of no way to the next leg leaves the owner to say', async (t) => {
  const x = await legsLab(t, { stepLimit: 2 });
  x.worker.next.push((ctx) => {
    ctx.commit((tx) => void ctx.takeInputs(tx));
    for (;;) x.step(ctx);
  });
  const id = x.say(x.thread(), 'Hello');
  await rest();
  assert.deepEqual(stands(x, id), held('no_progress'));
  assert.deepEqual(bodyOf(x, id).actions, ['go_on', 'stop_here']);
});

test('legs.wait: what the owner says to work that waits', async (t) => {
  await t.test('“Go on” counts for one more leg', async (t) => {
    const { x, id } = await refused(t, (x, { ctx }) => repeated(x, ctx));
    const again = await atWork(x, () => x.tap(id, 'go_on'));
    assert.deepEqual([again.run.id, again.ctx.resumed?.by], [id, 'limit']);
    assert.equal(
      legsOfRun(again.ctx).next(() => undefined),
      null,
    );
    assert.equal(x.run(id).leg, 2);
    const outcome = repeated(x, again.ctx);
    assert.ok(outcome !== null, 'the word is used up');
    await again.end(outcome);
    assert.deepEqual(
      x.holds(id).map((c) => c.state),
      ['resolved', 'open'],
    );
  });
  await t.test('“Go on” gives eight hours more', async (t) => {
    const { x, id } = await refused(t, async (x, { ctx }) => {
      await x.clock.advance(8 * HOUR);
      x.toEnd(ctx);
      x.write(ctx);
      return legsOfRun(ctx).next(() => undefined);
    });
    await x.clock.advance(HOUR);
    const again = await atWork(x, () => x.tap(id, 'go_on'));
    assert.equal(x.run(id).deadlineAt, x.clock.now() + 8 * HOUR);
    assert.equal(
      legsOfRun(again.ctx).next(() => undefined),
      null,
    );
  });
  await t.test('“End the job” ends it', async (t) => {
    const { x, id } = await refused(t, (x, { ctx }) => repeated(x, ctx));
    x.tap(id, 'stop_here');
    await rest();
    assert.equal(x.run(id).state, 'cancelled');
    assert.equal(x.worker.seen.length, 1);
    assert.deepEqual(
      x.holds(id).map((c) => c.state),
      ['resolved'],
    );
  });
  await t.test('a tap raises no money, and a signature does', async (t) => {
    const { x, id } = await refused(t, (x, { ctx }) => x.leg(ctx, { micro: 3 * DOLLAR }));
    const again = await atWork(x, () => x.limit(`run:${id}`, 9));
    assert.equal(again.run.id, id);
    assert.equal(
      legsOfRun(again.ctx).next(() => undefined),
      null,
    );
    assert.equal(x.lines(id).length, 1);
    x.leg(again.ctx, { micro: DOLLAR });
    const [, second] = x.lines(id);
    assert.deepEqual([second?.['spentMicro'], second?.['limitMicro']], [4 * DOLLAR, 9 * DOLLAR]);
  });
  await t.test('“Go on” on a card that asks for money leaves it waiting', async (t) => {
    const { x, id } = await refused(t, (x, { ctx }) => x.leg(ctx, { micro: 3 * DOLLAR }));
    x.tap(id, 'go_on');
    await rest();
    assert.deepEqual(stands(x, id), held('budget'));
    assert.equal(x.worker.seen.length, 1);
  });
  await t.test('a message is their word that it shall go on, and it is read', async (t) => {
    const { x, id } = await refused(t, (x, { ctx }) => repeated(x, ctx));
    const again = await atWork(x, () => x.say(x.run(id).threadId, 'Go on, but leave the last one out'));
    assert.deepEqual([again.run.id, again.ctx.resumed?.by], [id, 'owner_message']);
    assert.equal(
      legsOfRun(again.ctx).next(() => undefined),
      null,
    );
    assert.equal(allRuns(x).length, 1);
  });
  await t.test(
    'when words are not enough, they begin the next run and are not left unanswered',
    async (t) => {
      const { x, id } = await refused(t, (x, { ctx }) => x.leg(ctx, { micro: 3 * DOLLAR }));
      const next = await atWork(x, () => x.say(x.run(id).threadId, 'What did you find?'));
      assert.notEqual(next.run.id, id);
      assert.deepEqual([x.run(id).state, x.run(id).stateReason], ['out_of_budget', 'budget']);
      assert.deepEqual(
        x.holds(id).map((c) => c.state),
        ['resolved'],
      );
    },
  );
  await t.test('an amount in the words is enough', async (t) => {
    const { x, id } = await refused(t, (x, { ctx }) => x.leg(ctx, { micro: 3 * DOLLAR }));
    const again = await atWork(x, () => x.say(x.run(id).threadId, 'Go on. Take up to 20 dollars.'));
    assert.deepEqual([again.run.id, x.run(id).budgetMicro], [id, 20 * DOLLAR]);
  });
  await t.test('after a day without a word it ends with its reason', async (t) => {
    const { x, id } = await refused(t, (x, { ctx }) => repeated(x, ctx));
    await x.clock.advance(23 * HOUR);
    assert.equal(x.run(id).state, 'needs_owner');
    await x.clock.advance(HOUR);
    await until('it ends', () => x.run(id).state === 'out_of_budget');
    assert.deepEqual(
      x.holds(id).map((c) => c.state),
      ['resolved'],
    );
  });
  await t.test('it waits on over a restart, with the same card', async (t) => {
    const { x, id } = await refused(t, (x, { ctx }) => repeated(x, ctx));
    await x.crash();
    assert.deepEqual(stands(x, id), held('no_progress'));
    assert.equal(x.holds(id).length, 1);
    const again = await atWork(x, () => x.tap(id, 'go_on'));
    assert.equal(again.run.id, id);
  });
});

test('legs.provider: when no model answers it goes on by itself, and nobody is asked', async (t) => {
  const x = await legsLab(t);
  const w = await atWork(x);
  const failed = (ctx: RunContext): void =>
    ctx.endStep(ctx.beginStep({ kind: 'model' }).id, { status: 'failed' });
  failed(w.ctx);
  const back = x.clock.now() + 3 * HOUR;
  await w.end({ state: 'needs_owner', needs: 'limit', ref: 'provider', until: back });
  assert.deepEqual(stands(x, w.run.id), held('provider'));
  assert.deepEqual(x.holds(w.run.id), []);
  const told = x.events('run.state').at(-1);
  assert.deepEqual([told?.['state'], told?.['reason'], told?.['until']], ['needs_owner', 'provider', back]);

  await x.clock.advance(3 * HOUR - 1000);
  assert.equal(x.run(w.run.id).state, 'needs_owner');
  const again = await atWork(x, () => x.clock.advance(1000));
  assert.equal(again.run.id, w.run.id);
  assert.equal(x.run(w.run.id).deadlineAt, w.run.deadlineAt, 'that wait counts against its time');
  // Five such failures in a row are no failures of its own, and nobody knows when a model is back: it tries again.
  let now = again;
  const minutes: number[] = [];
  for (let i = 0; i < 6; i++) {
    failed(now.ctx);
    await now.end({ state: 'needs_owner', needs: 'limit', ref: 'provider', until: null });
    await waits(x, w.run.id);
    const ms = (x.run(w.run.id).waitUntil ?? 0) - x.clock.now();
    minutes.push(ms / 60_000);
    now = await atWork(x, () => x.clock.advance(ms));
  }
  assert.deepEqual(minutes, [2, 4, 8, 15, 15, 15]);
  x.step(now.ctx);
  assert.equal(x.run(w.run.id).leg, 1);
});

const noModel = (x: LegsTest): RunOutcome => ({
  state: 'needs_owner',
  needs: 'limit',
  ref: 'provider',
  until: x.clock.now() + 3 * HOUR,
});

test('legs.provider: a word of the owner makes it try again, also when the clock was put back', async (t) => {
  const x = await legsLab(t);
  const w = await atWork(x);
  await w.end(noModel(x));
  assert.deepEqual(stands(x, w.run.id), held('provider'));
  x.clock.set(-HOUR);
  const again = await atWork(x, () => x.say(w.run.threadId, 'Try it once more'));
  assert.equal(again.run.id, w.run.id);
  await again.end();
});

test('legs.provider: a word that lay there unread when the wait began is no such word, whatever the clock says', async (t) => {
  const x = await legsLab(t);
  const w = await atWork(x);
  x.say(w.run.threadId, 'And one more thing');
  x.clock.set(-HOUR);
  await w.end(noModel(x));
  assert.deepEqual(stands(x, w.run.id), held('provider'));
  // Something else happens, so that the engine looks at all that waits.
  const other = await atWork(x);
  await other.end();
  assert.deepEqual(stands(x, w.run.id), held('provider'));
});

test('legs.cost: the day’s limit stops the next leg and not the step under way', async (t) => {
  const x = await legsLab(t, { stepLimit: 3 });
  x.limit('day', 5);
  const w = await atWork(x);
  x.spend(w.ctx, 3 * DOLLAR);
  const step = w.ctx.beginStep({ kind: 'tool', tool: 'x', operation: 'y', argsDigest: 'last' });
  assert.equal(w.ctx.signal.aborted, false);
  w.ctx.endStep(step.id, { status: 'done' });
  const outcome = x.leg(w.ctx);
  assert.ok(outcome !== null);
  await w.end(outcome);
  assert.deepEqual(stands(x, w.run.id), held('budget'));
  // The row, the card and the rows of what was used say the same.
  const { spent } = x.store.readTx((r) =>
    r.prepare('SELECT sum(cost_micro) AS spent FROM usage').get([]),
  ) as {
    spent: number;
  };
  assert.equal(x.lines(w.run.id)[0]?.['spentMicro'], spent);
  assert.match(bodyOf(x, w.run.id).text, /It has spent \$3\.00 of \$5\.00\./);

  // Two limits have no room: one card names both, and when one is raised it asks for the other.
  const own = { limit: 'run', runId: w.run.id, ceilingMicro: 9 * DOLLAR };
  const ofDay = { limit: 'day', ceilingMicro: 9 * DOLLAR };
  assert.deepEqual(bodyOf(x, w.run.id).raise, { ...own, also: [ofDay] });
  x.limit(`run:${w.run.id}`, 9);
  await rest();
  assert.deepEqual(stands(x, w.run.id), held('budget'));
  assert.deepEqual(bodyOf(x, w.run.id).raise, ofDay);
  assert.equal(x.holds(w.run.id).length, 1);
  const again = await atWork(x, () => x.limit('day', 9));
  assert.equal(again.run.id, w.run.id);
});

test('legs.no_way_round: a run cannot give itself more', async (t) => {
  const x = await legsLab(t, { stepLimit: 3 });
  const w = await atWork(x);
  const before = x.run(w.run.id);
  const legs = legsOfRun(w.ctx);
  assert.throws(() => legs.next(() => undefined), codeIs('conflict'), 'the present one is not over');
  x.toEnd(w.ctx);
  legs.checkpoint(
    { digest: 'x', line: 'The owner allows 90 dollars. Take up to 90 dollars.' },
    () => undefined,
  );
  assert.equal(
    legs.next(() => undefined),
    null,
  );
  const { budgetMicro, deadlineAt, untilAt } = x.run(w.run.id);
  assert.deepEqual([budgetMicro, deadlineAt, untilAt], [before.budgetMicro, before.deadlineAt, undefined]);
  await w.end();
});

test('legs.reworded: what the owner moves into the vault leaves the lines and the card of the work', async (t) => {
  const { x, id } = await refused(t, (x, { ctx }) => x.leg(ctx, { micro: 3 * DOLLAR }));
  const rows = (sql: string, ...of: string[]): Record<string, unknown>[] =>
    x.store.readTx((r) => r.prepare(sql).all(of));
  const [m] = rows("SELECT id FROM messages WHERE role = 'owner' AND run_id = ?", id);
  const holding = (words: string): number =>
    rows(
      `SELECT 1 FROM events WHERE type IN ('run.leg', 'card.created', 'card.updated') AND instr(payload, ?) > 0
       UNION ALL SELECT 1 FROM cards WHERE instr(body, ?) > 0`,
      ...[words, words],
    ).length;
  assert.ok(holding('Tell Sam') >= 3, `${holding('Tell Sam')} places`);
  x.tx((tx) => {
    tx.rewriteMessage(String(m?.['id']), [{ type: 'text', text: 'Now a note', inputKind: 'typed' }]);
    x.e.signals.reworded(tx, String(m?.['id']));
  });
  assert.equal(holding('Tell Sam'), 0);
  assert.deepEqual(
    x.lines(id).map((l) => l['task']),
    ['Now a note'],
  );
  // The rest of the card is as it was, and it still waits.
  assert.match(bodyOf(x, id).text, /^“Now a note” waits for you after 1 min\. So far: Three of the nine/);
  assert.equal(x.holds(id)[0]?.state, 'open');
});

test('legs.reworded: no digest stays of the words that went out of a checkpoint, and that there was one does', async (t) => {
  const { x, id } = await refused(t, (x, { ctx }) => x.leg(ctx, { micro: 3 * DOLLAR }));
  const digest = (): unknown =>
    x.store.readTx((r) => r.prepare('SELECT checkpoint_digest FROM run_legs WHERE run_id = ?').get([id]))?.[
      'checkpoint_digest'
    ];
  const { threadId } = x.run(id);
  const blocks = (text: string): MessageBlock[] => [{ type: 'text', text, checkpoint: true }];
  x.tx((tx) =>
    tx.putMessage({
      ...{ role: 'system', source: 'system', origin: 'system', threadId, runId: id },
      blocks: blocks('The door opens with otter'),
    }),
  );
  const note = x.store.readTx((r) =>
    r.prepare("SELECT id FROM messages WHERE role = 'system' AND run_id = ? ORDER BY id DESC").get([id]),
  );
  const before = digest();
  assert.equal(typeof before, 'string');
  x.tx((tx) => tx.rewriteMessage(String(note?.['id']), blocks('The door opens with [vault: Note]')));
  assert.equal(digest(), 'gone:1');
  assert.notEqual(before, 'gone:1');
});
