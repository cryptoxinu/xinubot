import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { PushBody, Today } from '@xinu/proto';
import type { Automation } from '../../src/scheduler/automation.ts';
import { automationApp } from '../support/automation-app.ts';
import { WHY, automation, every } from '../support/automations.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { proofLines } from '../support/fake-mail/index.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { calls, says, textOf } from '../support/loop-lab.ts';
import { connectMail, mailWorld, mayConnect, signIn, switchMail } from '../support/mail-daemon.ts';
import { until, untilTold } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { fakeTool, words } from '../support/tool-start.ts';
import { type Alone, DAY, HOUR, MINUTE, alone } from './lab.ts';

// What begins by itself does so with no device connected (R-707): by the clock, by what comes, and after a time at which this
// Mac was asleep or off.

const FOUND = 'The shop has three lamps left.';
/** Each piece of work shows one card, and is over. */
function shows(markdown = FOUND): () => Turn {
  let asked = 0;
  return () =>
    asked++ % 2 === 0 ? calls({ name: 'send_card', args: { op: 'text', markdown } }) : says('Done.');
}
const daily = (o: Partial<Automation> = {}): Automation =>
  automation({ prompt: 'Look at the shop.', why: WHY, ...o });
/** With a routine that the owner has signed in the app, which is gone since. */
async function routine(t: TestContext, o: Partial<Automation> = {}): Promise<Alone> {
  const x = await alone(t, shows());
  await automationApp(x.d.phone).on(daily(o));
  x.d.phone.close();
  return x;
}
const notices = (x: Alone, code: string): string[] =>
  x.d
    .rows("SELECT body ->> '$.text' AS text FROM cards WHERE kind = 'notice' AND body ->> '$.code' = ?", code)
    .map((c) => String(c['text']));

test('alone.clock: a routine works at each of its times though nobody opens a result, each comes as a push, and all is there on opening', async (t) => {
  const x = await routine(t);
  const DAYS = 12;
  const results = async () => (await x.heard()).filter((p) => p.body === FOUND);
  for (let day = 1; day <= DAYS; day += 1) {
    assert.equal(await x.comes('shop'), 'done', `day ${day}`);
    // A push lasts a day. Let this one reach the closed phone before jumping to tomorrow.
    await untilTold(`the result of day ${day}`, async () => (await results()).length >= day).catch(() =>
      assert.fail(`day ${day}: ${x.why()}`),
    );
    await x.sent();
    assert.equal((await results()).length, day, 'one for each');
    const [row] = x.d.rows("SELECT holds FROM automations WHERE slug = 'shop'");
    assert.equal(row?.['holds'], '[]', `unopened results must not pause the routine on day ${day}`);
  }
  assert.equal(notices(x, 'automation_unread').length, 1, 'it is asked once whether it is still wanted');

  await x.d.phone.resume();
  const shop = await automationApp(x.d.phone).one('shop');
  assert.deepEqual([shop.enabled, shop.holds, shop.unread], [true, [], DAYS]);
  const cards = x.d.phone
    .applied()
    .filter((e) => e.type === 'card.created' && JSON.stringify(e).includes(FOUND));
  assert.equal(cards.length, DAYS, 'and each is in the talk');
  const today = (await x.d.phone.call('GET', '/today')) as unknown as Today;
  assert.deepEqual(
    today.parts.find((p) => p.name === 'done')?.rows.map((r) => r.title),
    [`${DAYS} pieces of work were done by itself since you were last here`],
  );
});

for (const [name, sleeps] of [
  ['asleep', (x: Alone, ms: number) => x.d.waited(ms)],
  ['off', (x: Alone, ms: number) => x.restarts(ms)],
] as const)
  test(`alone.${name}: times that came while the Mac was ${name} are made up for once and told of, and the next comes as usual`, async (t) => {
    const x = await routine(t);
    assert.equal(await x.comes('shop'), 'done');
    await sleeps(x, 3 * DAY + 5 * HOUR);
    assert.deepEqual(await x.over('shop', 2), ['done', 'done'], x.why());
    assert.equal(notices(x, 'automation_late').length, 1);
    assert.match(notices(x, 'automation_late')[0] ?? '', /It runs now, once for all 3 times\./);
    assert.equal(await x.comes('shop'), 'done');
    assert.deepEqual(await x.over('shop', 3), ['done', 'done', 'done']);
    assert.equal(notices(x, 'automation_late').length, 1);
  });

