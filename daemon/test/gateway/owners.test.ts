import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { mountTransient, onCardAnswer, onNoticeAction } from '../../src/gateway/mount.ts';
import { acknowledged } from '../../src/gateway/ports.ts';
import type { DaemonModule } from '../../src/host.ts';
import { mount } from '../../src/routes.ts';
import { putCard, digest } from '../support/cards.ts';
import { fakeModule } from '../support/fake-start.ts';
import { paired } from '../support/paired.ts';

const BOT = { slug: 'primary' } as unknown as never;

/** A module of a later lane with one of each thing it can hand to the gateway. */
function lane(work: () => Promise<void>, calls: string[]): DaemonModule {
  const called = <T>(what: string, answer: T): T => (calls.push(what), answer);
  return fakeModule('bots', {
    work,
    wire(h) {
      mount('GET /bots', { handle: () => called('route', { status: 200, response: { bots: [] } }) });
      h.provide('botList', { list: () => called('list', [BOT]) });
      h.provide('nextDelivery', { at: () => called('next', 5) });
      h.provide('notify', {
        askBack: () => undefined,
        cardAgain: () => called('notify', Promise.resolve([])),
      });
      h.provide('healthParts', {
        also: () => undefined,
        components: () => called('health', [{ component: 'helper', state: 'ok' }]),
        dates: () => [],
      });
      onCardAnswer('digest', () => called('card', 'final'));
      mountTransient('POST /accounts/{id}/reauth', {
        run: () => called('transient', Promise.resolve({ status: 200, response: {} })),
        present: () => ({ status: 200, response: { state: 'started' } }),
      });
    },
  });
}

test('owners.off: nothing of a module that is off runs, and the rest is served without it', async (t) => {
  const calls: string[] = [];
  const { g, phone } = await paired(t, {
    modules: [lane(() => Promise.reject(new Error('broken')), calls)],
  });
  const off = { code: 'tool_failed', message: /bots is switched off/ };
  await assert.rejects(phone.call('GET', '/bots'), off);
  const card = putCard(g, g.thread(), digest('one'));
  await assert.rejects(phone.answer(card, { item: 'one' }), off);
  await assert.rejects(phone.change('POST', `/cards/${card}/notify`), off);
  const reauth = { clientOpId: 'op-1', mode: 'check' };
  await assert.rejects(phone.call('POST', '/accounts/acc_1/reauth', reauth), { code: 'tool_failed' });
  assert.deepEqual(
    g.rows("SELECT route FROM client_ops WHERE client_op_id = 'op-1'"),
    [],
    'it was not taken',
  );

  const s = await phone.snapshot();
  assert.deepEqual([s.bots, s.nextExpectedAt, s.threads.length], [[], null, 1]);
  const health = await phone.call('GET', '/health');
  assert.ok(
    (health['components'] as JsonObject[]).some(
      (c) => c['component'] === 'bots' && c['state'] === 'degraded',
    ),
  );
  assert.deepEqual(calls, []);
});

test('owners.starting: a route waits for the first try of its module', async (t) => {
  const calls: string[] = [];
  let begun = 0;
  let ready = (): void => undefined;
  const work = (): Promise<void> => {
    begun++;
    return new Promise((resolve) => (ready = resolve));
  };
  const { phone } = await paired(t, { modules: [lane(work, calls)] });
  const both = Promise.all([phone.call('GET', '/bots'), phone.snapshot()]);
  // It does not hold up what does not need it.
  const health = await phone.call('GET', '/health');
  await phone.call('GET', '/devices');
  assert.ok(!JSON.stringify(health).includes('helper'));
  assert.deepEqual([calls, begun], [[], 1]);
  ready();
  const [, s] = await both;
  assert.deepEqual([s.bots, s.nextExpectedAt], [[BOT], 5]);
  assert.ok(calls.includes('route'));
  assert.ok(JSON.stringify(await phone.call('GET', '/health')).includes('helper'));
});

test('owners.paused: a read of a module that a pause kept from starting still answers', async (t) => {
  const calls: string[] = [];
  const { g, phone } = await paired(t, { modules: [lane(() => Promise.resolve(), calls)] });
  await phone.change('POST', '/pause');
  await g.restart();
  await phone.call('GET', '/bots');
  assert.deepEqual((await phone.snapshot()).bots, [BOT]);
  const card = putCard(g, g.thread(), digest('one'));
  await assert.rejects(phone.answer(card, { item: 'one' }), { code: 'paused' });
});

test('owners.notice: only a button that another module works waits for it, and a settled card for nobody', async (t) => {
  const raises = fakeModule('limits', {
    work: () => Promise.reject(new Error('broken')),
    wire: () => onNoticeAction('raised', () => assert.fail('its module is off')),
  });
  const { g, phone } = await paired(t, { modules: [raises] });
  const notice = (): string =>
    putCard(g, g.thread(), {
      kind: 'notice',
      body: { code: 'raised', text: 'The day is at its limit', actions: ['raise', 'open', 'keep'] },
    });
  const state = (id: string): unknown => g.rows('SELECT state FROM cards WHERE id = ?', id)[0]?.['state'];
  const [a, b, c] = [notice(), notice(), notice()];
  await phone.answer(a, { action: 'open' });
  assert.equal(state(a), 'open');
  await phone.answer(a, { action: 'keep' });
  await phone.answer(b, { text: 'ack' });
  assert.deepEqual([state(a), state(b)], ['resolved', 'resolved']);
  await assert.rejects(phone.answer(c, { action: 'raise' }), { code: 'tool_failed' });
  await assert.rejects(phone.answer(a, { action: 'raise' }), { code: 'conflict' });
  assert.equal(state(c), 'open');
});

test('owners.notice: an answer that something follows waits for the module of that', async (t) => {
  const follows = fakeModule('limits', {
    work: () => Promise.reject(new Error('broken')),
    wire: () => acknowledged.add('flood', () => assert.fail('its module is off')),
  });
  const { g, phone } = await paired(t, { modules: [follows] });
  const card = putCard(g, g.thread(), {
    kind: 'notice',
    body: { code: 'flood', text: 'More wait', actions: ['ack', 'open'] },
  });
  const state = (): unknown => g.rows('SELECT state FROM cards WHERE id = ?', card)[0]?.['state'];
  await phone.answer(card, { action: 'open' });
  await assert.rejects(phone.answer(card, { action: 'ack' }), { code: 'tool_failed' });
  assert.equal(state(), 'open');
});
