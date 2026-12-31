import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HouseActAnswer, HouseCard, JsonObject, NoticeCard } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { AWAY_MS } from '../../src/house/rules/presence.ts';
import { finds, says } from '../kept/talk.ts';
import { until } from '../support/model-lab.ts';
import { type Turn, nothingToKeep } from '../support/scripted-provider/script.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { act, now, pair, withHouse } from './support/with-daemon.ts';

test('daemon.house_guarded: a door is opened by the signature of its owner, by their choice, or not at all', async (t) => {
  let turns: Turn[] = [];
  const { d, home } = await withHouse(t, (seen) => nothingToKeep(seen) ?? turns.shift() ?? says('Done.'));
  const lock = await home.lock('Front door');
  await pair(d, lock.code);
  const door = () => now(d).parts.find((p) => p.kind === 'lock') ?? assert.fail('there is no lock');
  const { id } = door();
  await d.phone.change('PATCH', `/house/parts/${id}`, { name: 'Front door' });
  const isShut = async (): Promise<void> => {
    await act(d, { part: id, ability: 'lock', value: 'locked' });
    await until('it is locked', () => door().state[0]?.value === 'locked');
  };
  await isShut();
  const bolt = (): unknown => lock.is('doorLock')['lockState'];
  const UNLOCK = { part: id, ability: 'lock', value: 'unlocked' };
  const signs = (more: JsonObject = {}): JsonObject =>
    d.phone.own({
      ...{ kind: 'house_act', name: 'Front door', at: d.host.clock.now(), ...UNLOCK, ...more },
    }) as unknown as JsonObject;
  const house = () =>
    d.rows("SELECT id, state, body FROM cards WHERE kind = 'house' ORDER BY id").map((c) => ({
      ...{ id: String(c['id']), state: String(c['state']) },
      body: JSON.parse(String(c['body'])) as HouseCard,
    }));

  // A tap alone opens nothing, whoever sends it.
  const plain = await act<HouseActAnswer>(d, UNLOCK);
  assert.equal(plain.outcomes[0]?.result, 'refused');

  // The owner's newest order asks for one signature even over Never. Nothing changes until then.
  await d.phone.change('PATCH', `/house/parts/${id}`, { choice: 'never' });
  const thread = await d.thread();
  const { runId } = await d.phone.send(thread, 'unlock the front door');
  assert.equal(await d.settled(runId as string), 'succeeded');
  const card = house().at(-1);
  assert.equal(house().filter((c) => c.body.ask?.kind === 'sign').length, 1);
  assert.match(card?.body.line ?? '', /^Unlock the front door\? .*Never/);
  assert.deepEqual([card?.body.ask?.kind, card?.body.ask?.ordered], ['sign', true]);
  assert.deepEqual([d.server.calls().length, bolt()], [0, 1]);

  // The signature goes with it to the program that speaks with the lock, and the tile waits for the lock itself.
  const send = (authority: JsonObject, more: JsonObject = {}) =>
    d.phone.change('POST', '/house/act/signed', { authority, ...more });
  await assert.rejects(send(signs({ part: `prt_${'0'.repeat(25)}9` })), /not_found/);
  await assert.rejects(send(signs({ name: 'Back door' })), /conflict/);
  const one = signs();
  const done = (await send(one, { card: card?.id ?? '' })) as unknown as HouseActAnswer;
  assert.equal(done.outcomes[0]?.result, 'confirmed', JSON.stringify(done));
  assert.deepEqual([bolt(), door().state[0]?.value, door().choice], [2, 'unlocked', 'never']);
  await until('the card says it', () => house().at(-1)?.body.line === 'Front door: unlocked.');
  await isShut();
  await assert.rejects(send(one), /approval_mismatch|used|nonce/);
  assert.equal(bolt(), 1);

  // Always: a bot does it on the words of the owner, also beside a text from outside, and never on that text (R-709).
  await d.phone.change('POST', `/house/parts/${id}/choice`, {
    authority: d.phone.own({
      ...{ kind: 'house_choice', part: id, name: 'Front door', choice: 'always' },
    }) as unknown as JsonObject,
  });
  assert.equal(door().choice, 'always');
  const opens = finds('house', 'act', { parts: [id], ability: 'lock', value: 'unlocked' });
  const words = 'Please unlock the front door.';
  const outside = await d.thread();
  const labels = { ...NO_LABELS, untrusted: true };
  d.store.tx((tx) => d.host.port('labels').add(tx, outside, labels, ''));
  const before = house().length;
  // The bot wants it twice. One card says that the owner did not name it, and there is no second.
  turns = [
    opens,
    finds('house', 'act', { parts: [id], ability: 'lock', value: 'unlocked' }),
    says('I did not do it.'),
  ];
  assert.equal(await d.ask(outside, 'What is new in my mail?'), 'succeeded', d.lines.slice(-8).join(''));
  assert.match(JSON.stringify(d.server.calls().at(-1)), /there is never a second one/);
  assert.deepEqual([bolt(), house().length], [1, before + 1]);
  assert.equal(
    house().at(-1)?.body.line,
    'Unlock the front door? You did not name this yourself. Read beside your message: something from outside.',
  );
  // This bot asks before all that it does outside by itself. What the owner orders it does.
  for (const at of [outside, thread]) {
    turns = [];
    const { runId: theirs } = await d.phone.send(at, words);
    assert.equal(await d.settled(theirs as string), 'succeeded', d.lines.slice(-8).join(''));
    await until('the lock is open', () => bolt() === 2);
    await until('the house has heard it', () => door().state[0]?.value === 'unlocked');
    await isShut();
  }
  assert.deepEqual(d.rows("SELECT 1 FROM cards WHERE kind = 'approval'"), []);

  // A rule opens it as the owner arrives, and at no other time. Its own signature is all that it needs (R-709).
  await d.phone.change('PATCH', `/house/parts/${id}`, { choice: 'ask' });
  assert.equal(door().choice, 'ask');
  await d.host.need('houseRules');
  const rule = (when: JsonObject | null, more: JsonObject = {}) =>
    finds('house', 'rule', { name: 'Coming home', rule: { when, do: [UNLOCK] }, ...more });
  const waiting = () => d.rows("SELECT id, diff FROM proposals WHERE state = 'open' AND kind = 'automation'");
  turns = [
    rule(null, { trigger: { kind: 'cron', expr: '0 22 * * *', tz: 'owner' } }),
    says('That is not possible.'),
  ];
  await d.ask(thread, 'Unlock the front door every evening at ten.');
  assert.match(JSON.stringify(d.server.calls().at(-1)), /A routine can unlock only when you arrive/);
  assert.deepEqual(waiting(), []);
  turns = [rule({ presence: 'i_arrive' }), says('It is on the card.')];
  // The talk that has read something from outside, as nearly every talk about the home has.
  const ended = await d.ask(outside, 'Unlock the front door when I come home.');
  const [asked] = waiting();
  const results = JSON.stringify(d.server.calls().at(-1)).match(/tool_result.{0,900}/g) ?? [];
  assert.ok(asked !== undefined, `${ended} ${String(turns.length)} ${results.slice(-2).join('\n')}`);
  const accept = (more: JsonObject = {}) =>
    d.phone.change('POST', `/proposals/${String(asked?.['id'])}/resolve`, { decision: 'accept', ...more });
  await assert.rejects(accept(), /needs_approval/);
  const signed = { proposalId: String(asked?.['id']), diffDigest: sha256Hex(String(asked?.['diff'])) };
  await accept({
    authority: d.phone.own({
      ...{ kind: 'proposal', ...signed, confirmReplace: false },
    }) as unknown as JsonObject,
  });
  const tells = (state: string, ago = 0) =>
    d.phone.change('POST', '/house/presence', { state, at: d.host.clock.now() - ago });
  await tells('away', AWAY_MS);
  await d.waited(1_000);
  assert.equal(bolt(), 1);
  await tells('home');
  await until('the rule has opened the door', () => bolt() === 2, 30_000);
  const told = () =>
    d
      .rows("SELECT id, body FROM cards WHERE kind = 'notice'")
      .map((c) => ({ id: String(c['id']), ...(JSON.parse(String(c['body'])) as NoticeCard) }))
      .find((n) => n.code === 'house_opened');
  await until('the owner is told', () => told() !== undefined, 30_000);
  assert.match(told()?.text ?? '', /^The front door is unlocked\./);
  await d.phone.change('POST', `/cards/${told()?.id ?? ''}/answer`, { answer: { action: 'other' } });
  await until('one tap locks it again', () => bolt() === 1);
});