test('alone.question: what a routine asks at night is asked in the morning and waits without an end, and its next times do the rest', async (t) => {
  const shown: string[] = [];
  let isOver = false;
  const x = await alone(t, (seen) => {
    const last = textOf(seen);
    if (isOver) {
      isOver = false;
      return says('Done.');
    }
    const text = last.includes('not_asked')
      ? 'Two lamps are left. Which shop is still open.'
      : /status\W+answered\W+option\W+The market/.test(last)
        ? 'The lamp comes from the market.'
        : null;
    if (text === null)
      return calls({
        name: 'ask_owner',
        args: { op: 'ask', prompt: 'Which shop?', options: ['The market', 'The mill'] },
      });
    isOver = true;
    shown.push(text);
    return calls({ name: 'send_card', args: { op: 'text', markdown: text } });
  });
  const { d } = x;
  const quiet = daily({ trigger: every('0 3 * * *'), delivery: { space: 'personal', notify: 'inbox' } });
  await automationApp(d.phone).on(quiet);
  d.phone.close();
  const nextTime = async (): Promise<void> => {
    const at = Number(d.rows("SELECT next_due_at AS at FROM automations WHERE slug = 'shop'")[0]?.['at']);
    await d.waited(at - d.host.clock.now() - MINUTE);
    await d.waited(MINUTE + 1000);
  };
  const asking = () => d.rows("SELECT id, run_id FROM cards WHERE kind = 'question' AND state = 'open'");
  const questions = async (): Promise<number> =>
    (await x.heard()).filter((p) => p.kind === 'question').length;

  await nextTime();
  await x.reaches('it asks', () => d.rows("SELECT 1 FROM runs WHERE needs = 'question'").length === 1);
  const [asked] = asking();
  await d.waited(3 * HOUR);
  assert.equal(await questions(), 0, 'nobody is woken');
  await d.waited(HOUR);
  await x.hears((p) => p.kind === 'question');
  assert.deepEqual(notices(x, 'held_summary'), [], 'it is told as itself');

  const DAYS = 9;
  for (let day = 1; day <= DAYS; day += 1) {
    await nextTime();
    await x.reaches(`day ${day}`, () => shown.length === day && !isOver);
    await x.d.settled(String(d.rows('SELECT id FROM runs ORDER BY id DESC LIMIT 1')[0]?.['id']));
  }
  assert.deepEqual([asking(), await questions()], [[asked], 1], 'one question, and it was asked once');
  await d.phone.answer(String(asked?.['id']), { option: 'The market' });
  assert.equal(await d.settled(String(asked?.['run_id']), 'needs_owner'), 'succeeded', x.why());
  assert.equal(shown.at(-1), 'The lamp comes from the market.');
});

test('alone.long_routine: a routine with many steps over many hours goes to its end, and its result reaches the closed phone', async (t) => {
  const PARTS = 40;
  let done = 0;
  const desk = fakeTool('desk', {
    read: {
      does: () => {
        x.d.later(HOUR / 4);
        return words(`Part ${++done} is read.`);
      },
    },
  });
  const show = shows();
  const x = await alone(
    t,
    () => (done < PARTS ? calls({ name: 'desk', args: { op: 'read', n: done } }) : show()),
    { tools: [desk] },
  );
  const money = { perRunMicro: 5_000_000, perDayMicro: 5_000_000 };
  await automationApp(x.d.phone).on(daily({ tools: ['desk'], budget: money }));
  x.d.phone.close();
  assert.equal(await x.comes('shop'), 'done', x.why());
  assert.equal(done, PARTS);
  await x.hears((p) => p.body === FOUND);
});

