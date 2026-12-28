import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { AutomationPutAnswer, AutomationView, Json, JsonObject, TaskRecord } from '@xinu/proto';
import * as fits from '@xinu/proto/validators';
import type { HomeChange } from '../../src/bots/home-repo.ts';
import { PlanLeaves } from '../../src/runtime/plan-leaves.ts';
import type { SdkMessage } from '../../src/runtime/claude-plan/transport.ts';
import { type Automation, automationText } from '../../src/scheduler/automation.ts';
import { automationApp } from '../support/automation-app.ts';
import { calls, says } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { planDaemon, planSignIn, resultOk } from '../support/plan-daemon.ts';
import { putBot } from '../support/put-bot.ts';
import { act, begun, isNow, makers, routines, run } from '../support/routines.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { pairAtHost } from '../support/strangers.ts';
import { SECOND, second as beside } from '../support/two-models.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

// An act of the owner names the one thing that they saw, and not a name or a number that another one has by now
// (CHANGES 1362). Each through the whole daemon, by the routes that the app calls.

const HOUR = 60 * 60_000;
const NEVER: Turn = { events: [{ stall_ms: 10 * HOUR }, { stop: 'end' }] };
const OTHER = 'Buy at the other shop.';
const FILE = 'bots/primary/automations/shop/automation.json';

/** What an app sends of what it showed. `isOld`: one from before the tag. */
const saw = (v: AutomationView, isOld = false): JsonObject => ({
  version: v.version,
  ...(v.approvedVersion === undefined ? {} : { approvedVersion: v.approvedVersion }),
  ...(isOld ? {} : { tag: v.tag ?? assert.fail('it has a tag') }),
});
const save = async (d: WholeDaemon, a: Automation, base: JsonObject): Promise<AutomationPutAnswer> => {
  const body = { automation: a as unknown as Json, ...base };
  const answer: unknown = await d.phone.change('PUT', `/automations/primary/${a.slug}`, body);
  assert.ok(fits.validateAutomationPutAnswer(answer), JSON.stringify(answer));
  return answer;
};
/** Somebody writes into the files of the bot, and not through the app. */
const byHand = (d: WholeDaemon, text: string | null): void =>
  d.store.tx((tx) => {
    const change: HomeChange = {
      ...{ verb: text === null ? 'remove' : 'edit', origin: 'owner', files: [{ path: FILE, text }] },
      actor: { kind: 'system', job: 'test' },
    };
    d.host.port('homeRepo').commitIn(tx, change);
  });
const fileOf = (d: WholeDaemon): string | null =>
  d.store.readTx((r) => d.host.port('homeRepo').view(r)?.read(FILE) ?? null);
/** The routines that ship are always there. */
const isGone = async (app: ReturnType<typeof automationApp>): Promise<boolean> =>
  (await app.all()).every((a) => a.slug !== 'shop');
/** Neither a screen of this app nor one of an older app does anything any more. */
async function isRefused(d: WholeDaemon, shown: AutomationView, a: Automation, there: JsonObject) {
  const was = [fileOf(d), begun(d)];
  const { version } = there;
  for (const isOld of [false, true]) {
    const seen = saw(shown, isOld);
    await assert.rejects(act(d.phone, 'shop', 'run', { seen }), isNow(there));
    for (const state of ['pause', 'disable'])
      await assert.rejects(act(d.phone, 'shop', 'state', { state, seen }), isNow(there));
    const base = { baseVersion: shown.version, ...(isOld ? {} : { baseTag: shown.tag ?? '' }) };
    await assert.rejects(save(d, a, base), isNow({ version: version ?? 0 }));
  }
  assert.deepEqual([fileOf(d), begun(d)], was, 'nothing of it was done');
}

test('daemon.work_meant: "Run now" in a pause does not start what was approved on another device since', async (t) => {
  const { d, app, daily } = await routines(t, () => says('Nothing new.'));
  const other = automationApp(await pairAtHost(d));
  await app.enable((await app.put(daily('shop'))).ref);
  await d.phone.change('POST', '/pause', {});
  assert.equal((await run(d.phone, 'shop', { seen: saw(await app.one('shop')) })).state, 'waits');
  await other.enable((await other.put(daily('shop', OTHER))).ref);
  await d.phone.change('POST', '/resume', { authority: d.phone.own({ kind: 'resume' }) as unknown as Json });

  await until('it is over', () => d.rows("SELECT id FROM occurrences WHERE state = 'skipped'").length === 1);
  const { last } = await app.one('shop');
  assert.deepEqual([last?.state, last?.reason, d.script.seen.length], ['skipped', 'changed_since', 0]);
  const [line, ...more] = d.rows(
    `SELECT id, body FROM cards WHERE kind = 'notice' AND state = 'open'
       AND json_extract(body, '$.code') = 'automation_changed_since'`,
  );
  assert.match(String(line?.['body']), /has changed since you tapped Run now/);
  assert.equal(more.length, 0);
  await d.phone.answer(String(line?.['id']), { action: 'run_now' });
  await until('it has run', () => d.script.seen.length === 1);
  assert.ok(d.script.seen[0]?.blocks.some((b) => b.body.includes(OTHER)));
});

