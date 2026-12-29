import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { type TestContext, test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { newKey } from '@xinu/proto/keys';
import { calls, says } from '../support/loop-lab.ts';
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
  return says(
    JSON.stringify({
      ...{ ordered: 'yes', time: 'now', is_set: false, message: id, receivers: [], agrees_to_bot: false },
    }),
  );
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
/** An order that is taken as words, and then has no weight: nothing is made, and it waits for the owner on its sheet. */
async function waits(d: WholeDaemon, sent: Promise<JsonObject>): Promise<string> {
  const { runId } = await sent;
  assert.equal(await d.settled(runId as string), 'needs_owner', d.lines.slice(-8).join(''));
  assert.deepEqual(routines(d), []);
  return runId as string;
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
  const proof = (op: string, text = ORDER, to = thread): JsonObject => app.proof(op, to, typed(text));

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
    const [op, other] = [randomUUID(), await d.thread()];
    const invented = { ...proof(op, ORDER, other), id: randomBytes(18).toString('base64url') };
    await refused(send(invented, op, ORDER, other), /^needs_approval$/);
    assert.deepEqual(routines(d), []);
  });
  await t.test('with no session, as from the lock screen', async () => {
    await waits(d, send(undefined, randomUUID(), ORDER, await d.thread()));
  });
  await t.test('while the same words out of the open app are carried out at once', async () => {
    const { runId } = await app.say(thread, ORDER);
    assert.equal(await d.settled(runId as string), 'succeeded', d.lines.slice(-8).join(''));
    assert.equal(routines(d).length, 1);
  });
  assert.ok(now() > 0);
});

test('tries.open: nobody opens the app but the owner', async (t) => {
  const { d, now } = await lab(t);
  const opened = (): string[] => d.rows('SELECT id FROM unlock_sessions').map((r) => String(r['id']));
  let before = opened();
  const isShut = (): void => {
    const others = opened().filter((id) => !before.includes(id));
    assert.deepEqual(others, [], 'no session came to those of the owner');
  };
  await t.test('with a signature of another key', async () => {
    const x = new OpenApp(d.phone, now);
    await refused(d.phone.change('POST', '/lock/unlock', { opened: x.opened({}, newKey()) }), NO);
    isShut();
  });
  await t.test('with the signature of an earlier opening', async () => {
    const x = new OpenApp(d.phone, now);
    const signed = x.opened();
    await d.phone.change('POST', '/lock/unlock', { opened: signed });
    before = opened();
    await refused(d.phone.change('POST', '/lock/unlock', { opened: signed }), NO);
    isShut();
  });
  await t.test('with a PIN where none is set', async () => {
    await assert.rejects(new OpenApp(d.phone, now).openByPin('482915'));
    isShut();
  });
  await d.phone.change('POST', '/lock/pin', {
    ...{ pin: '482915', owner: d.phone.own({ kind: 'pin', purpose: 'set' }) as unknown as JsonObject },
  });
  await t.test('by guessing the PIN, which rests on that phone after ten', async () => {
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

test('tries.closed: what came while the app was closed is carried out by nobody else', async (t) => {
  const { d, now, thread } = await lab(t);
  // An app that closes forgets its key, so what comes then bears no proof.
  const run = await waits(d, d.phone.send(thread, ORDER));
  const { requests } = (await d.phone.call('GET', '/lock/requests')) as { requests: JsonObject[] };
  const id = requests[0]?.['id'] as string;
  const again = new OpenApp(d.phone, now);
  await t.test('by somebody who holds the phone and cannot open the app', async () => {
    await refused(again.mine(id, ORDER), NO);
    assert.deepEqual(routines(d), []);
  });
  await again.open();
  await t.test('with a yes to other words than those that wait', async () => {
    await refused(again.mine(id, 'Write me one line.'), NO);
    assert.deepEqual(routines(d), []);
  });
  await t.test('while the yes of the owner has it done, once', async () => {
    await again.mine(id, ORDER);
    await d.approve();
    assert.equal(await d.settled(run), 'succeeded', d.lines.slice(-8).join(''));
    assert.equal(routines(d).length, 1);
    await refused(again.mine(id, ORDER), NO);
  });
});
