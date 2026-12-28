import assert from 'node:assert/strict';
import { test } from 'node:test';
import { textOf } from '../support/loop-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

/** What the owner says, and words that stand in the steps of that skill alone. */
const WISHES = {
  'checked-research': ['fact check this for me', /web_check\.check/],
  'follow-up': ['who still owes me an answer', /Who wrote last\?/],
  'learn-a-subject': ['quiz me and help me study for my exam', /Comes back after/],
  'meeting-preparation': ['prepare my meeting with the bank', /when to leave if it is elsewhere/],
  'show-it-well': ['show me that as a chart', /is the answer,\*\* not the subject/],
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
