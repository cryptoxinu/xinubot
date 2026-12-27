import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { AutomationModel, JsonObject, TaskRecord } from '@xinu/proto';
import * as fits from '@xinu/proto/validators';
import { type Automation, automationText } from '../../src/scheduler/automation.ts';
import { automationApp } from '../support/automation-app.ts';
import { WHY, automation, every } from '../support/automations.ts';
import { calls, says } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { putBot } from '../support/put-bot.ts';
import { Refused, type ScriptedDevice } from '../support/scripted-client.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { pairAtHost } from '../support/strangers.ts';
import { SECOND, main, second } from '../support/two-models.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

// What the owner does with a routine or a task counts for the one that they saw, and the answer says what became of it
// (L25b). Each through the whole daemon, by the routes that the app calls.

const HOUR = 60 * 60_000;
const NEVER: Turn = { events: [{ stall_ms: 10 * HOUR }, { stop: 'end' }] };

async function routines(
  t: TestContext,
  ...how: Parameters<typeof wholeDaemon> extends [unknown, ...infer R] ? R : never
) {
  const d = await wholeDaemon(t, ...how);
  assert.equal(await d.host.need('scheduler'), 'ready', d.lines.slice(-8).join(''));
  // Twelve hours from now, so that no clock starts one while the test runs.
  const trigger = every(`0 ${new Date(d.host.clock.now() + 12 * HOUR).getUTCHours()} * * *`, 'UTC');
  const daily = (slug: string, prompt = 'Look at the shop.', o: Partial<Automation> = {}): Automation =>
    automation({ slug, prompt, why: WHY, trigger, ...o });
  /** A script that asks no model and reads nothing: it needs nobody's yes. */
  const free = (slug: string, o: Partial<Automation> = {}): Automation => automation({ slug, trigger, ...o });
  return { d, app: automationApp(d.phone), daily, free };
}
const act = async (by: ScriptedDevice, slug: string, what: 'run' | 'state', body: JsonObject = {}) =>
  by.change('POST', `/automations/primary/${slug}/${what}`, body);
const run = async (by: ScriptedDevice, slug = 'shop', body: JsonObject = {}) => {
  const answer: unknown = await act(by, slug, 'run', body);
  assert.ok(fits.validateAutomationRunAnswer(answer), JSON.stringify(answer));
  return answer;
};
/** Refused because it is another one by now, with the one that is there. */
const isNow = (there: JsonObject) => (e: unknown) => {
  assert.ok(e instanceof Refused && e.code === 'conflict', String(e));
  assert.deepEqual(e.answer.body['details'], { reason: 'changed', ...there });
  return true;
};
const begun = (d: WholeDaemon): number => d.rows('SELECT id FROM occurrences').length;

test('daemon.work_acts: saving switches nothing on, whatever it costs and whoever wrote it', async (t) => {
  const { d, app, free } = await routines(t, []);
  // It came with an import, and nobody has approved it.
  const tide = free('tide', { name: 'The tide' });
  d.store.tx((tx) => {
    d.host.port('homeRepo').commitIn(tx, {
      ...{ verb: 'create', origin: 'imported', actor: { kind: 'system', job: 'test' } },
      files: [{ path: 'bots/primary/automations/tide/automation.json', text: automationText(tide) }],
    });
  });
  const stands = async (slug: string) => {
    const { enabled, next } = await app.one(slug);
    return [enabled, next.length > 0];
  };
  assert.deepEqual(await stands('tide'), [false, false]);
  const saved = await app.put({ ...tide, priority: 'high' });
  assert.equal(saved.free, true, 'it needs no yes for what it does');
  assert.deepEqual(await stands('tide'), [false, false], 'and it is off all the same');
  await assert.rejects(app.run('tide'), /conflict/);
  // One that the owner writes themself is no other case.
  await app.put(free('moon'));
  assert.deepEqual(await stands('moon'), [false, false]);
  assert.equal(begun(d), 0);

  const { again, priority } = await app.one('tide');
  assert.equal(priority, 'high', 'the change was kept');
  await app.enable(again?.ref ?? assert.fail('a signature turns it on'));
  assert.deepEqual(await stands('tide'), [true, true]);
  // One that is on goes on with the change.
  await app.put({ ...tide, priority: 'low' });
  assert.deepEqual([...(await stands('tide')), (await app.one('tide')).priority], [true, true, 'low']);
});