test('alone.stuck_routine: one that brings nothing new ends without a question, the closed phone hears of it once, and its next time comes', async (t) => {
  let isStuck = true;
  const desk = fakeTool('desk', { read: { does: () => words('The same page.') } });
  const show = shows();
  const x = await alone(t, () => (isStuck ? calls({ name: 'desk', args: { op: 'read' } }) : show()), {
    tools: [desk],
  });
  await automationApp(x.d.phone).on(daily({ tools: ['desk'] }));
  x.d.phone.close();
  const told = async (): Promise<number> =>
    (await x.heard()).filter((p) => p.body.includes('is tried again at its next time')).length;
  assert.equal(await x.comes('shop'), 'failed', x.why());
  await x.hears((p) => p.body.includes('is tried again at its next time'));
  assert.equal(await x.comes('shop'), 'failed', x.why());
  assert.deepEqual(
    [notices(x, 'automation_failed').length, await told()],
    [1, 1],
    'the first time, and once',
  );
  isStuck = false;
  assert.equal(await x.comes('shop'), 'done', x.why());
  assert.deepEqual(notices(x, 'long_work_waits'), []);
});

test('alone.mail: a mail that comes starts the work for it, and its result reaches the closed phone', async (t) => {
  const web = await startFixtureWeb(t);
  const world = mailWorld(web);
  const x = await alone(t, shows('Dana wants the key.'), { web, rules: mayConnect });
  const { d } = x;
  assert.equal(await d.host.need('triggers'), 'ready');
  const { mail: account } = await connectMail(d, world, 'google', sam);
  await switchMail(d, account, 'starts_work');
  await automationApp(d.phone).on(
    automation({
      ...{ slug: 'dana', name: 'Mail of Dana', prompt: 'Say in one line what Dana wants.', tools: ['mail'] },
      trigger: {
        ...{ kind: 'message', account },
        filter: [{ field: 'from', op: 'equals', value: 'dana@firm.example' }],
      },
    }),
  );
  await until(
    'it knows its place',
    () => d.rows("SELECT 1 FROM watches WHERE source = 'message:mail' AND state ->> '$.at' > 0").length > 0,
  );
  d.phone.close();
  world.mails.box(sam).put({
    ...{ at: d.host.clock.now() + 10_000, subject: 'The key', text: 'Where is the key?' },
    headers: proofLines('google', 'firm.example'),
  });
  await d.waited(MINUTE + 1000);
  assert.deepEqual(await x.over('dana', 1), ['done'], x.why());
  await x.hears((p) => p.body === 'Dana wants the key.');
});

test('alone.replaced_provider: a new order while the model is away does not resume the old work', async (t) => {
  const x = await alone(t, [
    { events: [{ error: { code: 'provider_capacity', retryAfterMs: 5 * HOUR } }] },
    says('The old work went on.'),
  ]);
  const { d } = x;
  const app = automationApp(d.phone);
  await app.on(daily());
  await x.due('shop');
  const waiting = () => d.rows("SELECT id FROM runs WHERE needs = 'limit' AND wait_ref = 'provider'");
  await x.reaches('it waits for the provider', () => waiting().length === 1);
  const id = String(waiting()[0]?.['id']);
  await app.on(daily({ prompt: 'Look at the garden.' }));
  await d.waited(5 * HOUR + MINUTE);
  await until('it leaves the wait', () => !['running', 'needs_owner'].includes(x.run(id).state));
  assert.deepEqual([x.run(id).state, x.run(id).reason], ['cancelled', 'outdated']);
});

