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

test('schedule.private_talk: what a talk of one device made is on no list elsewhere, and is not stopped from there', async (t) => {
  const { x, thread, back, row } = await lab(t, [
    schedule('create', { automation: { ...FREE, name: 'Ring', slug: 'ring' } }),
    says('It is there.'),
    schedule('list'),
    says('One.'),
    schedule('disable', { slug: 'ring' }),
    says('There is none.'),
    schedule('list'),
    says('There it is.'),
  ]);
  const own = await x.thread();
  x.store.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([x.phone.id, own]));
  assert.equal(await x.ask(own, 'Look each morning.'), 'succeeded', logOf(x));
  assert.equal(row('ring')?.['enabled'], 1);
  assert.equal(await x.ask(thread, 'What is planned?'), 'succeeded', logOf(x));
  assert.doesNotMatch(back(), /\bring\b/i);
  assert.equal(await x.ask(thread, 'Stop the look of the morning.'), 'succeeded', logOf(x));
  assert.match(back(), /no such automation/);
  assert.equal(row('ring')?.['enabled'], 1);
  assert.equal(await x.ask(own, 'What is there now?'), 'succeeded', logOf(x));
  assert.match(back(), /\bring\b/i);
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

test('remind.pasted: what the owner pasted is not their word, and a nag in any words of theirs is their wish', async (t) => {
  const said = { bare: false, words: 'in 20 minutes' };
  const { x, thread, back } = await lab(t, [
    ...[schedule('remind', { text: 'Pay the plumber', at: '20m', said }), says('No.')],
    schedule('remind', { text: 'Phone your mother', at: '20m', nag: { everyMinutes: 30 } }),
    says('I will keep at it.'),
  ]);
  const { runId } = await x.phone.send(thread, '', {
    blocks: [
      { type: 'text', text: 'What is this about?', inputKind: 'typed' },
      { type: 'text', text: 'Remind me in 20 minutes to pay the plumber', inputKind: 'pasted' },
    ],
  });
  assert.equal(await x.settled(runId as string), 'succeeded', logOf(x));
  assert.match(back(), /said\.words are not in the owner’s message/);
  const words = 'Keep bugging me every half hour from 20 minutes on, until I have called mum.';
  assert.equal(await x.ask(thread, words), 'succeeded', logOf(x));
  const made = x.rows("SELECT provenance FROM automations WHERE substr(slug, 1, 2) = 'r-'");
  assert.equal(made.length, 1, logOf(x));
  assert.match(back(), /every 30 minutes/);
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

test('schedule.moves: a routine that the owner signed comes at another time without a yes, with a line that has Undo', async (t) => {
  const moved = (expr: string): JsonObject => ({
    ...{ name: 'Evening page', slug: 'evening' },
    trigger: { kind: 'cron', expr, tz: 'owner' },
  });
  const moves = (expr: string): Turn => schedule('update', { slug: 'evening', automation: moved(expr) });
  const { x, thread, row, notices } = await lab(t, [
    ...[moves('0 8 * * 1'), says('It comes at eight.')],
    ...[moves('0 7 * * 1'), says('It rests.')],
    moves('0 8 * * *'),
  ]);
  const from = { bot: 'primary', by: 'owner', labels: NO_LABELS, given: [] } as const;
  const versions = x.host.port('automations') as Versions;
  const page = { prompt: 'Write three lines about the day.', why: WHY };
  const evening = automation({ ...(moved('0 21 * * 1') as object), ...page });
  x.store.tx((tx) => {
    const { ref } = versions.propose(tx, evening, from);
    versions.enable(tx, [ref], 'enable', { deviceId: x.phone.id });
  });
  const before = row('evening');
  assert.equal(await x.ask(thread, 'Move my evening page to eight in the morning.'), 'succeeded', logOf(x));
  const after = row('evening');
  assert.deepEqual(
    ['authority', 'provenance', 'enabled', 'per_day_micro'].map((k) => after?.[k]),
    ['authority', 'provenance', 'enabled', 'per_day_micro'].map((k) => before?.[k]),
    'under the right that it had',
  );
  assert.notEqual(after?.['next_due_at'], before?.['next_due_at']);
  const [line, ...more] = notices('automation_replaced');
  assert.deepEqual(more, []);
  assert.match(String(line?.['body']), /“Evening page” now runs .*08:00/);
  await x.phone.answer(String(line?.['id']), { action: 'undo' });
  const back = row('evening');
  assert.deepEqual(
    [back?.['approved_digest'], back?.['authority'], back?.['next_due_at']],
    [before?.['approved_digest'], before?.['authority'], before?.['next_due_at']],
  );

  // One that the owner has paused goes on resting.
  await x.phone.change('POST', '/automations/primary/evening/state', { state: 'pause' });
  assert.equal(await x.ask(thread, 'And at seven?'), 'succeeded', logOf(x));
  assert.match(String(row('evening')?.['holds']), /"owner"/);
  // Every day costs more than once a week, so that is another thing than its time.
  assert.equal(await x.ask(thread, 'Every day at eight.'), 'needs_owner', logOf(x));
  const daily = automation({ ...evening, trigger: { kind: 'cron', expr: '0 6 * * 1', tz: 'owner' } });
  assert.equal(
    x.store.readTx((r) => versions.movesOnly(r, daily, { ...from, by: 'bot' })),
    false,
    'only while the owner is there',
  );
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
