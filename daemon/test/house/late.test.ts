import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { fakeTool, words } from '../support/tool-start.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import { now, pair, withHouse } from './support/with-daemon.ts';

const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
/** The owner lets a bot act by itself, and signs it. */
async function letsAct(phone: ScriptedDevice): Promise<void> {
  const items = [{ kind: 'bot_permission', key: 'primary.mode', value: 'run_everything' }];
  const asked = (await phone.change('POST', '/policy/pending', { items })) as unknown as {
    pendingId: string;
    policyVersion: number;
    diff: string;
  };
  const { pendingId, policyVersion, diff } = asked;
  const body = { kind: 'policy' as const, pendingId, policyVersion, diffDigest: sha256Hex(diff) };
  await phone.change('POST', '/policy/confirm', { authority: phone.own(body) as unknown as JsonObject });
}
interface Kept {
  state: unknown;
  level: unknown;
  ref: JsonObject;
}
const kept = (d: WholeDaemon): Kept[] =>
  d
    .rows("SELECT state, receipt_level, receipt FROM actions WHERE tool = 'house' ORDER BY rowid")
    .map((a) => ({
      ...{ state: a['state'], level: a['receipt_level'] },
      ref: typeof a['receipt'] === 'string' ? (JSON.parse(a['receipt']) as { ref: JsonObject }).ref : {},
    }));
/** Everything that would have asked the owner for something, or worried them. */
const asked = (d: WholeDaemon): unknown[] =>
  d.rows("SELECT kind, body FROM cards WHERE kind IN ('approval', 'question', 'notice')");
const orders = (d: WholeDaemon): unknown[] =>
  d.rows("SELECT id FROM house_log WHERE cause LIKE 'bot:%'").map((r) => r['id']);

/** A daemon with one lock that says yes to an order, and of its bolt nothing until somebody lets it. */
async function slowDoor(t: TestContext, o: Parameters<typeof withHouse>[3] = {}) {
  const turns: Turn[] = [];
  const { d, home } = await withHouse(t, turns, undefined, o);
  const lock = await home.lock('Front door');
  assert.equal((await pair(d, lock.code)).state, 'added');
  const door = () => now(d).parts.find((p) => p.kind === 'lock') ?? assert.fail('there is no lock');
  await until('the lock has said how it is', () => door().state[0]?.value === 'unlocked');
  await letsAct(d.phone);
  lock.way = 'stays';
  const { id: part } = door();
  const locks = call('tool_call', {
    ...{ op: 'call', name: 'house', operation: 'act' },
    args: { parts: [part], ability: 'lock', value: 'locked' },
  });
  /** The time that the tool waits for a word of a thing goes by, once the order has reached the door. */
  const waits = async (): Promise<void> => {
    await until('it is asked', () => d.rows('SELECT 1 FROM house_log WHERE t_out IS NOT NULL').length === 1);
    await d.waited(26_000);
  };
  return { d, lock, door, locks, waits, bolts: () => lock.set('doorLock', { lockState: 1 }) };
}

test('daemon.house_late: a lock that does not say that it is locked is told as sent, nobody is asked, and its late word corrects the record', async (t) => {
  const { d, door, locks, waits, bolts } = await slowDoor(t);
  d.script.add(locks, says('The door has the order and has not said yet that it is locked.'));
  const { runId } = await d.phone.send(await d.thread(), 'Going to bed, see to the front door please.');
  await waits();
  assert.equal(await d.settled(runId as string), 'succeeded', d.lines.slice(-8).join(''));
  const heard = textOf(d.script.seen.at(-1));
  assert.match(heard, /sent, and not everything is confirmed yet/);
  const [row, ...more] = orders(d);
  assert.deepEqual(kept(d), [
    { state: 'confirmed', level: 'submitted', ref: { confirmed: 0, of: 1, awaits: [row] } },
  ]);
  assert.deepEqual([more, asked(d)], [[], []]);

  // Its time is over too, which says nothing new of it.
  await d.waited(10_000);
  await until(
    'it is given up',
    () => d.rows("SELECT 1 FROM house_log WHERE result = 'no_answer'").length === 1,
  );
  assert.deepEqual(kept(d)[0]?.ref['awaits'], [row]);

  const calls = d.server.calls().length;
  await bolts();
  await until('the door says it', () => door().state[0]?.value === 'locked');
  assert.deepEqual(kept(d), [{ state: 'confirmed', level: 'read_back', ref: { confirmed: 1, of: 1 } }]);
  assert.deepEqual([orders(d), asked(d), d.server.calls().length], [[row], [], calls], 'and nobody is woken');
});

