import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import type { Roster } from '../../src/bots/roster.ts';
import { XinuError } from '../../src/errors.ts';
import {
  ACK,
  type NoticeRecord,
  cardOf,
  cardState,
  inbox,
  isOut,
  letIn,
  withThread,
} from '../support/newcomers.ts';
import type { FakeGateway } from '../support/fake-gateway.ts';
import { paired } from '../support/paired.ts';
import { type ScriptedDevice, until } from '../support/scripted-client.ts';
import { letIn as letInto, setting, signs } from '../support/strangers.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

// Nobody is left with only a device in question without having been told. The last one that can answer is asked as it
// goes, and where it is lost, the one that stays reads how to get out.

const NO_WAY = { code: 'policy_blocked', message: /not_yours_yet/ };
/** An approval key is missing, and nothing else: the word itself would count. */
const SIGNS = { code: 'needs_approval' };
const HOW =
  'No device is left on which you could say that this phone is yours, so pair it again at Xinu Host';

/** Removes a device, with what the owner says about those that are still asked about. */
const remove = (
  by: ScriptedDevice,
  it: ScriptedDevice,
  about?: Record<string, string>,
): Promise<JsonObject> =>
  by.change('POST', `/devices/${it.id}/revoke`, {
    ...(about === undefined
      ? {}
      : { about: Object.entries(about).map(([deviceId, is]): Json => ({ deviceId, is })) }),
  });
const alone = async (d: ScriptedDevice): Promise<NoticeRecord[]> =>
  (await inbox(d)).cards.filter((c) => c.body.code === 'device_unanswered');
const vouched = (g: Pick<FakeGateway, 'rows'>, d: ScriptedDevice): unknown =>
  g.rows('SELECT is_owners FROM devices WHERE id = ?', d.id)[0]?.['is_owners'];

test('last.asks: a phone that lets in its successor and removes itself is asked first whose that one is', async (t) => {
  const p = await withThread(t);
  const { g, phone } = p;
  const next = await letIn(p, phone, 'phone', 'New “phone”');
  await assert.rejects(remove(phone, phone), (e: Error) => {
    assert.match(e.message, /"code":"conflict"/);
    assert.match(e.message, /"reason":"whose_first"/);
    assert.ok(e.message.includes(JSON.stringify([{ id: next.id, name: 'New “phone”' }])), e.message);
    // An app that knows nothing of the question says where it is answered.
    assert.match(e.message, /“New \\"phone\\"” is yours\. Open “Needs you”/);
    return true;
  });
  // Nothing has happened, and what is said about another one is no answer.
  assert.deepEqual(cardState(p, cardOf(p, next)), ['open', null]);
  await assert.rejects(remove(phone, phone, { [phone.id]: 'mine' }), { code: 'conflict' });
  await phone.call('GET', '/inbox');

  await remove(phone, phone, { [next.id]: 'mine' });
  await isOut(phone);
  assert.equal(vouched(g, next), 1);
  assert.deepEqual(cardState(p, cardOf(p, next)), ['resolved', phone.id]);
  await assert.rejects(next.change('POST', '/resume', {}), SIGNS);
  assert.deepEqual(await alone(next), []);
});

test('last.host: the answer goes to Xinu Host too, so the new phone signs at once', async (t) => {
  const d = await wholeDaemon(t, []);
  await d.thread();
  const next = await letInto(d, d.phone, 'phone');
  // The device that signed the limits of the test is a row, and nobody who could be asked.
  d.store.tx((x) =>
    x.prepare("UPDATE devices SET kind = 'node' WHERE vouched_at IS NULL AND is_owners = 1").run(),
  );
  await assert.rejects(signs(d, next, setting('*/*/post.send', 'allow')), { code: 'policy_blocked' });
  await remove(d.phone, d.phone, { [next.id]: 'mine' });
  await until(() => !d.mac.memory.isAsked(next.id), 'the answer at Xinu Host');
  await signs(d, next, setting('*/*/post.send', 'allow'));
});

