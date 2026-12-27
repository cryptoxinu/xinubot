import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReminderAnswer } from '@xinu/proto';
import { ownerActed } from '../../src/gateway/owner-act.ts';
import { WHY, automation, every } from '../support/automations.ts';
import { rest } from '../support/engine-start.ts';
import { usage } from '../support/mandate-lab.ts';
import { DAY, HOUR, MINUTE, NINE, type SchedulerLab, schedulerLab } from '../support/scheduler-lab.ts';
import type { Script } from '../support/scripted-worker.ts';
import { NO_LABELS } from '../support/temp-store.ts';

const count = (lab: SchedulerLab, table: string): number =>
  Number(lab.b.read((r) => r.prepare(`SELECT count(*) AS n FROM ${table}`).get([]))?.['n']);
const local = (at: number): string =>
  Temporal.Instant.fromEpochMilliseconds(at)
    .toZonedDateTimeISO('Europe/Berlin')
    .toPlainDateTime()
    .toString({ smallestUnit: 'minute' });
const makes = (
  lab: SchedulerLab,
  text: string,
  at: number,
  by: 'route' | 'words',
): Promise<ReminderAnswer> =>
  by === 'route'
    ? lab.b.route('POST /reminders', {
        body: { clientOpId: `op-${text.replaceAll(' ', '-')}`, bot: 'primary', text, at: local(at) },
      })
    : // What the tool does with the words of the owner's own message.
      Promise.resolve(
        lab.b.tx((x) =>
          lab.b
            .port('reminders')
            .make(
              x,
              { space: 'personal', text, when: { at: local(at) } },
              { ...{ bot: 'primary', by: 'bot', labels: NO_LABELS, given: [] }, provenance: 'user' },
            ),
        ),
      );

test('remind.costs_nothing: two hundred that the owner worded come, each once, without a model or a yes', async (t) => {
  const lab = await schedulerLab(t);
  for (let i = 0; i < 100; i++) {
    await makes(lab, `Of the route ${i}`, NINE + HOUR + (i % 50) * MINUTE, 'route');
    await makes(lab, `Of the words ${i}`, NINE + HOUR + (i % 50) * MINUTE, 'words');
  }
  await lab.pass(3 * HOUR, 5 * MINUTE);
  const cards = lab.told('reminder');
  assert.deepEqual([cards.length, new Set(cards).size], [200, 200]);
  assert.equal(lab.pushes.kinds().filter((k) => k === 'reminder').length, 200, 'no quiet hour and no cap');
  assert.deepEqual([lab.runs(), count(lab, 'usage'), count(lab, 'approvals')], [[], 0, 0]);
  assert.deepEqual(lab.b.cards('approval'), []);
  assert.equal(count(lab, 'proposals'), 0);
});

test('idle.still_day: a day on which nothing happens costs nothing and tells one thing', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = (j) =>
    j.script.source.startsWith('gate') ? { wake: false, state: 'as it was' } : { result: 'nothing' };
  const gate = { language: 'sh', source: 'gate' } as const;
  for (let i = 0; i < 9; i++)
    await lab.make(
      automation({ slug: `watch-${i}`, trigger: every('*/15 * * * *'), prompt: 'Say it.', gate }),
    );
  for (let i = 0; i < 10; i++)
    await lab.make(automation({ slug: `code-${i}`, trigger: every(`${i} */3 * * *`) }));
  await lab.make(
    automation({ slug: 'morning', brief: true, prompt: 'Write.', trigger: every('30 7 * * *'), why: WHY }),
  );
  for (let i = 0; i < 30; i++) await makes(lab, `Later ${i}`, NINE + (3 + i) * DAY, 'route');
  await lab.pass(DAY, 15 * MINUTE);
  assert.ok(lab.scripts.seen.length > 9 * 90, `${lab.scripts.seen.length} looks`);
  assert.deepEqual([lab.runs(), count(lab, 'usage'), count(lab, 'runs')], [[], 0, 0]);
  assert.deepEqual(lab.pushes.kinds(), ['digest'], 'the morning card, and that is all');
  assert.deepEqual([lab.notices(), lab.told('reminder'), lab.told('text')], [[], [], []]);
});

/** A run that was billed this much. */
const billed =
  (dollars: number): Script =>
  (ctx) => {
    ctx.commit((x) => void ctx.takeInputs(x));
    const micro = dollars * 1_000_000;
    const held = ctx.budget.reserve({
      ...{ runId: ctx.run.id, stepId: 'stp_1', attempt: 1, amountMicro: micro, priceVersion: 1 },
    });
    assert.ok(held.ok, JSON.stringify(held));
    ctx.budget.settle(held.id, usage(micro));
    return { state: 'nothing_to_do' };
  };

