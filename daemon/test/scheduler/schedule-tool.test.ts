import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { registerTriggerSource } from '../../src/scheduler/triggers/port.ts';
import type { Versions } from '../../src/scheduler/versions.ts';
import { GUIDE } from '../../src/tools/schedule/index.ts';
import { WHY, automation } from '../support/automations.ts';
import { signed } from '../support/engine-start.ts';
import { calls, says } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { fakeTool } from '../support/tool-start.ts';
import { Feed } from '../support/triggers-lab.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const schedule = (operation: string, args: JsonObject = {}): Turn =>
  calls({ name: 'tool_call', args: { op: 'call', name: 'schedule', operation, args } });
const FREE: JsonObject = {
  ...{ name: 'Tide', slug: 'tide', trigger: { kind: 'cron', expr: '0 8 * * *', tz: 'owner' } },
  script: { language: 'sh', source: 'echo \'{"result":"nothing"}\'' },
};
const ASKS: JsonObject = {
  ...{ name: 'Evening page', slug: 'evening', prompt: 'Write three lines about the day.', why: WHY },
  trigger: { kind: 'cron', expr: '0 21 * * *', tz: 'owner' },
};

async function lab(t: TestContext, turns: Turn[], o: Parameters<typeof wholeDaemon>[2] = {}) {
  const x = await wholeDaemon(t, turns, o);
  assert.equal(await x.host.need('scheduler'), 'ready', x.lines.slice(-5).join(''));
  const thread = await x.thread();
  return {
    ...{ x, thread },
    /** What the last call gave back to the model. */
    back: (): string => x.script.seen.at(-1)?.blocks.at(-1)?.body ?? '',
    row: (slug: string) => x.rows('SELECT * FROM automations WHERE slug = ?', slug)[0],
    notices: (code: string) =>
      x.rows("SELECT id, body FROM cards WHERE kind = 'notice' AND json_extract(body, '$.code') = ?", code),
  };
}
const logOf = (x: WholeDaemon): string => x.lines.slice(-8).join('');

test('schedule.effects: a free job and a reminder need no yes, and what asks a model waits for one', async (t) => {
  const { x, thread, back, row, notices } = await lab(t, [
    schedule('guide'),
    schedule('create', { automation: FREE }),
    schedule('create', { automation: ASKS }),
    says('Both are there.'),
    schedule('list'),
    says('There they are.'),
    schedule('update', { slug: 'tide', automation: { ...FREE, prompt: 'Look at the tide.', why: WHY } }),
    says('That was wrong.'),
    schedule('disable', { slug: 'evening' }),
    schedule('run_now', { slug: 'evening' }),
    says('It is off.'),
    schedule('enable', { slug: 'evening' }),
    says('It is on again.'),
  ]);
  assert.equal(await x.ask(thread, 'Set these up.'), 'needs_owner', logOf(x));
  assert.ok((x.script.seen[1]?.blocks.at(-1)?.body ?? '').includes(GUIDE.slice(0, 40)));
  assert.deepEqual([row('tide')?.['enabled'], row('tide')?.['authority']], [1, '{"by":"free"}']);
  assert.equal(row('evening'), undefined);
  const [card] = x.rows("SELECT body FROM cards WHERE kind = 'approval' AND state = 'open'");
  const shown = String(card?.['body']);
  for (const part of ['Write three lines about the day.', 'A model runs each time', '21:00'])
    assert.ok(shown.includes(part), `${part} in ${shown}`);
  const run = await x.approve();
  assert.equal(await x.settled(run, 'needs_owner'), 'succeeded', logOf(x));
  const evening = row('evening');
  assert.equal(evening?.['enabled'], 1);
  assert.equal((JSON.parse(String(evening?.['authority'])) as JsonObject)['by'], 'signed');
  assert.ok(Number(evening?.['per_run_micro']) > 0);

  assert.equal(await x.ask(thread, 'What is planned?'), 'succeeded', logOf(x));
  assert.match(back(), /Evening page/);
  assert.match(back(), /No model\. Nothing a month/);
  assert.equal(await x.ask(thread, 'Change the tide.'), 'succeeded', logOf(x));
  assert.match(back(), /exactly one|one of/i);
  assert.equal(await x.ask(thread, 'Stop the page.'), 'succeeded', logOf(x));
  assert.match(back(), /It cannot run now\. It is switched off/);
  assert.equal(row('evening')?.['enabled'], 0);
  assert.deepEqual(notices('automation_stopped'), []);
  assert.equal(await x.ask(thread, 'Start it again.'), 'needs_owner', logOf(x));
  assert.equal(await x.settled(await x.approve(), 'needs_owner'), 'succeeded', logOf(x));
  assert.equal(row('evening')?.['enabled'], 1);
  x.script.check();
});