test('daemon.work_acts: what is started, paused or turned off is the version on the screen, or nothing', async (t) => {
  const { d, app, daily } = await routines(t, [NEVER]);
  const other = await pairAtHost(d);
  const theirs = automationApp(other);
  await app.enable((await app.put(daily('shop'))).ref);
  const shown = await app.one('shop');
  const seen = { version: shown.version, approvedVersion: shown.approvedVersion ?? assert.fail() };
  assert.deepEqual(seen, { version: 1, approvedVersion: 1 });

  const { ref } = await theirs.put(daily('shop', 'Buy at the other shop.'));
  const wants: [string, 'run' | 'state', JsonObject][] = [
    ['Run now', 'run', {}],
    ['Pause', 'state', { state: 'pause' }],
    ['Turn it off', 'state', { state: 'disable' }],
  ];
  const refusedAs = async (there: JsonObject, saw: JsonObject): Promise<void> => {
    for (const [name, what, body] of wants)
      await assert.rejects(act(d.phone, 'shop', what, { ...body, seen: saw }), isNow(there), name);
    const { enabled, holds } = await app.one('shop');
    assert.deepEqual([enabled, holds, begun(d)], [true, [], 0], 'nothing of it was done');
  };
  await refusedAs({ version: 2, approvedVersion: 1 }, seen);
  // Approved on the other device: the newest number stays, and what would begin is another one.
  await theirs.enable(ref);
  await refusedAs({ version: 2, approvedVersion: 2 }, { version: 2, approvedVersion: 1 });
  // The signature names its version by itself.
  await assert.rejects(app.enable({ ...ref, version: 1 }), (e: unknown) => {
    assert.ok(e instanceof Refused && e.code === 'approval_mismatch', String(e));
    const { version, approvedVersion } = e.answer.body['details'] as JsonObject;
    assert.deepEqual([version, approvedVersion], [2, 2]);
    return true;
  });

  // Who has seen the one that is there now, and an older app that says nothing of what it showed, are served.
  const now = { version: 2, approvedVersion: 2 };
  assert.equal((await run(d.phone, 'shop', { seen: now })).state, 'started');
  await act(d.phone, 'shop', 'state', { state: 'pause', seen: now });
  assert.equal((await app.one('shop')).holds[0]?.cause, 'owner');
  await app.state('shop', 'disable');
  assert.equal((await app.one('shop')).enabled, false);
});

test('daemon.work_acts: "Stop" ends the task as it stood on the screen, and not the one that another bot has by now', async (t) => {
  let taskId = '';
  const turn = (seen: Seen): Turn => {
    if (seen.head.some((h) => h.body.includes('Ada watches prices.'))) return NEVER;
    const last = seen.blocks.at(-1);
    const body = last?.body ?? '';
    if (last?.type === 'tool_result') return says('It is done.');
    return body.includes('Give it to Ada')
      ? calls({ name: 'task', args: { op: 'handoff', bot: 'ada', taskId } })
      : calls({ name: 'task', args: { op: 'create', title: 'Buy a lamp', body: 'A green one.' } });
  };
  const d = await wholeDaemon(t, turn);
  const tail = (): string => d.lines.slice(-10).join('');
  for (const part of ['bots', 'delegation']) assert.equal(await d.host.need(part), 'ready', tail());
  d.store.tx((tx) => {
    putBot(d.host, tx, {
      ...{ slug: 'ada', spaces: ['personal'], soul: 'Ada watches prices.\n', at: d.host.clock.now() },
    });
  });
  const board = async (): Promise<TaskRecord> => {
    const page: unknown = await d.phone.call('GET', '/tasks');
    assert.ok(fits.validateTasksPage(page));
    return page.tasks[0] ?? assert.fail('there is a task');
  };
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Remember to buy a lamp.'), 'succeeded', tail());
  const shown = await board();
  assert.equal(shown.state, 'open');
  const saw = (k: TaskRecord): JsonObject => ({
    ...(k.toBot === undefined ? {} : { toBot: k.toBot }),
    state: k.state,
  });
  taskId = shown.id;
  assert.equal(await d.ask(thread, 'Give it to Ada.'), 'succeeded', tail());
  await until('Ada is at work', () => d.rows("SELECT id FROM tasks WHERE state = 'claimed'").length === 1);

  const stop = (seen: JsonObject): Promise<JsonObject> =>
    d.phone.change('POST', `/tasks/${taskId}/cancel`, { seen });
  const now = await board();
  assert.deepEqual([now.id, now.toBot, now.state], [taskId, 'ada', 'claimed']);
  await assert.rejects(stop(saw(shown)), isNow({ toBot: 'ada', state: 'claimed' }));
  // Another bot in the same state is another one, too.
  await assert.rejects(
    stop({ toBot: 'primary', state: 'claimed' }),
    isNow({ toBot: 'ada', state: 'claimed' }),
  );
  const [work] = d.rows('SELECT state FROM runs WHERE id = ?', now.claimedBy ?? '');
  assert.deepEqual([work?.['state'], (await board()).state], ['running', 'claimed'], 'Ada goes on');

  await stop(saw(now));
  assert.equal(await d.settled(now.claimedBy ?? ''), 'cancelled');
  assert.equal((await board()).state, 'cancelled');
});

