import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { CardRecord } from '@xinu/proto';
import { systemClock } from '../../src/clock.ts';
import { startDaemon } from '../support/daemon-process.ts';
import { until } from '../support/model-lab.ts';
import { ScriptedClients, type ScriptedDevice } from '../support/scripted-client.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { tempRoot } from '../support/temp-store.ts';
import { factsOf, fakeTool } from '../support/tool-start.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const NOT_ME = { action: 'not_me' };

/** The notices about another device that this one has from its events. */
const asked = (d: ScriptedDevice): { id: string; about: string }[] =>
  d.applied().flatMap((e) => {
    if (e.type !== 'card.created') return [];
    const card: CardRecord = e.payload.card;
    const about = card.kind === 'notice' ? card.body.device : undefined;
    return about === undefined ? [] : [{ id: card.id, about: about.id }];
  });

test('journey.not_me: a second device is paired, the first one sees it and taps, and the second is out with all it gave', async (t) => {
  const payload = new TextEncoder().encode('See you at noon');
  const post = fakeTool(
    'post',
    { send: { effect: 'external_effect' } },
    { facts: () => Promise.resolve(factsOf({ target: { to: 'the board' }, payload })) },
  );
  const turns: Turn[] = [
    { events: [{ tool_call: { name: 'post', args: { op: 'send', text: 'hi' } } }, { stop: 'tool_calls' }] },
    { events: [{ text: 'It is sent.' }, { stop: 'end' }] },
  ];
  const d = await wholeDaemon(t, turns, { tools: [post] });
  const { phone, host } = d;
  const rows: typeof d.rows = (sql, ...params) => d.rows(sql, ...params).map((r) => ({ ...r }));
  const threadId = await d.thread();
  await phone.sync();

  // The phone lies in a drawer while somebody lets a Mac in.
  const mac = d.device('mac');
  mac.daemonPub = phone.daemonPub;
  await phone.enrol(mac.offer({ approve: true }));
  await mac.wait();
  await mac.sync();
  await mac.connect();
  assert.deepEqual(asked(mac), []);

  // Something waits for a yes that the Mac could give, and it holds a standing right.
  assert.equal(await d.ask(threadId, 'Tell them.'), 'needs_owner', d.lines.slice(-8).join(''));
  const at = systemClock.now();
  host.store.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO grants (id, tool, operation, subject, bot, space, covers_tainted, covers_disclosure, scope, state,
           uses, issued_at, not_after, device_id, body, key_id, signature, binding, created_at)
         VALUES (?, 'post', 'send', '{}', 'primary', 'personal', 0, 0, 'standing', 'in_force', 0, ?, ?, ?, '{}', ?, 'x', 1, ?)`,
      )
      .run([`grt_${'0'.repeat(26)}`, at, at + 86_400_000, mac.id, mac.approve?.keyId ?? '', at]),
  );

  // The phone is taken out of the drawer.
  await phone.sync();
  const [card] = asked(phone);
  assert.equal(card?.about, mac.id);
  await phone.answer(card.id, NOT_ME);

  await until('its stream ends', () => mac.closed?.code === 4401);
  await assert.rejects(mac.call('GET', '/inbox'), { code: 'device_revoked' });
  assert.deepEqual(rows('SELECT state, retired_why FROM approval_keys WHERE device_id = ?', mac.id), [
    { state: 'retired', retired_why: 'revoked' },
  ]);
  assert.deepEqual(rows('SELECT state FROM grants'), [{ state: 'suspended' }]);

  // Its yes counts for nothing any more. What waits is still the owner's to decide.
  await assert.rejects(d.approve(undefined, mac), { code: 'device_revoked' });
  assert.equal(post.ran.length, 0);
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  assert.equal(post.ran.length, 1);
});

test('journey.not_me.killed: a daemon that dies at the tap has done it once, or does it when the phone says it again', async (t) => {
  const data = tempRoot(t);
  const start = (secrets: Record<string, string> = {}) =>
    startDaemon(t, { data, helper: { fixtures: {}, secrets } });
  let d = await start();
  await d.logged('module.ready');
  // The devices reach whichever daemon runs now.
  const clients = new ScriptedClients(t, {
    get port() {
      return d.port;
    },
    clock: systemClock,
  });
  const pair = async (kind: 'phone' | 'mac'): Promise<ScriptedDevice> =>
    clients.device(kind).pair((await d.helper.call('daemon.pairing_begin', {})).qr);
  const phone = await pair('phone');
  await phone.change('POST', '/threads', { bot: 'primary', space: 'personal' });

  for (const when of ['before its answer', 'after its answer'] as const) {
    const stranger = await pair('phone');
    await phone.sync();
    const card = asked(phone).find((c) => c.about === stranger.id);
    assert.ok(card !== undefined, when);
    // The Mac hears nothing of it before the end.
    d.helper.hang();
    const op = randomUUID();
    const tap = phone.answer(card.id, NOT_ME, op);
    if (when === 'after its answer') await tap;
    d.child.kill('SIGKILL');
    await tap.catch(() => undefined);
    assert.equal((await d.ended).signal, 'SIGKILL');

    d = await start(Object.fromEntries(d.helper.secrets));
    await d.logged('module.ready');
    await phone.answer(card.id, NOT_ME, op);
    await assert.rejects(stranger.call('GET', '/inbox'), { code: 'device_revoked' }, when);
    await until('the Mac hears of it', () =>
      d.helper.calls.some((c) => JSON.stringify(c.params).includes(stranger.id)),
    );
    const { cards } = await phone.call('GET', '/inbox');
    assert.deepEqual(cards, [], when);
  }
});