test('last.not_me: a stranger goes with the phone, and all that came in through it', async (t) => {
  const p = await withThread(t);
  const { phone } = p;
  const stranger = await letIn(p, phone, 'phone', 'S1');
  const helper = await letIn(p, stranger, 'mac', 'S2');
  await remove(phone, phone, { [stranger.id]: 'not_me' });
  for (const d of [phone, stranger, helper]) await isOut(d);
});

test('last.one_is_enough: whoever is the owner’s then answers for the rest', async (t) => {
  const p = await withThread(t);
  const { g, phone } = p;
  const next = await letIn(p, phone, 'phone', 'N');
  const mac = await letIn(p, phone, 'mac', 'M');
  await assert.rejects(
    remove(phone, phone, { [mac.id]: 'later' }),
    /"devices":\[\{"id":"[^"]+","name":"N"\}\]/,
  );
  await remove(phone, phone, { [next.id]: 'mine' });
  assert.equal(vouched(g, mac), 0);
  assert.deepEqual(
    (await inbox(next)).cards.map((c) => c.body.device?.id),
    [mac.id],
  );
  await next.answer(cardOf(p, mac), ACK);
  await assert.rejects(mac.change('POST', '/resume', {}), SIGNS);
});

test('last.later: who leaves it open leaves it told, and Xinu Host is the way out', async (t) => {
  const p = await withThread(t);
  const { g, phone } = p;
  const next = await letIn(p, phone, 'phone', 'N');
  assert.deepEqual(await alone(next), []);
  await remove(phone, phone, { [next.id]: 'later' });
  const [card, ...more] = await alone(next);
  assert.deepEqual(more, []);
  assert.deepEqual(card?.body, {
    ...{ code: 'device_unanswered', text: `${HOW}.`, actions: [] },
    device: { id: next.id, shownTo: [next.id] },
  });
  await assert.rejects(next.change('POST', '/resume', {}), { ...NO_WAY, message: new RegExp(HOW) });
  // It says so once, also after a restart.
  await g.restart();
  assert.equal((await alone(next)).length, 1);

  // The same phone, with new keys. The one it was is asked about there, and the sentence is not passed on.
  const again = await p.add('phone');
  assert.equal(cardState(p, String(card?.id))[0], 'superseded');
  assert.deepEqual(
    (await inbox(again)).cards.map((c) => [c.body.code, c.body.device?.id]),
    [['device_enrolled', next.id]],
  );
  await remove(again, next);
  assert.deepEqual((await inbox(again)).cards, []);
  await assert.rejects(again.change('POST', '/resume', {}), SIGNS);
});

test('last.lost: a phone that is removed at Xinu Host leaves the sentence with each app that is in question', async (t) => {
  const p = await withThread(t);
  const { g, phone } = p;
  const next = await letIn(p, phone, 'phone', 'N');
  const mac = await letIn(p, phone, 'mac', 'M');
  g.host.port('devices').revoke(phone.id, 'host');
  assert.deepEqual(
    (await alone(next)).map((c) => c.body.text),
    [`${HOW}.`],
  );
  assert.deepEqual(
    (await alone(mac)).map((c) => c.body.text),
    ['First pair your phone at Xinu Host, and say there that this Mac is yours.'],
  );
  // One that goes takes its sentence along.
  await remove(mac, mac);
  assert.deepEqual(
    g.rows(
      "SELECT json_extract(body, '$.device.id') AS id FROM cards WHERE state = 'open' AND json_extract(body, '$.code') = 'device_unanswered'",
    ),
    [{ id: next.id }],
  );
});

test('last.no_talk: without a talk the sentence waits for the first one, and goes when it is no longer true', async (t) => {
  let hasBot = false;
  const p = await paired(t, {
    wire: (h) =>
      h.provide('roster', {
        require() {
          if (!hasBot) throw new XinuError('not_found', 'no such bot');
        },
      } as never),
  });
  const { g, phone } = p;
  const next = await letIn(p, phone, 'phone', 'N');
  // The question itself is on no card yet, and is answered all the same.
  const second = await letIn(p, phone, 'phone', 'O');
  g.host.port('devices').revoke(phone.id, 'host');
  const again = await p.add('phone');
  await remove(again, again, { [next.id]: 'mine' });
  hasBot = true;
  await next.change('POST', '/threads', { bot: 'primary', space: 'work' });
  assert.equal(vouched(g, next), 1);
  assert.deepEqual(
    (await inbox(next)).cards.map((c) => [c.body.code, c.body.device?.id]),
    [['device_enrolled', second.id]],
  );
  assert.deepEqual(await alone(second), []);
});

test('last.cli: a command line takes the last phone out at once, and says who is left without an answer', async (t) => {
  const p = await withThread(t);
  const { phone } = p;
  const cli = await p.add('cli');
  await phone.answer(cardOf(p, cli), ACK);
  const next = await letIn(p, phone, 'phone', 'N');
  await assert.rejects(remove(cli, phone, { [next.id]: 'mine' }), { code: 'policy_blocked' });
  assert.deepEqual(await remove(cli, phone), {
    deviceId: phone.id,
    unanswered: [{ id: next.id, name: 'N' }],
  });
  assert.equal((await alone(next)).length, 1);
});

test('last.others: with another device of the owner nothing is asked, and one in question goes as it likes', async (t) => {
  const p = await withThread(t);
  const { phone } = p;
  const mac = await p.add('mac');
  await phone.answer(cardOf(p, mac), ACK);
  const next = await letIn(p, phone, 'phone', 'N');
  assert.deepEqual(await remove(phone, phone), { deviceId: phone.id });
  assert.deepEqual(await alone(next), []);
  await remove(next, next);
  // One that is not the owner's yet says nothing about the others.
  const third = await letIn(p, mac, 'phone', 'T');
  const fourth = await letIn(p, mac, 'phone', 'F');
  await assert.rejects(remove(third, third, { [fourth.id]: 'mine' }));
  await assert.rejects(remove(third, third, { [fourth.id]: 'not_me' }));
  await third.call('GET', '/inbox');
});

test('last.mac_at_host: a phone in question is nobody who could let in the Mac, so Xinu Host does', async (t) => {
  const p = await withThread(t);
  const { g, phone } = p;
  await letIn(p, phone, 'phone', 'N');
  const mac = p.clients.device('mac');
  const pairing = g.host.port('pairing');
  assert.throws(() => pairing.openOffer(mac.offer()), { code: 'conflict' });
  g.host.port('devices').revoke(phone.id, 'host');
  assert.ok(pairing.openOffer(mac.offer()).pairingId);
});

test('last.key: the key that it gave counts from the answer on, also where the question is no card yet', async (t) => {
  const kept: string[] = [];
  const p = await paired(t, {
    wire(h) {
      h.provide('secretCarrier', { put: () => Promise.resolve(), aside: () => Promise.resolve() });
      // No bot may open a talk yet, so there is none to ask in.
      const require = (): never => {
        throw new XinuError('not_found', 'no such bot');
      };
      h.provide('roster', { require } as unknown as Roster);
      const none = () => Promise.resolve();
      h.provide('keptSecret', {
        ...{ tried: none, typed: none, found: none },
        kept: (_, name) => void kept.push(name),
      });
    },
  });
  const next = await letIn(p, p.phone, 'phone', 'N');
  assert.equal(cardOf(p, next), 'undefined');
  await next.change('POST', '/secrets/provider.fake', { value: 'a key' });
  assert.deepEqual(kept, []);
  await remove(p.phone, p.phone, { [next.id]: 'mine' });
  assert.deepEqual(kept, ['provider.fake']);
});
