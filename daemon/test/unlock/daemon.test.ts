import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { calls, says } from '../support/loop-lab.ts';
import { OpenApp } from '../support/open-app.ts';
import { until } from '../support/scripted-client.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { BACKGROUND, type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

// R-703 and R-704 through the whole daemon that ships: an owner who has opened their app is asked nothing, and what comes
// while it is closed waits for them.

const ROUTINE = calls({
  name: 'tool_call',
  args: {
    ...{ op: 'call', name: 'schedule', operation: 'create' },
    args: {
      automation: {
        ...{ name: 'Page', slug: 'page', prompt: 'Write three lines.', why: 'It is a daily piece.' },
        trigger: { kind: 'cron', expr: '0 21 * * *', tz: 'owner' },
      },
    },
  },
});
const textOf = (seen: Seen): string => seen.blocks.map((b) => b.text ?? '').join('\n');

/** The model of the chat makes the routine once for each order. The other one says which words order it, and `more`. */
const model =
  (more: JsonObject) =>
  (seen: Seen): Turn => {
    if (seen.model !== BACKGROUND) {
      const last = seen.blocks.at(-1);
      return (last?.text ?? '').includes('three lines each evening') ? ROUTINE : says('Fine.');
    }
    const id = /id: (\S+) \(new\)/.exec(textOf(seen))?.[1];
    if (id === undefined || !textOf(seen).includes('<act>')) return says('{}');
    return says(
      JSON.stringify({
        ordered: 'yes',
        time: 'now',
        is_set: false,
        message: id,
        receivers: [],
        ...more,
      }),
    );
  };
const ORDER = 'Write me three lines each evening at nine.';

async function lab(
  t: TestContext,
  more: JsonObject = {},
): Promise<{ d: WholeDaemon; app: OpenApp; routines: () => unknown[] }> {
  const d = await wholeDaemon(t, model(more), { background: true });
  assert.equal(await d.host.need('scheduler'), 'ready');
  return {
    d,
    app: new OpenApp(d.phone, () => d.host.clock.now()),
    // A new installation has two of its own.
    routines: () => d.rows("SELECT slug FROM automations WHERE slug = 'page'").map((r) => r['slug']),
  };
}
const asked = (d: WholeDaemon): number => d.rows("SELECT id FROM cards WHERE kind = 'approval'").length;

test('unlock.daemon: an order in the open app is done without a sheet', async (t) => {
  const { d, app, routines } = await lab(t);
  await app.open();
  const thread = await d.thread();
  const { runId } = await app.say(thread, ORDER);
  assert.equal(await d.settled(runId as string), 'succeeded', d.lines.slice(-8).join(''));
  assert.equal(asked(d), 0);
  assert.deepEqual(routines(), ['page']);
  const [a] = d.rows("SELECT authorised_by, decision FROM actions WHERE tool = 'schedule'");
  assert.equal(a?.['authorised_by'], 'policy');
  assert.match(String(a?.['decision']), /order\.session/);
});

async function readsAs(t: TestContext, more: JsonObject, end: string, sheets: number): Promise<void> {
  const { d, app } = await lab(t, more);
  await app.open();
  const { runId } = await app.say(await d.thread(), ORDER);
  assert.equal(await d.settled(runId as string), end, d.lines.slice(-8).join(''));
  assert.equal(asked(d), sheets);
}
test('unlock.daemon: an answer with a field that nobody asked for is a reading, and nobody is asked', (t) =>
  readsAs(t, { agrees_to_bot: false }, 'succeeded', 0));
test('unlock.daemon: an answer with a wrong value is none, whatever else it holds, and asks once', (t) =>
  readsAs(t, { agrees_to_bot: false, ordered: 'perhaps' }, 'needs_owner', 1));

async function waitsForThem(t: TestContext, way: string, by: string): Promise<void> {
  const { d, app, routines } = await lab(t);
  await app.open();
  const thread = await d.thread();
  const { runId, threadId } = await d.phone.send(thread, ORDER, { way });
  assert.equal(threadId, undefined, 'nothing is at work there, so it stays in its talk');
  assert.equal(await d.settled(runId as string), 'needs_owner', d.lines.slice(-8).join(''));
  assert.deepEqual(routines(), []);
  const waiting = async (): Promise<JsonObject[]> =>
    (await d.phone.call('GET', '/lock/requests'))['requests'] as JsonObject[];
  const [one, ...more] = await waiting();
  assert.equal(more.length, 0);
  assert.deepEqual([one?.['asks'], one?.['way'], (one?.['actions'] as string[]).length], [ORDER, way, 1]);
  const notices = (): string[] =>
    d.rows("SELECT body FROM cards WHERE body ->> '$.code' = 'while_closed'").map((r) => String(r['body']));
  await until(() => notices().length > 0, 'the notice');
  assert.deepEqual(
    notices().map((x) => x.includes(`asked ${by}`)),
    [true],
  );
  const again = new OpenApp(d.phone, () => d.host.clock.now());
  await again.open();
  assert.deepEqual(await again.mine(one?.['id'] as string, ORDER), { threadId: thread });
  await d.approve();
  assert.equal(await d.settled(runId as string), 'succeeded', d.lines.slice(-8).join(''));
  assert.deepEqual(routines(), ['page']);
  assert.deepEqual(await waiting(), []);
}
test('unlock.daemon: with the app closed the same order waits on a sheet, and “It was me” with one yes has it done', (t) =>
  waitsForThem(t, 'siri', 'by Siri'));
test('unlock.daemon: an order from the Watch waits as one from Siri does, and goes on by itself after the face', (t) =>
  waitsForThem(t, 'watch', 'on your Watch'));
test('unlock.daemon: a question from the Watch is answered at once', async (t) => {
  const { d, app } = await lab(t);
  await app.open();
  const { runId } = await d.phone.send(await d.thread(), 'How are you?', { way: 'watch' });
  assert.equal(await d.settled(runId as string), 'succeeded', d.lines.slice(-8).join(''));
  assert.deepEqual((await d.phone.call('GET', '/lock/requests'))['requests'], []);
});

test('unlock.daemon: with “Pause these too” nothing goes out alone while no app is open', async (t) => {
  const { d } = await lab(t);
  const sessions = d.host.port('ownerSessions');
  const alone = { rootId: 'run_none', space: 'personal' } as Parameters<typeof sessions.isPaused>[1];
  const rests = (): boolean => d.store.readTx((r) => sessions.isPaused(r, alone));
  assert.equal(rests(), false, 'the owner has chosen nothing');
  await d.phone.change('POST', '/lock/settings', {
    authority: d.phone.own({
      ...{ kind: 'lock', rev: 0, isOn: true, idleMinutes: 15, pausesStanding: true },
    }) as unknown as JsonObject,
  });
  assert.equal(rests(), true);
  await d.phone.connect();
  d.phone.presence('active');
  await until(() => !rests(), 'the app is in front of the owner');
  d.phone.presence('idle');
  await until(rests, 'it is put away');
});