for (const order of ['before', 'after', 'and recovery before'])
  test(`daemon.house_late: a jam ${order} acknowledgement followed by a locked bolt corrects the receipt`, async (t) => {
    const { d, lock, door, locks, bolts } = await slowDoor(t);
    const { acts, keeper } = d.host.port('house');
    const part = door().id;
    // Hold only the acknowledgement. The simulated door can still report its bolt independently.
    const release = Promise.withResolvers<void>();
    const client = keeper.client;
    const ask = client.ask.bind(client);
    let held = false;
    t.mock.method(client, 'ask', async (...args: Parameters<typeof ask>) => {
      const answer = await ask(...args);
      if (args[0] === 'act') {
        held = true;
        await release.promise;
      }
      return answer;
    });
    d.script.add(locks, says('The door is jammed.'));
    const { runId } = await d.phone.send(await d.thread(), 'Going to bed, see to the front door please.');
    await until('the door has the order', () => held);
    if (order === 'after') {
      release.resolve();
      await until(
        'the lock has taken the order',
        () => acts.isAsked(part, 'lock') && !acts.isOvertaken(part, 'lock', Date.now()),
      );
    }
    await lock.set('doorLock', { lockState: 0 });
    await until('the door has reported the jam', () => door().state[0]?.value === 'jammed');
    if (order === 'before') release.resolve();
    assert.equal(await d.settled(runId as string), 'succeeded', d.lines.slice(-8).join(''));
    assert.equal(door().state[0]?.value, 'jammed');
    assert.match(textOf(d.script.seen.at(-1)), /jammed/);
    const [row] = d.rows("SELECT id FROM house_log WHERE result = 'failed'");
    assert.ok(row);
    assert.equal(kept(d)[0]?.level, 'submitted');
    const calls = d.server.calls().length;
    await bolts();
    await until('the lock has recovered', () => door().state[0]?.value === 'locked');
    if (order === 'and recovery before') {
      assert.equal(kept(d)[0]?.level, 'submitted');
      release.resolve();
      await until('the acknowledgement settles the earlier report', () => kept(d)[0]?.level === 'read_back');
    }
    const result = d.rows('SELECT result FROM house_log WHERE id = ?', Number(row['id']))[0];
    assert.equal(result?.['result'], 'confirmed');
    assert.deepEqual(kept(d), [{ state: 'confirmed', level: 'read_back', ref: { confirmed: 1, of: 1 } }]);
    assert.equal(d.server.calls().length, calls);
  });

test('daemon.house_late: a run that is still at work hears from the record that the lock has locked', async (t) => {
  const turned = Promise.withResolvers<undefined>();
  const bell = fakeTool('bell', {
    ring: {
      does: async () => {
        await turned.promise;
        return words('it rang');
      },
    },
  });
  const { d, locks, waits, bolts } = await slowDoor(t, { tools: [bell] });
  d.script.add(locks, call('bell', { op: 'ring' }), says('The door is locked now.'));
  const { runId } = await d.phone.send(await d.thread(), 'See to the front door, then ring the bell.');
  await waits();
  await until('it goes on without the lock', () => d.script.seen.length >= 2);
  assert.doesNotMatch(textOf(d.script.seen.at(-1)), /done: read_back/);
  await bolts();
  await until('the record has it', () => kept(d)[0]?.level === 'read_back');
  turned.resolve(undefined);
  assert.equal(await d.settled(runId as string), 'succeeded', d.lines.slice(-8).join(''));
  assert.match(
    textOf(d.script.seen.at(-1)),
    /an earlier action \(house\.act\), of which its result was not known yet, is over: done: read_back/,
  );
  assert.deepEqual([orders(d).length, asked(d)], [1, []]);
});
