import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, WishesAnswer } from '../../../proto/gen/ts/index.ts';
import { canBuild } from '../../../daemon/src/tools/not-yet.ts';
import type { Tool } from '../../../daemon/src/tools/types.ts';
import { textOf } from '../../../daemon/test/support/loop-lab.ts';
import type { Seen, Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import { fakeTool, words } from '../../../daemon/test/support/tool-start.ts';
import { wholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';

const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
const notYet = {
  trips: {
    ...{ kind: 'not_built', what: 'There are no trips yet.', nearest: 'A table can show the plan.' },
    ...{ lane: 'L24', build: 'system' },
  },
  lend: {
    ...{ kind: 'not_allowed', what: 'Nothing is lent out. You can change that in Settings.' },
    nearest: 'It can tell you who asked.',
  },
  door: {
    ...{ kind: 'needs_you', what: 'The door has to be opened by hand once.' },
    nearest: 'It waits, and goes on when it is open.',
  },
  road: {
    kind: 'no_route',
    what: 'The road and the ferry were tried.',
    nearest: 'You can send the address.',
  },
} as const satisfies Tool['notYet'];
type Row = keyof typeof notYet;
const ROWS = Object.keys(notYet) as Row[];

/** It says to the owner what the tool has said, as the rules of every bot have it. */
function model(seen: Seen): Turn {
  const text = textOf(seen);
  const asked = [...text.matchAll(/Please: (\w+)/g)].at(-1)?.[1] ?? '';
  const since = text.slice(text.lastIndexOf('Please: '));
  const said = /unsupported \(\w+\): [^"]*/.exec(since)?.[0];
  return said === undefined
    ? call('desk', { op: 'go', text: asked })
    : { events: [{ text: said.replaceAll('\\n', ' ') }, { stop: 'end' }] };
}

test('OJ30: one request for each kind of “not yet”: why, the nearest thing, one offer to build, and nothing said to be done', async (t) => {
  const desk = fakeTool(
    'desk',
    { go: { does: (args) => words('', { notYet: args['text'] as string }) } },
    { notYet },
  );
  const d = await wholeDaemon(t, model, { tools: [desk] });
  const thread = await d.thread();
  const ask = async (row: Row): Promise<string> => {
    const { runId } = await d.phone.send(thread, `Please: ${row}`);
    assert.equal(await d.settled(runId as string), 'succeeded', d.lines.slice(-8).join(''));
    const [said] = d.rows("SELECT blocks FROM messages WHERE run_id = ? AND role = 'bot'", runId as string);
    return (JSON.parse(String(said?.['blocks'])) as { text: string }[]).map((b) => b.text).join(' ');
  };
  for (const row of ROWS) {
    const said = await ask(row);
    const { kind, what, nearest } = notYet[row];
    assert.ok(said.startsWith(`unsupported (${kind}): ${what}`), said);
    assert.ok(said.includes(`The nearest thing: ${nearest}`), said);
    assert.equal(said.includes('Offer once to build a system'), row === 'trips', said);
    assert.doesNotMatch(said, /\b(?:done|soon)\b/i);
  }
  assert.ok(!(await ask('trips')).includes('Offer'), 'the offer comes once');

  // The owner's list has what is not built, twice asked for, and none of the others.
  const { wishes } = (await d.phone.call('GET', '/wishes')) as unknown as WishesAnswer;
  assert.deepEqual(
    wishes.map(({ kind, tool, operation, lane, count }) => ({ kind, tool, operation, lane, count })),
    [{ kind: 'not_built', tool: 'desk', operation: 'go', lane: 'L24', count: 2 }],
  );
  assert.ok(!JSON.stringify(wishes).includes('Please'));
  assert.deepEqual(
    d.rows("SELECT DISTINCT status FROM steps WHERE tool = 'desk'").map((r) => r['status']),
    ['failed'],
    'no step says that it was done',
  );
});

test('OJ30: the daemon as it ships offers a job for what a job can do and a system for what a system can, each once', async (t) => {
  const asks = (seen: Seen): Turn => {
    const text = textOf(seen);
    const since = text.slice(text.lastIndexOf('Please: '));
    const said = /unsupported \(\w+\): [^"]*/.exec(since)?.[0];
    if (said !== undefined) return { events: [{ text: said.replaceAll('\\n', ' ') }, { stop: 'end' }] };
    return call('desk', { op: since.startsWith('Please: watch') ? 'watch' : 'go' });
  };
  // House rules now ship. Keep two distinct unsupported operations and the real builders behind both offers.
  const watch = {
    kind: 'not_built',
    what: 'There are no fare alerts yet.',
    lane: 'L24',
    build: 'job',
  } as const;
  const desk = fakeTool(
    'desk',
    {
      watch: { does: () => words('', { notYet: 'watch' }) },
      go: { does: () => words('', { notYet: 'trips' }) },
    },
    { notYet: { ...notYet, watch } },
  );
  const d = await wholeDaemon(t, asks, { tools: [desk] });
  for (const part of ['scheduler', 'skills', 'systems', 'house'])
    assert.equal(await d.host.need(part), 'ready');
  assert.deepEqual([canBuild('job'), canBuild('skill'), canBuild('system')], [true, true, true]);
  const thread = await d.thread();
  const ask = async (what: string): Promise<string> => {
    const { runId } = await d.phone.send(thread, `Please: ${what}`);
    assert.equal(await d.settled(runId as string), 'succeeded', d.lines.slice(-8).join(''));
    const [said] = d.rows("SELECT blocks FROM messages WHERE run_id = ? AND role = 'bot'", runId as string);
    return (JSON.parse(String(said?.['blocks'])) as { text: string }[]).map((b) => b.text).join(' ');
  };
  const alert = await ask('watch');
  assert.ok(alert.startsWith(`unsupported (not_built): ${watch.what}`), alert);
  assert.match(alert, /Offer once to build a job that does it\./);
  assert.ok(!(await ask('watch')).includes('Offer'), 'the offer comes once');
  const trips = await ask('trips');
  assert.ok(trips.includes(notYet.trips.what) && trips.includes(notYet.trips.nearest), trips);
  assert.match(trips, /Offer once to build a system that does it\./);
  assert.ok(!(await ask('trips')).includes('Offer'), 'the offer comes once');
});