test('alone.late_model: a model that is away after a late answer delays the work for hours, and it is done then', async (t) => {
  const show = shows();
  let asked = 0;
  const x = await alone(t, () => {
    asked += 1;
    if (asked === 1)
      return calls({ name: 'ask_owner', args: { op: 'ask', prompt: 'Which shop?', options: ['A', 'B'] } });
    if (asked === 2) return { events: [{ error: { code: 'provider_capacity', retryAfterMs: 5 * HOUR } }] };
    return show();
  });
  const { d } = x;
  await automationApp(d.phone).on(daily({ trigger: every('0 11 * * 5') }));
  d.phone.close();
  await x.due('shop');
  await x.reaches('it asks', () => d.rows("SELECT 1 FROM runs WHERE needs = 'question'").length === 1);
  await d.waited(2 * DAY);
  const [card] = d.rows("SELECT id FROM cards WHERE kind = 'question' AND state = 'open'");
  await d.phone.answer(String(card?.['id']), { option: 'A' });
  await until('it waits for a model', () => d.rows("SELECT 1 FROM runs WHERE needs = 'limit'").length === 1);
  await d.waited(5 * HOUR + MINUTE);
  assert.deepEqual(await x.over('shop', 1), ['done'], x.why());
  await x.hears((p) => p.body === FOUND);
});

test('alone.sign_in: a routine whose account needs a sign-in holds up no other time, and goes on by itself after it', async (t) => {
  const web = await startFixtureWeb(t);
  const world = mailWorld(web);
  let account = '';
  const show = shows('Dana wants the key.');
  const reads = (): Turn => {
    const ref = { channel: 'mail', account, threadId: 't-1', messageId: 'm-1' };
    return calls({ name: 'tool_call', args: { op: 'call', name: 'mail', operation: 'read', args: { ref } } });
  };
  let hasRead = false;
  const x = await alone(
    t,
    (seen) => {
      hasRead ||= textOf(seen).includes('Where is the key?');
      return hasRead ? show() : reads();
    },
    { web, rules: mayConnect },
  );
  const { d } = x;
  const { suite, mail } = await connectMail(d, world, 'google', sam);
  account = mail;
  const at = d.host.clock.now() - HOUR;
  world.mails.box(sam).put({ id: 'm-1', thread: 't-1', at, subject: 'The key', text: 'Where is the key?' });
  await automationApp(d.phone).on(daily({ tools: ['mail'] }));
  world.auth.google.end(sam);
  d.phone.close();
  const states = () => d.rows('SELECT state, reason FROM occurrences ORDER BY id').map((o) => o['state']);
  const DAYS = 3;
  for (let day = 1; day <= DAYS; day += 1) {
    await x.due('shop');
    await x.reaches(`day ${day}`, () => {
      const waits = d.rows("SELECT 1 FROM runs WHERE state = 'needs_owner' AND needs = 'sign_in'");
      return states().length === day && waits.length === 1;
    });
  }
  await x.hears((p) => p.kind === 'sign_in');
  await signIn(d, world.auth.google, sam, suite);
  await x.reaches('it goes on by itself', () => states().at(-1) === 'done');
  await x.hears((p) => p.body === 'Dana wants the key.');
});

test('alone.reminder: a reminder and an alarm that no phone has set come to the closed phone, also when the Mac was off at their time', async (t) => {
  const x = await alone(t, []);
  const app = automationApp(x.d.phone);
  await app.remind({ text: 'Water the plants', at: '20m' });
  await app.remind({ text: 'Catch the flight', at: '40m', alarm: true });
  x.d.phone.close();
  await x.d.waited(19 * MINUTE);
  await x.d.waited(MINUTE + 1000);
  await x.hears((p) => p.body === 'Water the plants');
  await x.restarts(HOUR);
  const isThere = (): boolean => x.d.rows("SELECT 1 FROM cards WHERE kind = 'reminder'").length === 2;
  for (const end = performance.now() + 30_000; !isThere() && performance.now() < end;) await x.d.waited(5000);
  await x.hears((p) => p.body === 'Catch the flight');
  assert.deepEqual(
    (await x.heard()).filter((p) => p.kind === 'reminder').map((p) => p.body),
    ['Water the plants', 'Catch the flight'],
    'each once',
  );
});

