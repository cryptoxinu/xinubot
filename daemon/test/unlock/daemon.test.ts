import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { calls, says } from '../support/loop-lab.ts';
import { OpenApp } from '../support/open-app.ts';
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

/** The model of the chat makes the routine once for each order. The other one says which words order it. */
function model(seen: Seen): Turn {
  if (seen.model !== BACKGROUND) {
    const last = seen.blocks.at(-1);
    return (last?.text ?? '').includes('three lines each evening') ? ROUTINE : says('Fine.');
  }
  const id = /id: (\S+) \(new\)/.exec(textOf(seen))?.[1];
  if (id === undefined || !textOf(seen).includes('<act>')) return says('{}');
  return says(JSON.stringify({ ordered: true, message: id, act: 'Write', receivers: [], time: 'now' }));
}
const ORDER = 'Write me three lines each evening at nine.';

async function lab(t: TestContext): Promise<{ d: WholeDaemon; app: OpenApp; routines: () => unknown[] }> {
  const d = await wholeDaemon(t, model, { background: true });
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

test('unlock.daemon: the same order with the app closed waits, and one yes in the open app carries it out', async (t) => {
  const { d, app, routines } = await lab(t);
  await app.open();
  await app.end();
  const thread = await d.thread();
  const { runId } = await d.phone.send(thread, ORDER);
  await d.settled(runId as string);
  assert.deepEqual(routines(), []);
  assert.equal(asked(d), 0, 'and it is no sheet that whoever holds the phone could sign');
  const { held } = (await d.phone.call('GET', '/lock/held')) as { held: JsonObject[] };
  assert.deepEqual(
    held.map((h) => h['asks']),
    [ORDER],
  );
  const again = new OpenApp(d.phone, () => d.host.clock.now());
  await again.open();
  const carried = await again.carry(held[0]?.['id'] as string, ORDER);
  const [run] = d.rows('SELECT run_id FROM messages WHERE id = ?', carried['messageId'] as string);
  assert.equal(await d.settled(String(run?.['run_id'])), 'succeeded', d.lines.slice(-8).join(''));
  assert.deepEqual(routines(), ['page']);
});

test('unlock.daemon: with “Pause these too” nothing goes out alone while no app is open', async (t) => {
  const { d, app } = await lab(t);
  const sessions = d.host.port('ownerSessions');
  const alone = { rootId: 'run_none', space: 'personal' } as Parameters<typeof sessions.isPaused>[1];
  const rests = (): boolean => d.store.readTx((r) => sessions.isPaused(r, alone));
  assert.equal(rests(), false, 'the owner has chosen nothing');
  await d.phone.change('POST', '/lock/settings', {
    authority: d.phone.own({
      ...{ kind: 'lock', isOn: true, idleMinutes: 15, alsoPin: false, passcode: false, pausesStanding: true },
    }) as unknown as JsonObject,
  });
  assert.equal(rests(), true);
  await app.open();
  assert.equal(rests(), false);
  await app.end();
  assert.equal(rests(), true);
});
