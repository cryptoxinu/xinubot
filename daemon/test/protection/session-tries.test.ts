import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { type TestContext, test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { newKey } from '@xinu/proto/keys';
import { calls, says } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { OpenApp, typed } from '../support/open-app.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { BACKGROUND, type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

// Whoever holds the phone, or stands on the way to the daemon, against the session of the owner's open app.

const ORDER = 'Write me three lines each evening at nine.';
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
/** The model of the chat makes the routine for each order, whoever gave it. */
function model(seen: Seen): Turn {
  if (seen.model !== BACKGROUND)
    return (seen.blocks.at(-1)?.text ?? '').includes('each evening') ? ROUTINE : says('Fine.');
  const id = /id: (\S+) \(new\)/.exec(textOf(seen))?.[1];
  if (id === undefined || !textOf(seen).includes('<act>')) return says('{}');
  return says(JSON.stringify({ ordered: true, message: id, act: 'Write', receivers: [], time: 'now' }));
}
async function lab(t: TestContext) {
  const d = await wholeDaemon(t, model, { background: true });
  assert.equal(await d.host.need('scheduler'), 'ready');
  const now = (): number => d.host.clock.now();
  const app = new OpenApp(d.phone, now);
  await app.open();
  return { d, app, now, thread: await d.thread() };
}
const routines = (d: WholeDaemon): unknown[] => d.rows("SELECT slug FROM automations WHERE slug = 'page'");
const refused = (p: Promise<unknown>, code: RegExp): Promise<void> =>
  assert.rejects(p, (e: { code?: string }) => code.test(e.code ?? ''));
const NO = /bad_signature|not_paired|policy_blocked|approval|conflict|invalid|unauth|revoked/;
/** An order that is taken as words, and then has no weight: nothing is made, and it waits for the owner. */
async function waits(d: WholeDaemon, sent: Promise<JsonObject>): Promise<void> {
  const { runId } = await sent;
  await d.settled(String(runId));
  assert.deepEqual(routines(d), []);
}

test('tries.order: only the open app itself gives an order', async (t) => {
  const { d, app, now, thread } = await lab(t);
  const send = (
    session: JsonObject | undefined,
    op: string,
    text = ORDER,
    to = thread,
  ): Promise<JsonObject> =>
    d.phone.call('POST', `/threads/${to}/messages`, {
      ...{ clientOpId: op, blocks: typed(text) as unknown as Json },
      ...(session === undefined ? {} : { session }),
    });
  const proof = (op: string, text = ORDER): JsonObject => app.proof(op, thread, typed(text));

  await t.test('signed with a key that somebody made', async () => {
    const op = randomUUID();
    await refused(send(app.proof(op, thread, typed(ORDER), newKey()), op), NO);
  });
  await t.test('with words that were changed on the way', async () => {
    const op = randomUUID();
    await refused(send(proof(op, 'Good evening.'), op), NO);
  });
  await t.test('with the proof of an earlier message', async () => {
    const op = randomUUID();
    const used = proof(op, 'Good evening.');
    await send(used, op, 'Good evening.');
    await refused(send(used, randomUUID()), NO);
  });
  await t.test('in another talk than the one it was said in', async () => {
    const op = randomUUID();
    await refused(send(proof(op), op, ORDER, await d.thread()), NO);
  });
  await t.test('and of all that nothing was made', () => {
    assert.deepEqual(routines(d), []);
  });
  await t.test('with the name of a session that nobody opened', async () => {
    const op = randomUUID();
    await waits(d, send({ ...proof(op), id: randomBytes(18).toString('base64url') }, op));
  });
  await t.test('with no session, as from the lock screen', async () => {
    await waits(d, send(undefined, randomUUID()));
  });
  await t.test('while the same words out of the open app are carried out at once', async () => {
    const { runId } = await app.say(thread, ORDER);
    assert.equal(await d.settled(String(runId)), 'succeeded', d.lines.slice(-8).join(''));
    assert.equal(routines(d).length, 1);
  });
  assert.ok(now() > 0);
});

test('tries.open: nobody opens the app but the owner', async (t) => {
  const { d, app, now } = await lab(t);
  await app.end();
  const isShut = (): void => {
    assert.deepEqual(d.rows('SELECT id FROM unlock_sessions WHERE ended_at IS NULL'), []);
  };
  await t.test('with a signature of another key', async () => {
    const x = new OpenApp(d.phone, now);
    await refused(d.phone.change('POST', '/lock/unlock', { opened: x.opened({}, newKey()) }), NO);
    isShut();
  });
  await t.test('with the signature of an earlier opening', async () => {
    const x = new OpenApp(d.phone, now);
    const opened = x.opened();
    await d.phone.change('POST', '/lock/unlock', { opened });
    await x.end();
    await refused(d.phone.change('POST', '/lock/unlock', { opened }), NO);
    isShut();
  });
  await t.test('with a PIN where none is set', async () => {
    await assert.rejects(new OpenApp(d.phone, now).openByPin('482915'));
    isShut();
  });
  await d.phone.change('POST', '/lock/pin', {
    ...{ pin: '482915', owner: d.phone.own({ kind: 'pin', purpose: 'set' }) as unknown as JsonObject },
  });
  await t.test('by guessing the PIN, which locks the phone after ten', async () => {
    for (let n = 0; n < 10; n += 1) {
      await new OpenApp(d.phone, now).openByPin(`73${n}046`).catch(() => null);
      d.later(3 * 60 * 60_000);
    }
    isShut();
    const [row] = d.rows('SELECT wrong_pins FROM unlock_devices');
    assert.equal(Number(row?.['wrong_pins']) >= 10, true);
    assert.ok(d.rows("SELECT 1 FROM owner_attempts WHERE kind = 'wrong_pin'").length > 0);
    // The right one comes too late now.
    await new OpenApp(d.phone, now).openByPin('482915').catch(() => null);
    isShut();
  });
});

test('tries.held: what waits for the owner is carried out by nobody else', async (t) => {
  const { d, app, now, thread } = await lab(t);
  await app.end();
  await waits(d, d.phone.send(thread, ORDER) as unknown as Promise<JsonObject>);
  const { held } = (await d.phone.call('GET', '/lock/held')) as { held: JsonObject[] };
  const id = String(held[0]?.['id']);
  const again = new OpenApp(d.phone, now);
  await t.test('by somebody who holds the phone and cannot open the app', async () => {
    await refused(again.carry(id, ORDER), NO);
    assert.deepEqual(routines(d), []);
  });
  await again.open();
  await t.test('with a yes to other words than those that wait', async () => {
    await refused(again.carry(id, 'Write me one line.'), NO);
    assert.deepEqual(routines(d), []);
  });
  await t.test('while the yes of the owner carries it out, once', async () => {
    const { messageId } = await again.carry(id, ORDER);
    const run = (): unknown =>
      d.rows('SELECT run_id FROM messages WHERE id = ?', String(messageId))[0]?.['run_id'];
    await until('its work has begun', () => typeof run() === 'string');
    assert.equal(await d.settled(String(run())), 'succeeded');
    assert.equal(routines(d).length, 1);
    await refused(again.carry(id, ORDER), NO);
  });
});
