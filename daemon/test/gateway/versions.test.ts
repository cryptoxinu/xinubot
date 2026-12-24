import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { verifySignature } from '@xinu/proto/signing';
import { PROTOCOL, helloText } from '@xinu/proto/wire';
import { putAction } from '../support/cards.ts';
import { type Paired, paired } from '../support/paired.ts';
import { type Answer, Refused, type ScriptedDevice, until } from '../support/scripted-client.ts';

const OLDER = { min: 0, max: 0 };
const NEWER = { min: PROTOCOL.max + 1, max: PROTOCOL.max + 2 };
const greet = (d: ScriptedDevice, protocol: unknown, nonce = d.nonce()): Promise<Answer> =>
  d.raw('POST', '/hello', { nonce, protocol } as JsonObject, { unsigned: true });
const refusal = async (work: Promise<unknown>): Promise<Answer> => {
  try {
    await work;
  } catch (e) {
    if (e instanceof Refused) return e.answer;
    throw e;
  }
  throw new Error('it was not refused');
};

test('versions.greeting: both ranges, and the word for the side that is too old, under the signature', async (t) => {
  const { g, phone } = await paired(t);
  for (const [protocol, refused] of [
    [PROTOCOL, undefined],
    [{ min: 0, max: PROTOCOL.min }, undefined],
    [{ min: PROTOCOL.max, max: PROTOCOL.max + 5 }, undefined],
    [OLDER, 'client_too_old'],
    [NEWER, 'daemon_too_old'],
  ] as const) {
    const nonce = phone.nonce();
    const { status, body } = await greet(phone, protocol, nonce);
    assert.equal(status, 200);
    assert.deepEqual(body['protocol'], PROTOCOL);
    assert.equal(body['refused'], refused);
    const signed = (word?: typeof refused): boolean =>
      verifySignature(
        helloText({ nonce, protocol: PROTOCOL, ...(word === undefined ? {} : { refused: word }) }),
        body['signature'] as string,
        g.identity.publicKey,
      );
    assert.ok(signed(refused));
    assert.ok(!signed(refused === undefined ? 'client_too_old' : undefined), 'the word is signed too');
  }
  for (const wrong of [undefined, { min: 2, max: 1 }, { min: 1 }, 1, { min: 1.5, max: 2 }]) {
    assert.equal((await greet(phone, wrong)).body['code'], 'invalid_argument', JSON.stringify(wrong));
  }
});

const withWork = async (t: TestContext): Promise<Paired & { thread: string; runId: string }> => {
  const p = await paired(t);
  const thread = p.g.thread();
  await p.phone.send(thread, 'write a letter');
  const runId = String(p.g.rows('SELECT id FROM runs')[0]?.['id']);
  return { ...p, thread, runId };
};

for (const [name, protocol, code, reach] of [
  ['an old app', OLDER, 'client_too_old', PROTOCOL.min],
  ['an old daemon', NEWER, 'daemon_too_old', NEWER.min],
] as const) {
  test(`versions.outside: with ${name} Deny and Stop work, and all else says which side to update`, async (t) => {
    const { g, phone, thread, runId } = await withWork(t);
    const { actionId: action } = putAction(g, thread, runId);
    await greet(phone, protocol);

    const read = await refusal(phone.call('GET', '/inbox'));
    assert.equal(read.body['code'], code);
    assert.equal(read.body['retryable'], false);
    assert.deepEqual(read.body['details'], { protocol: PROTOCOL, reach });
    await assert.rejects(phone.change('POST', `/actions/${action}/decision`, { decision: 'send' }), { code });
    await assert.rejects(
      phone.change('POST', '/resume', { authority: phone.own({ kind: 'resume' }) as unknown as JsonObject }),
      { code },
    );

    // A message waits in the outbox: nothing of it is taken, and it goes out when both sides fit again.
    await assert.rejects(phone.send(thread, 'later'), { code });
    const [waiting = ''] = phone.outbox();
    assert.equal(g.rows('SELECT id FROM messages').length, 1);

    await phone.change('POST', `/actions/${action}/decision`, { decision: 'deny' });
    assert.deepEqual(g.decisions.taken, [{ actionId: action, decision: 'deny' }]);
    await phone.change('POST', `/runs/${runId}/cancel`);
    assert.equal(g.rows('SELECT state FROM runs')[0]?.['state'], 'cancelled');
    await phone.change('POST', '/pause');
    assert.equal(g.switch.barrier, true);

    await greet(phone, PROTOCOL);
    await phone.resend(waiting);
    assert.equal(g.rows('SELECT id FROM messages').length, 2);
  });

  test(`versions.outside: a stream of ${name} ends with the same word`, async (t) => {
    const { phone, add } = await paired(t);
    await phone.connect({ protocol });
    await until(() => phone.closed !== null, 'the end');
    assert.equal(phone.closed?.code, 4426);
    const [said] = phone.frames();
    assert.equal(said?.frame['code'], code);
    assert.deepEqual(said.frame['details'], { protocol: PROTOCOL, reach });
    // The range is part of what the device signs.
    const other = await add('cli');
    await other.connect({ protocol: PROTOCOL, signedProtocol: protocol });
    await until(() => other.closed !== null, 'the end');
    assert.equal(other.closed?.code, 1008);
  });
}

test('versions.outside: nobody pairs, and a revoked device still learns that it was', async (t) => {
  const { g, phone, clients, add } = await paired(t);
  const stranger = clients.device('phone');
  const { qr } = g.host.port('pairing').begin();
  await greet(stranger, OLDER);
  await assert.rejects(stranger.pair(qr), { code: 'client_too_old' });
  await greet(stranger, PROTOCOL);
  await stranger.pair(qr);

  const cli = await add('cli');
  await greet(cli, OLDER);
  await phone.change('POST', `/devices/${cli.id}/revoke`);
  await assert.rejects(cli.call('GET', '/inbox'), { code: 'device_revoked' });
});