test('daemon.work_meant: an edit by hand is another one, so an old screen neither writes over it nor starts it', async (t) => {
  const { d, app, daily } = await routines(t, [NEVER]);
  await app.enable((await app.put(daily('shop'))).ref);
  const shown = await app.one('shop');
  byHand(d, automationText(daily('shop', OTHER)));
  await isRefused(d, shown, daily('shop', 'A third text.'), { version: 2, approvedVersion: 1 });
  const text = fileOf(d) ?? '';
  assert.ok(text.includes(OTHER), 'the edit stands');
  // One that nobody can read is an edit, too.
  const second = await app.one('shop');
  byHand(d, 'not a routine');
  await isRefused(d, second, daily('shop'), { version: 3, approvedVersion: 1 });

  byHand(d, text);
  const now = await app.one('shop');
  const saved = await save(d, daily('shop', 'A third text.'), {
    ...{ baseVersion: now.version, baseTag: now.tag ?? '' },
  });
  // The answer names what is there now, so that the next change needs no new look.
  assert.equal(saved.tag, (await app.one('shop')).tag);
  assert.notEqual(saved.tag, now.tag);
});

test('daemon.work_meant: one that was made anew under the name of another is not the one on the screen', async (t) => {
  const { d, app, daily } = await routines(t, [NEVER]);
  await app.enable((await app.put(daily('shop'))).ref);
  const shown = await app.one('shop');
  byHand(d, null);
  assert.ok(await isGone(app));
  // An app that knows it as gone, and one that never saw it, make a new one alike.
  await app.enable((await save(d, daily('shop', OTHER), { baseVersion: 0 })).ref);
  const anew = await app.one('shop');
  assert.deepEqual([anew.version, anew.approvedVersion], [2, 2], 'a number is never used again');
  assert.notEqual(anew.tag, shown.tag);
  await isRefused(d, shown, daily('shop'), { version: 2, approvedVersion: 2 });
  // The same text once more is still another routine.
  byHand(d, null);
  await app.enable((await app.put(daily('shop', OTHER))).ref);
  await isRefused(d, anew, daily('shop'), { version: 3, approvedVersion: 3 });

  const now = await app.one('shop');
  assert.equal(
    (await run(d.phone, 'shop', { seen: saw(now, true) })).state,
    'soon',
    'an older app is served',
  );
  await act(d.phone, 'shop', 'state', { state: 'pause', seen: saw(now) });
  assert.equal((await app.one('shop')).holds[0]?.cause, 'owner');
});

test('daemon.work_meant: the numbers of a bot that is gone are not used again by one of its name', async (t) => {
  const { d, app, daily } = await routines(t, []);
  const ada = (): void =>
    d.store.tx((tx) => {
      const at = d.host.clock.now();
      putBot(d.host, tx, { slug: 'ada', spaces: ['personal'], soul: 'Ada watches prices.\n', at });
    });
  const make = async (prompt?: string) => {
    const body = { automation: daily('shop', prompt) as unknown as Json };
    await d.phone.change('PUT', '/automations/ada/shop', body);
    return app.one('shop');
  };
  ada();
  const shown = await make();
  await d.phone.change('DELETE', '/bots/ada', { keepKnowledge: true });
  assert.ok(await isGone(app));
  ada();
  const anew = await make(OTHER);
  assert.deepEqual([shown.version, anew.version], [1, 2]);
});