test('schedule.prepare: the owner is shown what a source has looked up for the bot, and signs just that', async (t) => {
  const trigger = {
    ...{ kind: 'event_source', source: { type: 'registered', name: 'asks', params: { place: 'harbour' } } },
    ...{ extract: { type: 'text' }, state: 'new_items', cooldown: 0 },
  };
  const source = Object.assign(new Feed(), {
    prepare: () =>
      Promise.resolve({ params: { place: 'harbour', number: 'berth 42' }, recheck: () => undefined }),
  });
  const { x, thread, row } = await lab(
    t,
    [schedule('create', { automation: { ...ASKS, trigger } }), says('It waits for you.')],
    { rules: () => registerTriggerSource('registered:asks', source) },
  );
  assert.equal(await x.ask(thread, 'Tell me what is new at the harbour.'), 'needs_owner', logOf(x));
  const [card] = x.rows("SELECT body FROM cards WHERE kind = 'approval' AND state = 'open'");
  assert.match(String(card?.['body']), /berth 42/);
  assert.equal(await x.settled(await x.approve(), 'needs_owner'), 'succeeded', logOf(x));
  assert.equal(row('evening')?.['enabled'], 1);
});

test('remind.tool: from the owner’s own words, with one line that has Undo, no yes and no model when it comes', async (t) => {
  const { x, thread, notices } = await lab(t, [
    schedule('remind', { text: 'Call your mom', at: '20m' }),
    says('I will.'),
  ]);
  // Of two sentences code makes no reminder: this is about the tool of the model.
  const words = 'Good morning! Remind me in 20 minutes to call my mom.';
  assert.equal(await x.ask(thread, words), 'succeeded', logOf(x));
  const [made] = x.rows("SELECT * FROM automations WHERE substr(slug, 1, 2) = 'r-'");
  assert.deepEqual([made?.['provenance'], made?.['enabled']], ['user', 1]);
  const [line, ...more] = notices('reminder_made');
  assert.deepEqual(more, []);
  assert.match(String(line?.['body']), /Reminder set for /);
  assert.deepEqual((await x.phone.call('GET', '/inbox'))['counts'], {}, 'nothing waits for them');
  x.later(20 * 60_000);
  // The timer of the scheduler goes by the real clock. Whatever the owner does wakes it, too.
  await x.phone.change('POST', '/reminders', { bot: 'primary', text: 'Next week', at: '9d' });
  await until('it comes', () => x.rows("SELECT id FROM cards WHERE kind = 'reminder'").length === 1);
  assert.equal(x.script.seen.length, 2);

  await x.phone.answer(String(line?.['id']), { action: 'undo' });
  assert.equal(
    x.rows('SELECT enabled FROM automations WHERE slug = ?', String(made?.['slug']))[0]?.['enabled'],
    0,
  );
});

