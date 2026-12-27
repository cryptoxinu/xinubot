import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { AutomationRef, Json, JsonObject, TaskRecord } from '@xinu/proto';
import type { Validator } from '@xinu/proto/validator';
import * as fits from '@xinu/proto/validators';
import { foldUsage } from '../../src/engine/usage-months.ts';
import type { Automation } from '../../src/scheduler/automation.ts';
import { automationApp } from '../support/automation-app.ts';
import { WHY, automation, every } from '../support/automations.ts';
import { calls, says, textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { putBot } from '../support/put-bot.ts';
import { Refused, type ScriptedDevice } from '../support/scripted-client.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { pairAtHost, right, signs } from '../support/strangers.ts';
import { refused } from '../support/two-models.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

// The pages "Routines" and "What bots do for each other" (L25b, rules 33 to 37), each with the routes that it reads and
// writes, as the owner's phone calls them.

const HOUR = 60 * 60_000;

async function read<T>(d: WholeDaemon, path: string, valid: Validator<T>): Promise<T> {
  const body: unknown = await d.phone.call('GET', path);
  assert.ok(valid(body), `${path}: ${JSON.stringify(valid.faults)}`);
  return body;
}

async function routines(t: TestContext, turns: Turn[] = []) {
  const d = await wholeDaemon(t, turns);
  assert.equal(await d.host.need('scheduler'), 'ready', d.lines.slice(-8).join(''));
  // Twelve hours from now, so that no clock starts one while the test runs.
  const hour = new Date(d.host.clock.now() + 12 * HOUR).getUTCHours();
  const daily = (slug: string, prompt = 'Look at the shop.'): Automation =>
    automation({ slug, prompt, why: WHY, trigger: every(`0 ${hour} * * *`, 'UTC') });
  return { d, app: automationApp(d.phone), daily };
}
const on = (d: WholeDaemon): unknown[] =>
  d.rows('SELECT slug FROM automations WHERE enabled = 1 ORDER BY slug').map((r) => r['slug']);
/** What has begun, by a clock or by hand. */
const begun = (d: WholeDaemon): number =>
  d.rows('SELECT id FROM occurrences').length + d.rows('SELECT id FROM runs').length;

test('daemon.work_views: two routines start with one signature, and one that changed after it was shown does not', async (t) => {
  const { d, app, daily } = await routines(t);
  for (const slug of ['mail', 'news', 'shop']) await app.put(daily(slug));
  const { automations } = await read(d, '/automations', fits.validateAutomationsAnswer);
  // Those that a new bot brings along are off, and no signature was asked for them here.
  const ours = automations.filter((a) => a.waiting !== undefined);
  assert.deepEqual(ours.map((a) => a.slug).sort(), ['mail', 'news', 'shop']);
  const shown = (slug: string): AutomationRef => {
    const sheet = automations.find((a) => a.slug === slug)?.waiting;
    assert.ok(sheet !== undefined, `${slug} waits for the owner`);
    for (const part of ['Look at the shop.', WHY]) assert.ok(sheet.text.includes(part), sheet.text);
    return sheet.ref;
  };
  const [mail, news, shop] = [shown('mail'), shown('news'), shown('shop')];

  const changed = await app.put(daily('shop', 'Look at the other shop.'));
  assert.notEqual(changed.ref.digest, shop.digest);
  await assert.rejects(app.enable(mail, news, shop), refused('approval_mismatch'));
  assert.deepEqual(on(d), [], 'all of a sheet, or nothing');

  await assert.rejects(d.phone.change('POST', '/automations/enable', {}), refused('needs_approval'));
  const { enabled } = await app.enable(mail, news);
  assert.deepEqual(
    (enabled as { slug: string }[]).map((x) => x.slug),
    ['mail', 'news'],
  );
  assert.deepEqual(on(d), ['mail', 'news']);
  await assert.rejects(app.enable(shop), refused('approval_mismatch'), 'nor alone');
  await app.enable(changed.ref);
  assert.deepEqual(on(d), ['mail', 'news', 'shop']);
  assert.equal(begun(d), 0, 'a signature starts nothing before its time');
});

test('daemon.work_views: a saved change runs nothing and waits, and the version that was signed goes on', async (t) => {
  const { d, app, daily } = await routines(t, [says('Three lamps are left.')]);
  await app.enable((await app.put(daily('shop'))).ref);

  // The editor starts from the file in force. Nothing else has all of one that is on and asks for nothing.
  const path = 'bots/primary/automations/shop/automation.json';
  const calm = await app.one('shop');
  assert.deepEqual([calm.waiting, calm.again], [undefined, undefined]);
  const file = await read(d, `/home/file?path=${encodeURIComponent(path)}`, fits.validateHomeFile);
  const now = JSON.parse(file.text) as Automation;
  assert.equal(now.prompt, 'Look at the shop.');
  const saved = await app.put({ ...now, priority: 'high', stopAfterResults: 3 });
  assert.equal(saved.free, false);

  const both = await app.one('shop');
  assert.deepEqual([both.approvedVersion, both.version, both.enabled], [1, 2, true]);
  assert.deepEqual(both.waiting?.ref, saved.ref);
  assert.deepEqual(
    [both.waiting?.automation['priority'], both.waiting?.automation['stopAfterResults'], both.priority],
    ['high', 3, 'normal'],
  );
  assert.equal(begun(d), 0);

  // "Run now" is for the version that was signed, also while another one waits.
  await app.run('shop');
  const ended = (): unknown[] =>
    d.rows("SELECT state FROM occurrences WHERE state NOT IN ('due', 'running')").map((r) => r['state']);
  await until('it is over', () => ended().length === 1);
  assert.deepEqual(ended(), ['nothing_to_do'], 'it said something, and had no result to tell of');
  assert.equal(d.script.seen.length, 1);
  await app.enable(saved.ref);
  const after = await app.one('shop');
  assert.deepEqual([after.approvedVersion, after.priority, after.waiting], [2, 'high', undefined]);
});

test('daemon.work_views: of two devices that began from one version the second save is refused, and the first stands', async (t) => {
  const { d, app, daily } = await routines(t);
  await app.enable((await app.put(daily('shop'))).ref);
  const mac = await pairAtHost(d);
  const save = async (by: ScriptedDevice, a: Automation, more: JsonObject): Promise<number> => {
    const answer: unknown = await by.change('PUT', `/automations/primary/${a.slug}`, {
      ...{ automation: a as unknown as Json, ...more },
    });
    assert.ok(fits.validateAutomationPutAnswer(answer));
    return answer.ref.version;
  };
  const has = (version: number) => (e: unknown) => {
    assert.ok(e instanceof Refused && e.code === 'conflict', String(e));
    assert.deepEqual(e.answer.body['details'], { reason: 'changed', version });
    return true;
  };
  for (const by of [d.phone, mac]) assert.equal((await automationApp(by).one('shop')).version, 1);

  const first = { ...daily('shop'), priority: 'high' as const };
  const op = { clientOpId: 'save-the-first', baseVersion: 1 };
  assert.equal(await save(d.phone, first, op), 2);
  const second = daily('shop', 'Look at the other shop.');
  const stands = async (): Promise<void> => {
    const { version, waiting } = await automationApp(mac).one('shop');
    assert.deepEqual(
      [version, waiting?.ref.version, waiting?.automation['priority'], waiting?.automation['prompt']],
      [2, 2, 'high', 'Look at the shop.'],
    );
  };
  await assert.rejects(save(mac, second, { baseVersion: 1 }), has(2));
  await stands();
  assert.equal(await save(d.phone, first, op), 2, 'the same save once more is no second one');
  await stands();

  // Who has seen both goes on from the one that is there. An older app names none, and is taken as before.
  assert.equal(await save(mac, second, { baseVersion: 2 }), 3);
  assert.equal(await save(d.phone, first, {}), 4);
  // A new one begins from nothing, and only once.
  await assert.rejects(save(mac, daily('mail'), { baseVersion: 1 }), has(0));
  assert.equal(await save(mac, daily('mail'), { baseVersion: 0 }), 1);
  await assert.rejects(save(d.phone, daily('mail', 'Read it.'), { baseVersion: 0 }), has(1));
  assert.equal((await app.one('shop')).approvedVersion, 1, 'nothing of this was signed');
  assert.equal(begun(d), 0);
});

test('daemon.work_views: with other rights of its bot a routine stands still until it is signed anew', async (t) => {
  const { d, app, daily } = await routines(t);
  const { ref } = await app.put(daily('shop'));
  await app.enable(ref);
  await signs(d, d.phone, right('primary.mode', 'read_only'));
  const { again, holds } = await app.one('shop');
  assert.ok(again !== undefined && again.ref.digest !== ref.digest, 'its page says what to sign');
  assert.deepEqual(holds, []);
  await assert.rejects(app.run('shop'), refused('conflict'));
  await assert.rejects(app.enable(ref), refused('approval_mismatch'));
  await app.enable(again.ref);
  assert.equal((await app.one('shop')).again, undefined);
  assert.equal(begun(d), 0);
});

test('daemon.work_views: each reason why one stands still is named, and the end of one leaves the other', async (t) => {
  const { d, app, daily } = await routines(t);
  await app.enable((await app.put(daily('shop'))).ref);
  await app.state('shop', 'pause');
  const its = { bot: 'primary', slug: 'shop' };
  d.store.tx((tx) => {
    d.host.port('holds').add(tx, its, 'unread');
  });
  const both = await app.one('shop');
  assert.deepEqual(
    both.holds.map((h) => h.cause),
    ['owner', 'unread'],
  );
  assert.equal(both.holdWords?.length, 2);
  await assert.rejects(app.run('shop'), refused('conflict'));

  await app.enable(both.again?.ref ?? assert.fail('a signature ends the pause'));
  const one = await app.one('shop');
  assert.deepEqual(
    one.holds.map((h) => h.cause),
    ['unread'],
  );
  assert.deepEqual(one.holdWords, both.holdWords?.slice(1));
  await assert.rejects(app.run('shop'), refused('conflict'), 'the other one still counts');
  assert.equal(begun(d), 0);
});

test('daemon.work_views: "Stop" on the board ends the task and its run, and leaves the one beside it', async (t) => {
  const isAda = (seen: Seen): boolean => seen.head.some((h) => h.body.includes('Ada watches prices.'));
  const never: Turn = { events: [{ stall_ms: 10 * HOUR }, { stop: 'end' }] };
  const primary = (text: string): Turn => {
    if (text.includes('tool_result')) return says('Ada has it.');
    const body = text.includes('the trains') ? 'Watch the trains.' : 'Watch the lamps.';
    return calls({ name: 'task', args: { op: 'handoff', bot: 'ada', body } });
  };
  const d = await wholeDaemon(t, (seen) => (isAda(seen) ? never : primary(textOf(seen))));
  const tail = (): string => d.lines.slice(-10).join('');
  for (const part of ['bots', 'delegation']) assert.equal(await d.host.need(part), 'ready', tail());
  d.store.tx((tx) => {
    putBot(d.host, tx, {
      ...{ slug: 'ada', spaces: ['personal'], soul: 'Ada watches prices.\n', at: d.host.clock.now() },
    });
  });
  for (const what of ['the lamps', 'the trains'])
    assert.equal(await d.ask(await d.thread(), `Have Ada watch ${what}.`), 'succeeded', tail());

  const board = async (query = ''): Promise<TaskRecord[]> =>
    (await read(d, `/tasks${query}`, fits.validateTasksPage)).tasks;
  await until('both are at work', () => d.rows("SELECT id FROM tasks WHERE state = 'claimed'").length === 2);
  const claimed = await board('?state=claimed');
  assert.deepEqual(
    claimed.map((k) => [k.fromBot, k.toBot, typeof k.leaseUntil, typeof k.threadId]),
    claimed.map(() => ['primary', 'ada', 'number', 'string']),
  );
  const [first, second] = claimed;
  assert.ok(first !== undefined && second !== undefined);

  const stop = (id: string): Promise<JsonObject> => d.phone.change('POST', `/tasks/${id}/cancel`);
  const answer: unknown = await stop(first.id);
  assert.ok(fits.validateTaskAnswer(answer));
  assert.deepEqual([answer.task.id, answer.task.state], [first.id, 'cancelled']);
  assert.equal(await d.settled(first.claimedBy ?? ''), 'cancelled', 'and its run with it');

  assert.deepEqual(
    (await board('?state=claimed')).map((k) => k.id),
    [second.id],
  );
  assert.deepEqual(
    (await board('?state=cancelled&bot=ada')).map((k) => k.id),
    [first.id],
  );
  const [other] = d.rows('SELECT state FROM runs WHERE id = ?', second.claimedBy ?? '');
  assert.equal(other?.['state'], 'running');
  // The board of an open app moves with what the phone is told.
  await d.phone.sync();
  const told = d.phone
    .applied()
    .filter((e) => e.type === 'task.changed')
    .map((e) => (e.payload as unknown as { task: Json }).task as unknown as TaskRecord)
    .filter((k) => k.id === first.id);
  assert.equal(told.at(-1)?.state, 'cancelled');

  await stop(second.id);
  assert.equal(await d.settled(second.claimedBy ?? ''), 'cancelled');
  await assert.rejects(stop('tsk_01JZ0000000000000000000009'), refused('not_found'));
});

test('daemon.work_views: the board says what a task has cost as the ledger has it, and nothing where that has nothing', async (t) => {
  const isAda = (seen: Seen): boolean => seen.head.some((h) => h.body.includes('Ada watches prices.'));
  const ada = (text: string): Turn =>
    text.includes('the trains')
      ? { events: [{ stall_ms: 10 * HOUR }, { stop: 'end' }] }
      : says('Three lamps are left.');
  const primary = (text: string): Turn => {
    if (text.includes('tool_result')) return says('It is noted.');
    if (text.includes('Remember'))
      return calls({ name: 'task', args: { op: 'create', title: 'Buy a lamp', body: 'A green one.' } });
    const body = text.includes('the trains') ? 'Watch the trains.' : 'Count the lamps.';
    return calls({ name: 'task', args: { op: 'handoff', bot: 'ada', body } });
  };
  const d = await wholeDaemon(t, (seen) => (isAda(seen) ? ada : primary)(textOf(seen)));
  const tail = (): string => d.lines.slice(-10).join('');
  for (const part of ['bots', 'delegation']) assert.equal(await d.host.need(part), 'ready', tail());
  d.store.tx((tx) => {
    putBot(d.host, tx, {
      ...{ slug: 'ada', spaces: ['personal'], soul: 'Ada watches prices.\n', at: d.host.clock.now() },
    });
  });
  for (const text of ['Have Ada count the lamps.', 'Have Ada watch the trains.', 'Remember to buy a lamp.'])
    assert.equal(await d.ask(await d.thread(), text), 'succeeded', tail());
  const states = (): unknown[] => d.rows('SELECT state FROM tasks ORDER BY state').map((r) => r['state']);
  await until('one is done and one at work', () => states().join() === 'claimed,done,open');

  const spent = async (state: string): Promise<TaskRecord['spent']> => {
    const [task, ...more] = (await read(d, `/tasks?state=${state}`, fits.validateTasksPage)).tasks;
    assert.ok(task !== undefined && more.length === 0, state);
    return task.spent;
  };
  const [work] = d.rows(
    "SELECT r.id AS run, sum(u.cost_micro) AS cost, max(u.estimated) AS estimated FROM runs r JOIN usage u ON u.run_id = r.id WHERE r.link = 'handoff'",
  );
  const cost = Number(work?.['cost']);
  assert.ok(cost > 0);
  const known = { costMicro: cost, ...(work?.['estimated'] === 1 ? { estimated: true } : {}) };
  assert.deepEqual(await spent('done'), known, 'its own run alone, and not that of the bot that gave it');
  assert.equal(await spent('claimed'), undefined, 'nothing of it is settled yet');
  assert.equal(await spent('open'), undefined, 'a bot keeps this one for itself');

  // Old usage goes into the totals of the months. The cost stays, and nobody can check it any more.
  d.store.tx((tx) => {
    const now = d.host.clock.now();
    assert.ok(foldUsage(tx, String(work?.['run']), { before: now + HOUR, zone: 'UTC', now }));
  });
  assert.deepEqual(await spent('done'), { costMicro: cost, estimated: true });
});
