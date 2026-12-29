import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AutomationsAnswer, JsonObject } from '@xinu/proto';
import type { Trigger } from '../../src/scheduler/automation.ts';
import { WHY, automation } from '../support/automations.ts';
import { rest } from '../support/engine-start.ts';
import { DAY, HOUR, type SchedulerLab, schedulerLab, tells } from '../support/scheduler-lab.ts';
import type { Script } from '../support/scripted-worker.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { Feed, triggersLab, watches } from '../support/triggers-lab.ts';

interface Act {
  tool: string;
  operation: string;
  target?: JsonObject;
  facts?: JsonObject;
  state?: 'confirmed' | 'unconfirmed' | 'refused' | 'expired';
}
const ACCOUNT = 'acc_01JZZZZZZZZZZZZZZZZZZZZZZ1';
const DANA = 'dana@firm.example';
const mailTo = (...to: string[]): Act => ({
  ...{ tool: 'draft_message', operation: 'send', facts: { effect: 'external_effect' } },
  target: { channel: 'mail', account: ACCOUNT, to, cc: [], bcc: [] },
});
/** A run that did this and shows the owner nothing. */
const did =
  (lab: SchedulerLab, ...acts: Act[]): Script =>
  (ctx) => {
    ctx.commit((x) => {
      for (const { tool, operation, target = {}, facts = {}, state = 'confirmed' } of acts)
        x.prepare(
          `INSERT INTO actions (id, run_id, step_id, bot, space, tool, operation, binding, target, machine,
             payload_blob, digest, labels, facts, policy_version, decision, epoch, state, expires_at, created_at)
           VALUES (?, ?, 'stp', 'primary', 'personal', ?, ?, 1, ?, 'host', 'x', 'x', ?, ?, 1, '{"rules":[]}', 1, ?,
             0, ?)`,
        ).run([
          ...[lab.b.newId('act'), ctx.run.id, tool, operation, JSON.stringify(target)],
          ...[JSON.stringify(NO_LABELS), JSON.stringify(facts), state, lab.b.clock.now()],
        ]);
      ctx.takeInputs(x);
    });
    return { state: 'nothing_to_do' };
  };
const start = async (t: Parameters<typeof schedulerLab>[0], more = {}): Promise<SchedulerLab> => {
  const lab = await schedulerLab(t);
  await lab.make(automation({ prompt: 'Look what is new.', why: WHY, ...more }));
  return lab;
};
async function day(lab: SchedulerLab, script: Script): Promise<void> {
  lab.b.worker.next.push(script);
  await lab.pass(DAY, DAY / 4);
}
/** What the app is told of the last run of it. The bots have routines of their own beside it. */
const last = async (lab: SchedulerLab) => {
  const { automations } = await lab.b.route<AutomationsAnswer>('GET /automations');
  return (automations.find((a) => a.slug === 'shop') ?? assert.fail('it is not there')).last;
};

test('acts.sent: a run that sent something was not one with nothing to do, and the app says what went out', async (t) => {
  const lab = await start(t);
  await day(lab, did(lab, mailTo(DANA), mailTo(DANA), mailTo('kim@other.example')));
  assert.deepEqual(lab.states(), ['done']);
  assert.deepEqual((await last(lab))?.did, [
    `Sent a mail to ${DANA}, 2 times.`,
    'Sent a mail to kim@other.example.',
  ]);
});

test('acts.x: a routine that posted on X names the channel even without a recipient', async (t) => {
  const lab = await start(t);
  const target = { channel: 'x', account: ACCOUNT };
  await day(lab, did(lab, { tool: 'draft_message', operation: 'send', target }));
  assert.deepEqual((await last(lab))?.did, ['Sent a post on X.']);
});