test('alone.told: the end of an order reaches a closed phone and a sleeping Mac once each, good or bad, and stands in the talk', async (t) => {
  const x = await alone(t, [says('The room is free.'), { events: [{ error: { code: 'provider_auth' } }] }]);
  const mac = await x.mac();
  const good = await x.orders('Is the room free?');
  assert.equal(await x.d.settled(good), 'succeeded', x.why());
  await x.hears((p) => p.body === 'The room is free.');
  const bad = await x.orders('And the other room?');
  assert.equal(await x.d.settled(bad), 'failed', x.why());
  await x.hears((p) => p.body === 'It stopped before it was done.');
  const ends = (shown: PushBody[]): string[] => shown.filter((p) => p.kind === 'answer').map((p) => p.body);
  const phone = ends(await x.heard());
  assert.equal(phone.length, 2, JSON.stringify(await x.heard()));
  const shown = await mac();
  await until('the Mac is awake and shows both', () => ends(shown()).length >= 2);
  assert.deepEqual(ends(shown()), phone);
  await x.d.phone.resume();
  const said = JSON.stringify(x.d.phone.applied().filter((e) => e.type === 'message.created'));
  assert.match(said, /The room is free\./);
  assert.match(said, /This could not be finished/);
});

test('alone.stops: “stop everything” ends the order at work and holds each routine at once, and a routine is paused at once', async (t) => {
  let done = 0;
  const desk = fakeTool('desk', { read: { does: () => words(`Part ${++done} is read.`) } });
  const x = await alone(t, () => calls({ name: 'desk', args: { op: 'read', n: done } }), { tools: [desk] });
  const app = automationApp(x.d.phone);
  await app.on(daily());
  const id = await x.orders('Read on until I stop you.');
  await until('it is at work', () => done >= 2);
  await x.d.phone.change('POST', '/pause', {});
  await until('it stands', () => !['queued', 'running'].includes(x.run(id).state)).catch(() =>
    assert.fail(x.why()),
  );
  const stood = done;
  await x.d.waited(2 * DAY);
  assert.deepEqual([done, x.d.rows("SELECT 1 FROM runs WHERE source = 'automation'").length], [stood, 0]);
  await app.state('shop', 'pause');
  await x.d.phone.change('POST', '/resume', {
    authority: x.d.phone.own({ kind: 'resume' }) as never,
  });
  await x.d.waited(2 * DAY);
  assert.equal(x.d.rows("SELECT 1 FROM runs WHERE source = 'automation'").length, 0, 'the owner holds it');
  assert.deepEqual(
    (await app.one('shop')).holds.map((h) => h.cause),
    ['owner'],
  );
});

test('alone.killed: the daemon is killed in the middle of an order, and the next one brings it to its end, each part once', async (t) => {
  let hangs = true;
  let shown = 0;
  const x = await alone(
    t,
    (seen) => {
      if (seen.blocks.some((b) => b.type === 'tool_result')) {
        if (hangs) return { events: [{ stall_ms: 1000 }, { stop: 'end' }] };
        return says('It is all there.');
      }
      shown += 1;
      return calls({ name: 'send_card', args: { op: 'text', markdown: 'The first half.' } });
    },
    // It stands still, so what waits for it is never answered. A daemon of its own process has the time of the machine.
    { modelClock: new FakeClock(), clockOff: 0 },
  );
  const { d } = x;
  const thread = await d.thread();
  const first = await d.asProcess();
  const { runId } = await d.phone.send(thread, 'Show me the first half, then the rest.');
  d.phone.close();
  await until('it is in the middle', () => d.script.seen.length >= 2, 60_000);
  first.child.kill('SIGKILL');
  assert.equal((await first.ended).signal, 'SIGKILL');
  hangs = false;
  const before = d.script.seen.length;
  const second = await d.asProcess();
  // Nobody has opened the app, and it goes on.
  await until('it has gone on', () => d.script.seen.length > before, 60_000);
  await d.phone.resume();
  assert.equal(await d.settled(runId as string), 'succeeded', second.lines().slice(-8).join('\n'));
  await second.helper.call('daemon.shutdown', {});
  await second.ended;
  assert.equal(shown, 1);
  assert.equal(
    d.rows("SELECT 1 FROM cards WHERE kind = 'text'").length,
    1,
    'the first half is not shown twice',
  );
  assert.equal(
    d.rows("SELECT 1 FROM messages WHERE role = 'bot' AND blocks LIKE '%It is all there%'").length,
    1,
  );
});
