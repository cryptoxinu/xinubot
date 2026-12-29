import assert from 'node:assert/strict';
import { test } from 'node:test';
import { textOf } from '../support/loop-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

/** What the owner says, and words that stand in the steps of that skill alone. */
const WISHES = {
  'checked-research': ['fact check this for me', /web_check\.check/],
  'compare-and-buy': ['which laptop should I buy', /"Buy it", "order the first one":\*\* that is the order/],
  'data-sellers': ['get my data removed from data brokers', /that is the order, for each seller on the list/],
  'follow-up': ['who still owes me an answer', /Who wrote last\?/],
  'learn-a-subject': ['quiz me and help me study for my exam', /Comes back after/],
  'meeting-preparation': ['prepare my meeting with the bank', /when to leave if it is elsewhere/],
  'morning-card': ['give me a morning briefing', /an empty one teaches them not to look/],
  'notes-to-actions': ['get the action items from these minutes', /Never give it to whoever spoke last/],
  'show-it-well': ['show me that as a chart', /is the answer,\*\* not the subject/],
  'trip-planning': [
    'plan a trip for the four of us',
    /"Book it", "take the first one":\*\* that is the order/,
  ],
  'use-and-health': ['give yourself a health check', /Never estimate one and call it a cost/],
  'week-review': ['let us do a weekly review', /open promises, next week, aims, done/],
} as const satisfies Record<string, readonly [string, RegExp]>;

const load = (name: string): Turn => ({
  events: [
    {
      tool_call: {
        name: 'tool_call',
        args: { op: 'call', name: 'skill', operation: 'load', args: { name } },
      },
    },
    { stop: 'tool_calls' },
  ],
});
const done: Turn = { events: [{ text: 'All right.' }, { stop: 'end' }] };

test('daemon.starters: each new skill is offered at the wish that means it, and its steps reach the bot', async (t) => {
  const names = Object.keys(WISHES);
  const d = await wholeDaemon(
    t,
    names.flatMap((name) => [load(name), done]),
  );
  assert.equal(await d.host.need('skills'), 'ready', d.lines.slice(-8).join(''));
  for (const [i, [name, [wish, step]]] of Object.entries(WISHES).entries()) {
    assert.equal(await d.ask(await d.thread(), wish), 'succeeded', d.lines.slice(-8).join(''));
    const [, loaded = ''] = d.script.seen.slice(2 * i).map(textOf);
    assert.ok(d.server.calls()[2 * i]?.body.includes(`${name}: `), `${name} has its line in the index`);
    const found = await d.host.port('skills').find('primary', 'personal', wish);
    assert.ok(
      found.some((f) => f.name === name),
      name,
    );
    assert.ok(loaded.includes(`builtin:${name}`), name);
    assert.match(loaded, step, name);
  }
  d.script.check();
});