test('acts.other: any other act outside counts too, and the first three are named', async (t) => {
  const lab = await start(t);
  const at = (operation: string, facts: JsonObject = {}): Act => ({ tool: 'calendar', operation, facts });
  const people = { recipients: [{ account: ACCOUNT, handle: DANA }] };
  await day(lab, did(lab, at('create', people), at('move'), at('delete'), at('answer'), at('invite')));
  assert.deepEqual(lab.states(), ['done']);
  assert.deepEqual((await last(lab))?.did, [
    `Did something outside: calendar, create, for ${DANA}.`,
    'Did something outside: calendar, move.',
    'Did something outside: calendar, delete.',
    'And 2 more.',
  ]);
});

test('acts.none: what was denied, ran out, was only read or stayed at home is no act outside', async (t) => {
  const lab = await start(t);
  await day(
    lab,
    did(
      lab,
      { ...mailTo(DANA), state: 'refused' },
      { ...mailTo(DANA), state: 'expired' },
      { tool: 'mail', operation: 'read', facts: { effect: 'read' } },
      { tool: 'schedule', operation: 'pause', facts: { effect: 'internal_write' } },
    ),
  );
  assert.deepEqual(lab.states(), ['nothing_to_do']);
  assert.equal((await last(lab))?.did, undefined);
});

test('acts.unknown: one that nobody can confirm may have gone, and that is what the app says', async (t) => {
  const lab = await start(t);
  await day(lab, did(lab, { ...mailTo(DANA), state: 'unconfirmed' }));
  assert.deepEqual(
    lab.all().map((o) => [o.state, o.reason]),
    [['failed', 'outcome_unknown']],
  );
  assert.deepEqual((await last(lab))?.did, [`May have sent a mail to ${DANA}.`]);
});

test('acts.purged: of an act whose content was deleted the kind alone is left', async (t) => {
  const lab = await start(t);
  await day(lab, did(lab, { ...mailTo(DANA), target: { purged: 'tmb_1' }, facts: {} }));
  assert.deepEqual((await last(lab))?.did, ['Sent a message.']);
});

test('acts.unread: there is nothing to open, so it is held back for no reading and stops after no result', async (t) => {
  const lab = await start(t, { stopAfterResults: 1 });
  for (let i = 0; i < 4; i++) await day(lab, did(lab, mailTo(DANA)));
  assert.deepEqual(lab.states(), ['done', 'done', 'done', 'done']);
  const { unread, holds, enabled } = lab.stored('shop');
  assert.deepEqual([unread, holds, enabled], [0, [], true]);
});

test('acts.offer: work that sends each day is not offered as a check, and work that finds nothing is', async (t) => {
  const offers = (lab: SchedulerLab): number =>
    lab.b.cards('proposal').filter((c) => JSON.stringify(c.body['oneLine']).includes('A check in code'))
      .length;
  const sends = await start(t);
  for (let i = 0; i < 11; i++) await day(sends, did(sends, mailTo(DANA)));
  assert.equal(offers(sends), 0);
  const finds = await start(t);
  for (let i = 0; i < 11; i++) await day(finds, did(finds));
  assert.equal(offers(finds), 1);
});

test('acts.changed: what went out stays done when what fired it holds no more', async (t) => {
  const car = new Feed();
  const lab = await triggersLab(t, { 'registered:places': car });
  const trigger: Trigger = {
    ...{ kind: 'event_source', source: { type: 'registered', name: 'places', params: {} } },
    ...{ extract: { type: 'text' }, state: 'changed', cooldown: 0 },
  };
  await lab.make(watches('car', trigger, { prompt: 'Say when to bring it back.' }));
  car.holds = (keys, when) => ({ keys: when === 'start' ? keys : [] });
  const both: Script = async (ctx) => {
    await did(lab, mailTo(DANA))(ctx);
    return tells('Bring the car back by six.')(ctx);
  };
  for (const [key, script] of [
    ['one', both],
    ['two', tells('Bring it back by eight.')],
  ] as const) {
    lab.b.worker.next.push(script);
    car.add(key);
    await lab.tell('registered:places');
    await lab.pass(HOUR);
  }
  await rest();
  assert.deepEqual(
    lab.all('car').map((o) => [o.state, o.reason]),
    [
      ['done', 'changed'],
      ['gated_out', 'changed'],
    ],
  );
});
