import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Action } from '../../src/engine/types.ts';
import { isOn } from '../../src/features/switches.ts';
import { UNREAD_RULES, isWorkOwed, oweAction, payActions } from '../../src/tasks/rules/unread.ts';
import { putAgain } from '../../src/update/state.ts';
import { automationApp } from '../support/automation-app.ts';
import { automation } from '../support/automations.ts';
import { signed } from '../support/engine-start.ts';
import { until } from '../support/model-lab.ts';
import { next } from '../support/parts-lab.ts';
import { goOn, prepare, signedRestart } from '../support/restart-lab.ts';
import { type Seen, type Turn, nothingToKeep } from '../support/scripted-provider/script.ts';
import { POSTS, posting, says } from '../support/strangers.ts';
import { updating } from '../support/updating.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

// What limits a bot is no less strict because the part that reads it is missing (R-665).

const MINUTE = 60_000;
/** What came to the model beside its instructions. */
const heard = (seen: Seen): string => seen.blocks.map((b) => b.body).join('\n');
/** For the bot alone: a new start may first read what an earlier chat said, for its memory. */
const forBot =
  (turns: Turn[]) =>
  (seen: Seen): Turn | undefined =>
    nothingToKeep(seen) ?? turns.shift();
const LEFT_OUT = ['missing', 'unwired'] as const;

for (const way of [...LEFT_OUT, 'torn'] as const)
  test(`parts.features.${way}: what is on trial is off without its switches, and is as it was once they are back`, async (t) => {
    const first = await wholeDaemon(t, []);
    const uses = (d: WholeDaemon): boolean => d.store.readTx((r) => isOn(r, 'trackers', 'primary'));
    assert.equal(uses(first), true);
    const second = await next(t, first, { [way]: 'features' });
    assert.equal(uses(second), false);
    assert.equal(uses(await next(t, second)), true);
  });

/** A bot that runs everything posts in a chat in which it has just done a task. */
async function taught(t: TestContext): Promise<{ d: WholeDaemon; thread: string; run: string }> {
  const d = await wholeDaemon(t, [says('It is done.')], { tools: [posting()] });
  d.store.tx((tx) =>
    signed(tx, { kind: 'bot_permission', key: 'primary.mode', value: 'run_everything', at: Date.now() }),
  );
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Do the trip.'), 'succeeded', d.lines.slice(-6).join(''));
  const run = String(d.rows('SELECT id FROM runs WHERE thread_id = ?', thread)[0]?.['id']);
  d.store.tx((x) =>
    x
      .prepare(
        `INSERT INTO task_runs (id, run_id, bot, task, version, rev, plan, created_at)
         VALUES (?, ?, 'primary', ?, 'chg_1', 1, '{}', ?)`,
      )
      .run([`trn_${'0'.repeat(26)}`, run, `tsk_${'0'.repeat(26)}`, d.host.clock.now()]),
  );
  return { d, thread, run };
}
for (const way of LEFT_OUT)
  test(`parts.task-rules.${way}: nothing is done for a work whose rules cannot be read, and all else is`, async (t) => {
    const { d: first, thread } = await taught(t);
    const post = posting();
    const turns = [POSTS, says('I could not.'), POSTS, says('It is posted.')];
    const d = await next(t, first, { [way]: 'task-rules', tools: [post] }, forBot(turns));
    assert.equal(await d.ask(thread, 'Now post it.'), 'succeeded', d.lines.slice(-6).join(''));
    assert.equal(post.ran.length, 0);
    const told = d.script.seen.map(heard).join('\n');
    assert.match(told, /cannot be read just now/, told.slice(-2000));
    assert.equal(await d.ask(await d.thread(), 'Post this.'), 'succeeded', d.lines.slice(-6).join(''));
    assert.equal(post.ran.length, 1, 'no task was ever at work in this chat');
    d.script.check();
    assert.equal(turns.length, 0);

    const again = posting();
    const last = await next(t, d, { tools: [again] }, forBot([POSTS, says('It is posted.')]));
    assert.equal(await last.ask(thread, 'Now post it.'), 'succeeded', last.lines.slice(-6).join(''));
    assert.equal(again.ran.length, 1);
  });

test('parts.task-rules.owed: what ends while the rules are away is told to the steps before anything goes on', async (t) => {
  const { d, run } = await taught(t);
  const now = d.host.clock.now();
  const act = (state: Action['state'], runId = run): Action =>
    ({ id: `act_${state}`, runId, state }) as Action;
  const owe = (a: Action): boolean =>
    d.store.tx((x) => {
      oweAction(x, a, now);
      return isWorkOwed(x);
    });
  assert.equal(owe(act('refused')), false, 'it was not done');
  assert.equal(owe(act('dispatched')), false, 'it is not over');
  assert.equal(owe(act('unconfirmed')), true);
  owe(act('unconfirmed'));

  const told: string[] = [];
  const pay = (tell: (id: string) => void): number => {
    let failed = 0;
    d.store.tx((x) => {
      payActions(x, now, tell, () => (failed += 1));
    });
    return failed;
  };
  const isHeld = (): boolean =>
    d.store.readTx((r) => isWorkOwed(r) && UNREAD_RULES.holds(r, run, d.host.clock.now()));
  assert.equal(
    pay(() => {
      throw new Error('the files cannot be read');
    }),
    1,
  );
  assert.equal(isHeld(), true, 'nobody knows how far the work is');
  assert.equal(
    pay((id) => void told.push(id)),
    0,
  );
  assert.deepEqual([told, isHeld()], [['act_unconfirmed'], false]);
});

test('update.to_rest: what a way back has still to switch off is off at once, before anybody has done it', async (t) => {
  const d = await wholeDaemon(t, []);
  assert.equal(await d.host.need('scheduler'), 'ready', d.lines.slice(-6).join(''));
  const app = automationApp(d.phone);
  for (const slug of ['shop', 'tide']) await app.on(automation({ slug }));
  const uses = (): boolean => d.store.readTx((r) => isOn(r, 'trackers', 'primary'));
  assert.equal(uses(), true);
  d.store.tx((x) => putAgain(x, { features: ['trackers'], automations: ['owner primary/shop'] }, 1));
  assert.equal(uses(), false);
  await assert.rejects(app.run('shop'), /stands still/);
  await app.run('tide');

  d.host.port('updates').takeAgain();
  await until('it is done', () => d.rows("SELECT 1 FROM meta WHERE key = 'update_again'").length === 0);
  assert.equal(uses(), false);
  assert.deepEqual(
    (await app.one('shop')).holds.map((h) => h.cause),
    ['owner'],
  );
});

test('update.restart: no build is changed while the Mac is about to be restarted, and it is once that is over', async (t) => {
  const u = await updating(t, []);
  await prepare(u.d, signedRestart(u.d, u.d.host.clock.now() + 10 * MINUTE));
  await assert.rejects(u.sign(), /about to be restarted/);
  assert.deepEqual(u.asked, []);
  await goOn(u.d, 'restart');
  await u.sign();
  await u.asksToInstall();
});