test('daemon.work_acts: "Run now" says what became of it: it began, it joined another, it waits for something, or it did not', async (t) => {
  let isLong = true;
  const { d, app, daily, free } = await routines(t, () => (isLong ? NEVER : says('Nothing new.')));
  for (const slug of ['shop', 'mail', 'news']) await app.enable((await app.put(daily(slug))).ref);
  const state = (slug: string): unknown[] =>
    d.rows('SELECT state FROM occurrences WHERE automation = ? ORDER BY id', slug).map((r) => r['state']);

  assert.deepEqual(await run(d.phone), { fired: 'created', state: 'started' });
  await until('it is at work', () => state('shop').join() === 'running');
  const after = { state: 'waits', why: 'It is at work already. This comes after that.' };
  assert.deepEqual(await run(d.phone), { fired: 'created', ...after });
  assert.deepEqual(await run(d.phone), { fired: 'folded', joined: true, ...after });
  assert.deepEqual(state('shop'), ['running', 'due', 'coalesced']);

  // Once a day is enough for one that only asks a model.
  isLong = false;
  assert.equal((await run(d.phone, 'mail')).state, 'started');
  await until('it is over', () => state('mail').join() === 'nothing_to_do');
  assert.deepEqual(await run(d.phone, 'mail'), {
    ...{ fired: 'created', state: 'not' },
    why: 'It has worked today already, and one like this works once a day.',
  });
  assert.deepEqual(state('mail'), ['nothing_to_do', 'skipped']);

  // Code waits a little when this Mac is busy, so its turn is all that can be told.
  await app.put(free('tide'));
  await app.enable((await app.one('tide')).again?.ref ?? assert.fail());
  assert.deepEqual(await run(d.phone, 'tide'), { fired: 'created', state: 'next' });

  await d.phone.change('POST', '/pause', {});
  const paused = await run(d.phone, 'news');
  assert.deepEqual([paused.state, paused.why], ['waits', 'You have paused everything. It waits for that.']);
});

test('daemon.work_acts: one that has reached its limit for the day waits for that, and is told so', async (t) => {
  const { d, app, daily } = await routines(t, []);
  await app.enable((await app.put(daily('shop'))).ref);
  // Its own limit is used up, as the ledger has it.
  d.store.tx((tx) => tx.prepare("UPDATE automations SET per_day_micro = 0 WHERE slug = 'shop'").run([]));
  assert.deepEqual(await run(d.phone), {
    ...{ fired: 'created', state: 'waits' },
    why: 'It waits for room under its own limit for a day.',
  });
  assert.equal(d.script.seen.length, 0);
});

test('daemon.work_acts: its page and the sheet name who is asked, in the order of the asking, and who is in the cloud', async (t) => {
  const far = { provider: 'far', model: 'far' };
  const FAR = {
    id: 'C',
    label: 'A third key',
    slug: 'far',
    // The test's provider tells sign-ins apart by the wire, and `SECOND` has the other one.
    wire: 'openai',
    model: 'far',
  } as const;
  const signIns = [SECOND, { ...FAR, baseUrl: 'https://models.invalid/v1' }];
  // The one that the routine names cannot answer, so the one of its bot is asked behind it.
  const turns: Turn[] = [
    { expect: { provider: 'other' }, events: [{ error: { code: 'provider_capacity', retryAfterMs: HOUR } }] },
    { expect: { provider: 'fake' }, ...says('Nothing new.') },
  ];
  const { d, app, daily } = await routines(t, turns, { signIns });
  const [near, away, usual]: AutomationModel[] = [
    { name: 'Second', isCloud: false },
    { name: 'Far', isCloud: true },
    { name: 'Main', isCloud: false },
  ];
  assert.ok(near !== undefined && away !== undefined && usual !== undefined);

  await app.put(daily('mail', undefined, { models: [far, second] }));
  const { waiting } = await app.one('mail');
  assert.deepEqual(waiting?.models, [away, near, usual]);
  const line = 'Asks: Far (in the cloud), then Second (on this Mac), then Main (on this Mac)';
  assert.ok(waiting.text.split('\n').includes(line), waiting.text);

  // What it says is what happens.
  await app.enable((await app.put(daily('shop', undefined, { models: [second] }))).ref);
  const shop = await app.one('shop');
  assert.equal(shop.waiting ?? shop.again, undefined);
  assert.deepEqual(shop.models, [near, usual]);
  await run(d.phone);
  await until(
    'it is over',
    () => d.rows("SELECT id FROM occurrences WHERE state = 'nothing_to_do'").length === 1,
  );
  assert.deepEqual(
    d.script.seen.map((s) => ({ provider: s.provider, model: s.model })),
    [second, main],
  );
  // Without a list of its own it has what its bot has, and code alone asks nobody.
  await app.put(daily('news'));
  assert.deepEqual((await app.one('news')).models, [usual]);
  await app.put(automation({ slug: 'tide' }));
  const tide = await app.one('tide');
  assert.deepEqual([tide.models, tide.again?.models], [undefined, undefined]);
  assert.ok(!(tide.again?.text ?? '').includes('Asks:'));
});