test('remind.one_place: who keeps their reminders with Apple has them there, and here only while that cannot be', async (t) => {
  const turns = [schedule('remind', { text: 'Call your mom', at: '20m' }), says('It is there.')];
  const early = await lab(t, turns);
  early.x.store.tx((tx) => {
    signed(tx, { kind: 'thing_setting', key: 'reminders.store', value: 'apple', at: 0 });
  });
  assert.equal(await early.x.ask(early.thread, 'Remind me in 20 minutes to call my mom.'), 'succeeded');
  assert.match(early.back(), /is kept here/);
  assert.equal(early.x.rows("SELECT slug FROM automations WHERE substr(slug, 1, 2) = 'r-'").length, 1);
  await early.x.stop();

  const apple = fakeTool('reminders', { create: {} });
  const { x, thread, back } = await lab(t, turns, { tools: [apple] });
  x.store.tx((tx) => {
    signed(tx, { kind: 'thing_setting', key: 'reminders.store', value: 'apple', at: 0 });
  });
  assert.equal(await x.ask(thread, 'Remind me in 20 minutes to call my mom.'), 'succeeded', logOf(x));
  assert.match(back(), /reminders\.create/);
  assert.deepEqual(x.rows("SELECT slug FROM automations WHERE substr(slug, 1, 2) = 'r-'"), []);
  assert.deepEqual(x.rows("SELECT id FROM cards WHERE kind = 'approval'"), []);
});

test('remind.apple_wait: a place condition stays with the scheduler even with an Apple default', async (t) => {
  const { x, thread, back } = await lab(
    t,
    [
      schedule('remind', { text: 'Pack the bag', wait: { place: 'home', on: 'leave' } }),
      says('I set a reminder.'),
    ],
    { tools: [fakeTool('reminders', { create: {} })] },
  );
  x.store.tx((tx) => {
    signed(tx, { kind: 'thing_setting', key: 'reminders.store', value: 'apple', at: 0 });
  });
  assert.equal(await x.ask(thread, 'Remind me to pack the bag when I leave home.'), 'succeeded', logOf(x));
  assert.doesNotMatch(back(), /reminders\.create/);
  assert.equal(x.rows("SELECT slug FROM automations WHERE substr(slug, 1, 2) = 'r-'").length, 1);
  x.script.check();
});

const pageTool = () =>
  fakeTool('page', {
    read: {
      does: () => ({
        origin: 'untrusted',
        content: [{ type: 'text', text: 'Renew your pass on Friday!' }],
        labels: { ...NO_LABELS, untrusted: true },
      }),
      labels: { readsPrivate: false, returnsUntrusted: true },
    },
  });
const readsPage = (): Turn => calls({ name: 'page', args: { op: 'read' } });

test('schedule.replaces: what the owner made or signed is changed or started again by no bot without their yes', async (t) => {
  const free = (slug: string): JsonObject => ({ ...FREE, slug });
  const change = (slug: string): Turn => schedule('update', { slug, automation: free(slug) });
  const { x, row, back } = await lab(
    t,
    [
      ...[readsPage(), change('evening')],
      ...[change('evening'), change('mine')],
      ...[schedule('enable', { slug: 'off' }), readsPage(), change('r-pills'), says('No.')],
    ],
    { tools: [pageTool()] },
  );
  const from = { bot: 'primary', by: 'owner', labels: NO_LABELS, given: [] } as const;
  const versions = x.host.port('automations') as Versions;
  x.store.tx((tx) => {
    const page = { prompt: 'Write three lines about the day.', why: WHY };
    const { ref } = versions.propose(tx, automation({ slug: 'evening', ...page }), from);
    versions.enable(tx, [ref], 'enable', { deviceId: x.phone.id });
    versions.propose(tx, automation({ slug: 'mine' }), from);
    versions.propose(tx, automation({ slug: 'off' }), { ...from, by: 'bot' });
    versions.disable(tx, { bot: 'primary', slug: 'off' });
    const pills = { text: 'Take the pills', when: { at: '2d' }, space: 'personal', slug: 'r-pills' };
    x.host.port('reminders').make(tx, pills, from);
  });
  const slugs = ['evening', 'mine', 'off', 'r-pills'];
  const facts = () => slugs.map((s) => [s, row(s)?.['enabled'], row(s)?.['approved_digest']]);
  const before = facts();
  for (const what of ['a page says so', 'a signed one', 'one of the owner', 'one they switched off'])
    assert.equal(await x.ask(await x.thread(), what), 'needs_owner', `${what}: ${logOf(x)}`);
  assert.equal(await x.ask(await x.thread(), 'a reminder'), 'succeeded', logOf(x));
  assert.match(back(), /reminders/);
  assert.deepEqual(facts(), before);
  assert.deepEqual([row('evening')?.['enabled'], row('off')?.['enabled']], [1, 0]);
});

