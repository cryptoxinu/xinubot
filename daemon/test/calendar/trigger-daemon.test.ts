import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, Labels } from '@xinu/proto';
import { automationApp } from '../support/automation-app.ts';
import { automation } from '../support/automations.ts';
import { calendarDaemon } from '../support/calendar-daemon.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';

const MINUTE = 60_000;
/** In UTC, where no hour comes twice, whenever this test runs. */
const at = (ms: number) => ({ at: new Date(ms).toISOString().slice(0, 16), zone: 'UTC' });

test('daemon.calendar_trigger: work set for ten minutes before a meeting starts once, and for one that was called off not at all', async (t) => {
  const turns: Turn[] = [
    {
      events: [
        { tool_call: { name: 'send_card', args: { op: 'text', markdown: 'Take the plan with you.' } } },
        { stop: 'tool_calls' },
      ],
    },
    { events: [{ text: 'Done.' }, { stop: 'end' }] },
  ];
  const x = await calendarDaemon(t, () => turns.shift(), { zone: 'Europe/Vienna' });
  const { d } = x;
  for (const part of ['scheduler', 'triggers'])
    assert.equal(await d.host.need(part), 'ready', d.lines.slice(-8).join(''));
  const book = x.calendars.book(sam);
  const now = (): number => d.host.clock.now();
  book.put({ title: 'Of before', start: at(now() + 5 * MINUTE), end: at(now() + 35 * MINUTE) });
  const account = await x.calendar('google', sam);
  const app = automationApp(d.phone);
  const made = await app.put(
    automation({
      ...{ slug: 'ready', name: 'Before a meeting', prompt: 'Say what the owner needs for it.' },
      trigger: { kind: 'calendar', account, before: true, offset: 10 },
    }),
  );
  await app.enable(made.ref);
  /** When the last look that came to its end began. */
  const looked = (): number => {
    const state = d.rows("SELECT state FROM watches WHERE source = 'calendar:calendar'")[0]?.['state'];
    return typeof state === 'string' ? ((JSON.parse(state) as JsonObject)['from'] as number) : 0;
  };
  /** So much later, and once it has looked again. */
  const later = async (minutes: number): Promise<void> => {
    const before = looked();
    await d.waited(minutes * MINUTE + 1000);
    await until('it has looked again', () => looked() > before);
  };
  const states = (): unknown[] => d.rows('SELECT state FROM occurrences ORDER BY id').map((o) => o['state']);
  await until('it knows its place', () => looked() > 0);

  const start = now() + 30 * MINUTE;
  book.put({ title: 'The offer', start: at(start), end: at(start + 30 * MINUTE) });
  const off = book.put({ title: 'Called off', start: at(start), end: at(start + 30 * MINUTE) });
  await later(6);
  off.gone = true;
  await later(6);
  assert.deepEqual([states(), d.script.seen.length], [[], 0]);
  await later(9);
  await until('the work is done', () => states().includes('done'));
  assert.deepEqual(states(), ['done'], d.lines.slice(-8).join(''));
  const given = d.script.seen.map(textOf).join('\n');
  assert.match(given, /The offer/);
  assert.doesNotMatch(given, /Called off|Of before/);
  const [card] = d.rows("SELECT labels FROM cards WHERE kind = 'text'");
  const labels = JSON.parse(String(card?.['labels'])) as Labels;
  assert.deepEqual([labels.untrusted, labels.privateSources.includes(account)], [true, true]);

  // It begins and is over, and nothing more comes of it.
  for (let n = 0; n < 3; n += 1) await later(15);
  assert.equal(states().length, 1);
  assert.deepEqual([x.calendars.writes(), d.rows('SELECT id FROM actions')], [[], []]);
});