test('idle.away: who comes back after two days is told once, in one line, what went on and what it cost', async (t) => {
  const lab = await schedulerLab(t);
  const act = (): void => lab.b.tx((x) => ownerActed(x, lab.b.phone.deviceId, lab.b.clock.now()));
  act();
  lab.scripts.answer = () => ({ wake: true, context: 'New.' });
  const gate = { language: 'sh', source: 'gate' } as const;
  const costs = { letters: 0.04, shop: 0.03, news: 0.02, weather: 0.01 };
  const at = Object.keys(costs);
  for (const [i, slug] of at.entries())
    await lab.make(
      automation({
        ...{ slug, name: `The ${slug}`, gate, prompt: 'Look.' },
        trigger: every(`${i} 12 * * *`),
      }),
    );
  lab.b.worker.usual = (ctx) => {
    const slug = ctx.run.automation as keyof typeof costs;
    return billed(costs[slug])(ctx);
  };
  await lab.pass(2 * DAY, 30 * MINUTE);
  assert.deepEqual(lab.notices('away_report'), [], 'nobody is there yet');
  act();
  await rest();
  assert.deepEqual(lab.notices('away_report'), [
    'You were away for 2 days. Meanwhile a model worked in 8 runs, for 0.20 dollars. Most of it: ' +
      '“The letters” (0.08 dollars), “The shop” (0.06 dollars), “The news” (0.04 dollars).',
  ]);
  act();
  await lab.pass(HOUR);
  act();
  assert.equal(lab.notices('away_report').length, 1);
  assert.equal(lab.pushes.kinds().filter((k) => k === 'away_report').length, 1);
});

test('idle.away: the shared cost line says nothing of what a private talk had asked for', async (t) => {
  const lab = await schedulerLab(t);
  const { b } = lab;
  const act = (): void => b.tx((x) => ownerActed(x, b.phone.deviceId, b.clock.now()));
  act();
  const threadId = b.thread('personal');
  b.tx((x) => x.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([b.phone.deviceId, threadId]));
  lab.scripts.answer = () => ({ wake: true, context: 'New.' });
  const gate = { language: 'sh', source: 'gate' } as const;
  for (const [slug, hour] of [
    ['ring', 12],
    ['gift', 13],
  ] as const)
    await lab.make(
      automation({
        ...{ slug, name: `Buy the ${slug}`, gate, prompt: 'Look.' },
        trigger: every(`0 ${hour} * * *`),
      }),
      { by: 'bot', provenance: 'user', threadId },
    );
  await lab.make(
    automation({ slug: 'news', name: 'The news', gate, prompt: 'Look.', trigger: every('0 14 * * *') }),
  );
  b.worker.usual = billed(0.01);
  await lab.pass(2 * DAY, HOUR);
  const stored = lab.stored('gift');
  b.tx((x) => lab.versions.remove(x, stored, { bot: 'primary', by: 'owner', labels: NO_LABELS }));
  act();
  await rest();
  assert.deepEqual(lab.notices('away_report'), [
    'You were away for 2 days. Meanwhile a model worked in 2 runs, for 0.02 dollars. Most of it: ' +
      '“The news” (0.02 dollars).',
  ]);
});

test('idle.away: a shared replacement names only its own cost', async (t) => {
  const lab = await schedulerLab(t);
  const { b } = lab;
  const act = (): void => b.tx((x) => ownerActed(x, b.phone.deviceId, b.clock.now()));
  act();
  const threadId = b.thread('personal');
  b.tx((x) => x.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([b.phone.deviceId, threadId]));
  lab.scripts.answer = () => ({ wake: true, context: 'New.' });
  const gate = { language: 'sh', source: 'gate' } as const;
  const daily = (name: string) =>
    automation({ slug: 'gift', name, gate, prompt: 'Look.', trigger: every('0 12 * * *') });
  await lab.make(daily('Secret gift'), { by: 'bot', provenance: 'user', threadId });
  b.worker.usual = billed(0.01);
  await lab.pass(DAY, HOUR);
  const stored = lab.stored('gift');
  b.tx((x) => lab.versions.remove(x, stored, { bot: 'primary', by: 'owner', labels: NO_LABELS }));
  await lab.make(daily('Shared list'));
  b.worker.usual = billed(0.02);
  await lab.pass(DAY, HOUR);
  act();
  await rest();
  assert.deepEqual(lab.notices('away_report'), [
    'You were away for 2 days. Meanwhile a model worked in 1 run, for 0.02 dollars. Most of it: ' +
      '“Shared list” (0.02 dollars).',
  ]);
});