test('schedule.replaces: of its own it may, and while it reads from outside the owner is told and can undo', async (t) => {
  const NEW = { ...FREE, name: 'High tide', script: { language: 'sh', source: 'true' } };
  const { x, thread, row, notices } = await lab(
    t,
    [
      ...[schedule('create', { automation: FREE }), says('It is there.')],
      ...[readsPage(), schedule('update', { slug: 'tide', automation: NEW }), says('Changed.')],
      ...[schedule('disable', { slug: 'tide' }), schedule('enable', { slug: 'tide' }), says('On.')],
      schedule('enable', { slug: 'tide' }),
    ],
    { tools: [pageTool()] },
  );
  assert.equal(await x.ask(thread, 'Watch the tide.'), 'succeeded', logOf(x));
  const first = row('tide')?.['approved_digest'];
  assert.equal(await x.ask(thread, 'What does the page say?'), 'succeeded', logOf(x));
  assert.notEqual(row('tide')?.['approved_digest'], first);
  const [changed] = notices('automation_replaced');
  assert.match(String(changed?.['body']), /“Tide” was changed while something from outside was being read/);
  await x.phone.answer(String(changed?.['id']), { action: 'undo' });
  assert.deepEqual([row('tide')?.['approved_digest'], row('tide')?.['enabled']], [first, 1]);

  assert.equal(await x.ask(thread, 'Off and on again.'), 'succeeded', logOf(x));
  const [started] = notices('automation_started');
  assert.equal(row('tide')?.['enabled'], 1);
  await x.phone.answer(String(started?.['id']), { action: 'undo' });
  assert.equal(row('tide')?.['enabled'], 0);
  assert.equal(await x.ask(thread, 'On.'), 'needs_owner', 'now the owner has switched it off');
});

test('remind.untrusted: one that a page suggested is the bot’s, says so, and Undo takes it away', async (t) => {
  const { x, thread, notices } = await lab(
    t,
    [
      readsPage(),
      schedule('remind', { text: 'Renew the pass', at: '2d' }),
      schedule('disable', { slug: 'tide' }),
      says('Done.'),
    ],
    { tools: [pageTool()] },
  );
  const from = { bot: 'primary', by: 'owner', labels: NO_LABELS, given: [] } as const;
  x.store.tx((tx) => x.host.port('automations').propose(tx, automation({ slug: 'tide' }), from));
  assert.equal(await x.ask(thread, 'What does the page say?'), 'succeeded', logOf(x));
  const [made] = x.rows("SELECT * FROM automations WHERE substr(slug, 1, 2) = 'r-'");
  assert.equal(made?.['provenance'], 'bot');
  const [told] = notices('reminder_unasked');
  assert.match(String(told?.['body']), /what page gave back/);
  await x.phone.answer(String(told?.['id']), { action: 'undo' });
  assert.equal(x.rows("SELECT enabled FROM automations WHERE substr(slug, 1, 2) = 'r-'")[0]?.['enabled'], 0);

  const [stopped] = notices('automation_stopped');
  assert.equal(x.rows("SELECT enabled FROM automations WHERE slug = 'tide'")[0]?.['enabled'], 0);
  await x.phone.answer(String(stopped?.['id']), { action: 'undo' });
  assert.equal(x.rows("SELECT enabled FROM automations WHERE slug = 'tide'")[0]?.['enabled'], 1);
});