test('daemon.work_meant: "Stop" ends the attempt on the screen, and not the next one of the same bot', async (t) => {
  let taskId = '';
  let tries = 0;
  const turn = (seen: Seen): Turn => {
    if (seen.head.some((h) => h.body.includes('Ada watches prices.')))
      return ++tries === 1 ? { events: [{ error: { code: 'invalid_argument' } }] } : NEVER;
    const last = seen.blocks.at(-1);
    if (last?.type === 'tool_result') return says('It is done.');
    return (last?.body ?? '').includes('Give it to Ada')
      ? calls({ name: 'task', args: { op: 'handoff', bot: 'ada', taskId } })
      : calls({ name: 'task', args: { op: 'create', title: 'Buy a lamp', body: 'A green one.' } });
  };
  const d = await wholeDaemon(t, turn);
  const tail = (): string => d.lines.slice(-10).join('');
  for (const part of ['bots', 'delegation']) assert.equal(await d.host.need(part), 'ready', tail());
  d.store.tx((tx) => {
    const at = d.host.clock.now();
    putBot(d.host, tx, { slug: 'ada', spaces: ['personal'], soul: 'Ada watches prices.\n', at });
  });
  const board = async (): Promise<TaskRecord> => {
    const page: unknown = await d.phone.call('GET', '/tasks');
    assert.ok(fits.validateTasksPage(page));
    return page.tasks[0] ?? assert.fail('there is a task');
  };
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Remember to buy a lamp.'), 'succeeded', tail());
  taskId = (await board()).id;
  assert.equal(await d.ask(thread, 'Give it to Ada.'), 'succeeded', tail());
  const attempts = (): string[] =>
    d
      .rows("SELECT id FROM runs WHERE link = 'handoff' AND generation > 0 ORDER BY created_at, id")
      .map((r) => String(r['id']));
  await until('Ada tries once more', () => attempts().length === 2 && tries === 2);
  const now = await board();
  const [first = '', second = ''] = attempts();
  assert.deepEqual([now.toBot, now.state, now.claimedBy], ['ada', 'claimed', second]);

  const stop = (seen: JsonObject): Promise<JsonObject> =>
    d.phone.change('POST', `/tasks/${taskId}/cancel`, { seen });
  const shown = { toBot: 'ada', state: 'claimed' };
  await assert.rejects(stop({ ...shown, claimedBy: first }), isNow({ ...shown, claimedBy: second }));
  assert.equal((await board()).state, 'claimed', 'it goes on');
  await stop({ ...shown, claimedBy: second });
  assert.equal(await d.settled(second), 'cancelled');
});

/** A plan at its limit and one of another company behind it, with what the sheet of a routine says and who was asked. */
async function planAndSecond(t: TestContext) {
  // The plan has reached its limit, so the one behind it is asked too.
  const limited = (): Promise<SdkMessage[]> =>
    Promise.resolve([
      {
        type: 'rate_limit_event',
        rate_limit_info: { status: 'rejected', resetsAt: Date.now() + HOUR },
      },
      resultOk(),
    ]);
  const d = await planDaemon(t, [limited], {
    force: false,
    signIns: [{ ...SECOND, role: 'primary' }],
    native: [{ expect: { provider: 'other' }, ...says('Nothing new.') }],
  });
  assert.equal(await d.host.need('scheduler'), 'ready', d.lines.slice(-8).join(''));
  const account = planSignIn(d);
  const app = automationApp(d.phone);
  return {
    ...{ d, app, ...makers(d.host.clock.now()) },
    /** The owner signs that work which nobody attends may draw on the plan. */
    leave: (): void => {
      const leaves = new PlanLeaves({ store: () => d.store, clock: d.host.clock });
      leaves.grant({ account, work: 'all', turnsPerDay: 5 });
    },
    sheet: async () => (await app.one('shop')).waiting ?? assert.fail('it waits for a signature'),
    /** Runs it, and says who got a request. */
    asked: async (): Promise<string[]> => {
      await run(d.phone);
      await until('it is over', () => {
        const [o] = d.rows('SELECT state FROM occurrences');
        return !['due', 'running'].includes(String(o?.['state']));
      });
      return [...d.probe.sessions.map((s) => s.opts.model), ...d.script.seen.map((s) => s.model)];
    },
  };
}
const MAIN = { name: 'Main', isCloud: true };
const BESIDE = { name: 'Second', isCloud: false };

test('daemon.work_meant: the sheet names those that are asked, a plan in its place where a signed leave covers the work', async (t) => {
  const { d, app, daily, leave, sheet, asked } = await planAndSecond(t);
  await app.put(daily('shop'));
  assert.deepEqual((await sheet()).models, [BESIDE], 'without a leave no plan');
  leave();
  const { models = [], text, ref } = await sheet();
  assert.deepEqual(models, [MAIN, BESIDE]);
  assert.ok(text.split('\n').includes('Asks: Main (in the cloud), then Second (on this Mac)'), text);
  await app.enable(ref);
  assert.deepEqual((await app.one('shop')).models, models, 'and its page says the same');
  // A routine has a conversation of its own, in which the owner has said nothing yet. That is no break in their work.
  assert.deepEqual(await asked(), ['main', 'second'], d.lines.slice(-12).join(''));
});

test('daemon.work_meant: a routine that names its own model asks that one first, whichever the talk of its bot has', async (t) => {
  const { d, app, daily, leave, sheet, asked } = await planAndSecond(t);
  leave();
  await app.put(daily('shop', undefined, { models: [beside] }));
  const { models, ref } = await sheet();
  assert.deepEqual(models, [BESIDE, MAIN]);
  await app.enable(ref);
  assert.deepEqual(await asked(), ['second'], d.lines.slice(-12).join(''));
});
