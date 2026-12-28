import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerJob } from '../../src/scheduler/registries.ts';
import { automation, every } from '../support/automations.ts';
import { DAY, HOUR, MINUTE, NINE, type SchedulerLab, schedulerLab } from '../support/scheduler-lab.ts';

const REPORT = { result: 'report', text: 'It is there.' };
const log = (lab: SchedulerLab) =>
  lab.b.read((r) => r.prepare('SELECT * FROM attention_log ORDER BY id').all([]));

test('notify.cap: eight of a day speak, the last is known as such, and the ninth is a card', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => REPORT;
  await lab.make(automation({ trigger: every('5 * * * *') }));
  // Nobody opens any of them, and that is another rule.
  for (let n = 0; n < 9; n++) {
    await lab.pass(HOUR);
    lab.b.tx((x) => x.prepare('UPDATE automations SET unread_count = 0').run([]));
  }
  assert.equal(lab.told('text').length, 9);
  assert.equal(lab.pushes.sent.length, 8);
  assert.deepEqual(
    log(lab).map((x) => [x['channel'], x['reason']]),
    [...Array.from({ length: 7 }, () => ['notify', null]), ['notify', 'last'], ['card', 'cap']],
  );
  const now = lab.b.clock.now();
  for (const kind of ['approval', 'challenge', 'sign_in', 'device'])
    assert.deepEqual(lab.pushes.ask({ kind }, 'time_sensitive', now), {
      as: 'send',
      level: 'time_sensitive',
    });
  const question = (asked: boolean) =>
    lab.pushes.ask({ kind: 'question', id: `q_${asked}`, asked }, 'time_sensitive', now)?.as;
  assert.deepEqual([question(true), question(false)], ['send', 'card'], 'the owner began that run');
  assert.equal(lab.pushes.ask({ kind: 'draft' }, 'time_sensitive', now)?.as, 'card', 'no run waits for it');
  const safety = { kind: 'notice', class: 'audit_broken' };
  assert.equal(lab.pushes.ask(safety, 'time_sensitive', now)?.as, 'send');
  assert.equal(lab.pushes.ask({ kind: 'notice', class: 'credit_low' }, 'active', now)?.as, 'card');
  const late = { kind: 'notice', class: 'outcome_not_done', id: 'late', asked: true };
  assert.equal(lab.pushes.ask(late, 'active', now)?.as, 'card');
  // The next day begins anew.
  assert.equal(lab.pushes.ask({ kind: 'result', id: 'later' }, 'active', NINE + DAY)?.as, 'send');
});

test('notify.quiet: what comes at night is told in one line in the morning, and the reminder of the owner rings', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => REPORT;
  const reminders = lab.b.port('reminders');
  lab.b.tx((x) =>
    reminders.make(
      x,
      { text: 'Lock the door', when: { at: '2027-01-18T23:30' }, space: 'personal', slug: 'r-door' },
      {
        bot: 'primary',
        by: 'owner',
        labels: { spaces: [], private: false, untrusted: false, privateSources: [] },
        given: [],
      },
    ),
  );
  await lab.make(automation({ trigger: every('0 1,3 * * *') }));
  await lab.pass(13 * HOUR + 59 * MINUTE, 30 * MINUTE);
  assert.deepEqual(lab.pushes.sent, []);
  await lab.pass(8 * HOUR, 10 * MINUTE);
  assert.deepEqual(lab.pushes.kinds(), ['reminder'], 'half past eleven was their own wish');
  assert.equal(lab.pushes.held.length, 2);
  assert.deepEqual(lab.notices('held_summary'), []);
  await lab.pass(2 * MINUTE, MINUTE);
  assert.deepEqual(lab.notices('held_summary'), [
    'Two things came while it was quiet. They are in your inbox.',
  ]);
  assert.deepEqual(lab.pushes.kinds(), ['reminder', 'held_summary']);
  assert.ok(
    log(lab).every((x) => !JSON.stringify(x).includes('It is there')),
    'no word of any of them',
  );
});

test('notify.quiet: that something was not done after all waits for the morning, whoever began the work', async (t) => {
  const lab = await schedulerLab(t);
  const ask = (code: string, id: string, at: number) =>
    lab.pushes.ask({ kind: 'notice', class: code, id, asked: true }, 'active', at)?.as;
  const night = NINE + 14 * HOUR;
  assert.equal(ask('outcome_not_done', 'by day', NINE), 'send');
  assert.equal(ask('outcome_not_done', 'at night', night), 'hold');
  // Somebody asks who writes, and only the owner answers that. Another question of a bot waits for the morning.
  const asks = (id: string, more = {}) =>
    lab.pushes.ask({ kind: 'question', id, asked: false, ...more }, 'time_sensitive', night)?.as;
  assert.deepEqual([asks('who', { class: 'who_writes' }), asks('other')], ['send', 'hold']);
  assert.equal(ask('budget_reached', 'their work stands still', night), 'send');
  await lab.pass(MINUTE);
});

test('remind.quiet: at night and with the cap full the owner’s own reminder rings, and one of a bot waits', async (t) => {
  const lab = await schedulerLab(t);
  const both = (name: string, at: string): void =>
    lab.b.tx((x) => {
      for (const by of ['owner', 'bot'] as const)
        lab.b.port('reminders').make(
          x,
          { text: `${name} of the ${by}`, when: { at }, space: 'personal', slug: `r-${name}-${by}` },
          {
            ...{ bot: 'primary', by, provenance: by === 'owner' ? 'user' : 'bot', given: [] },
            labels: { spaces: [], private: false, untrusted: false, privateSources: [] },
          },
        );
    });
  both('tea', '2027-01-18T15:00');
  both('run', '2027-01-19T06:30');
  for (let n = 0; n < 8; n++)
    assert.equal(lab.pushes.ask({ kind: 'result', id: `r_${n}` }, 'active', NINE)?.as, 'send');
  const rang = (): unknown[] => {
    const texts = new Map(lab.b.cards('reminder').map((c) => [`card:${c.id}`, c.body['text']]));
    return lab.pushes.sent.map((s) => texts.get(s.subject));
  };
  await lab.pass(6 * HOUR + MINUTE, MINUTE * 7);
  assert.deepEqual(rang(), ['tea of the owner']);
  await lab.pass(15 * HOUR + 30 * MINUTE, 10 * MINUTE);
  assert.deepEqual(rang(), ['tea of the owner', 'run of the owner']);
  assert.equal(lab.pushes.held.length, 1);
  assert.equal(lab.told('reminder').length, 4, 'each of them is a card');
});

test('notify.any_hour: a job of code for an hour that comes at night rings, six times a day at most, and none that a bot made', async (t) => {
  let n = 0;
  const lab = await schedulerLab(t, {
    wire: () =>
      registerJob('car', () => Promise.resolve({ result: 'report', text: `Car ${(n += 1)}.` }), {
        describe: () => [{ text: 'Tells of a car.' }],
        anyHour: true,
      }),
  });
  const job = { runner: 'car', params: {} };
  const high = { job, priority: 'high' as const };
  await lab.make(automation({ slug: 'mine', trigger: every('0,10,20,30,40,50 1,2 * * *'), ...high }));
  await lab.make(automation({ slug: 'theirs', trigger: every('5 1 * * *'), ...high }));
  lab.b.tx((x) => x.prepare("UPDATE automations SET provenance = 'bot' WHERE slug = 'theirs'").run([]));
  await lab.pass(20 * HOUR, 10 * MINUTE);
  assert.equal(lab.told('text').length, 13, 'each of them is a card');
  assert.equal(lab.pushes.kinds().filter((k) => k === 'text').length, 6);
});

test('notify.ceiling: how loud a piece of work may be, and no louder', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => REPORT;
  for (const notify of ['push', 'inbox', 'log', 'brief'] as const)
    await lab.make(
      automation({
        slug: `by-${notify}`,
        trigger: every('0 12 * * *'),
        delivery: { space: 'personal', notify },
      }),
    );
  await lab.pass(3 * HOUR + MINUTE, MINUTE);
  assert.equal(lab.told('text').length, 4);
  assert.equal(lab.pushes.sent.length, 2, 'the loud one, and the one for a morning card that is not near');
  assert.deepEqual(
    log(lab)
      .map((x) => x['reason'])
      .filter((x) => x === 'ceiling'),
    ['ceiling', 'ceiling'],
  );
});

test('attention.again: whatever was decided for an item stays, also after a crash', async (t) => {
  const lab = await schedulerLab(t);
  const night = NINE + 14 * HOUR;
  assert.equal(lab.pushes.ask({ kind: 'result', id: 'one' }, 'active', night)?.as, 'hold');
  assert.equal(lab.pushes.ask({ kind: 'result', id: 'one' }, 'active', night + 12 * HOUR)?.as, 'hold');
  assert.equal(lab.pushes.ask({ kind: 'result', id: 'two' }, 'active', NINE)?.as, 'send');
  await lab.pass(MINUTE);
  await lab.b.crash();
  assert.equal(lab.pushes.ask({ kind: 'result', id: 'one' }, 'active', NINE)?.as, 'hold');
  assert.equal(lab.pushes.ask({ kind: 'result', id: 'two' }, 'active', night)?.as, 'send');
  assert.equal(log(lab).length, 2, 'one row for each decision');
});
