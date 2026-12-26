import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Logger } from '../../src/log.ts';
import { NO_PRICE, PriceBook } from '../../src/models/prices.ts';
import { TicketDesk } from '../../src/models/ticket.ts';
import { Transport } from '../../src/models/transport.ts';
import type { ModelEvent } from '../../src/models/types.ts';
import { GateLog, type Lab, dayPrice, errorOf, textOf, until } from '../support/model-lab.ts';
import { tempStore } from '../support/temp-store.ts';
import { ONE, TWO, fails, says, settings, twoProviders } from '../support/two-providers.ts';

const chain = [ONE, TWO];
const typesOf = (events: ModelEvent[]) => events.map((e) => e.type);
const sent = (lab: Lab): JsonObject[] => lab.server.calls().map((c) => JSON.parse(c.body) as JsonObject);

/** Changes the settings of a profile, as the part that keeps the accounts does. */
function edit(lab: Lab, profile: string, change: (provider: JsonObject) => void, rebind = false): void {
  lab.f.store?.tx((tx) => {
    const row = tx.prepare('SELECT config FROM accounts WHERE id = ?').get([profile]);
    const config = JSON.parse(String(row?.['config'])) as { provider: JsonObject };
    change(config.provider);
    tx.prepare('UPDATE accounts SET config = ?, rev = rev + 1, binding = binding + ? WHERE id = ?').run([
      ...[JSON.stringify(config), rebind ? 1 : 0, profile],
    ]);
  });
}

test('ticket.abort_unread: an abort settles what was sent, though nobody reads the stream any more', async (t) => {
  const lab = await twoProviders(t, [
    { events: [{ text: 'a' }, { stall_ms: 60_000_000 }, { text: 'b' }, { stop: 'end' }] },
  ]);
  await lab.ready();
  const stop = new AbortController();
  const events = lab.stream({ chain }, stop.signal)[Symbol.asyncIterator]();
  assert.equal(typesOf([(await events.next()).value as ModelEvent])[0], 'text');
  assert.equal(lab.gate.after_.length, 0);
  stop.abort();
  await until('the settlement', () => lab.gate.after_.length === 1);
  const [paid] = lab.gate.after_;
  assert.deepEqual([paid?.r?.costMicro, paid?.r?.estimated], [lab.gate.before_[0]?.worstCaseMicro, true]);
  await until('the connection to close', () => lab.server.calls()[0]?.closed === true);
  // Whoever closes the stream later finds it settled.
  await events.return?.();
  lab.gate.check();
});

test('ticket.failed_gate: a request that waited for its budget does not leave after another one could not be booked', async (t) => {
  const lab = await twoProviders(t, [says('b'), says('never')]);
  await lab.ready();
  const [entered, open] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  lab.gate.onBefore = () => {
    lab.gate.onBefore = () => undefined;
    entered.resolve();
    return open.promise;
  };
  const waiting = lab.ask({ chain });
  await entered.promise;
  lab.gate.onAfter = () => {
    throw new Error('the disk is full');
  };
  assert.equal(errorOf(await lab.ask({ chain }))?.code, 'accounting_failed');
  lab.gate.onAfter = () => undefined;
  open.resolve();
  const events = await waiting;
  assert.deepEqual([typesOf(events), errorOf(events)?.code], [['error'], 'accounting_failed']);
  assert.equal(lab.server.calls().length, 1);
  // The place it had been given is handed back.
  assert.deepEqual(
    lab.gate.after_.map((a) => a.r),
    [null],
  );
});

test('ticket.failed_gate: the same while its key is being read', async (t) => {
  const lab = await twoProviders(t, [says('b')]);
  const slow = lab.profile('one', 'anthropic', { models: [settings('strong')] });
  await lab.ready();
  const [entered, open] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  lab.beforeKey = (name) => {
    if (!name.endsWith(slow)) return undefined;
    entered.resolve();
    return open.promise;
  };
  const waiting = lab.ask({ chain: [{ ...ONE, profile: slow }] });
  await entered.promise;
  lab.gate.onAfter = () => {
    throw new Error('the disk is full');
  };
  await lab.ask({ chain });
  open.resolve();
  assert.equal(errorOf(await waiting)?.code, 'accounting_failed');
  assert.deepEqual([lab.server.calls().length, lab.gate.before_.length], [1, 1]);
});

test('ticket.owned: whatever goes wrong once the ticket is there, it is given back', async (t) => {
  for (const released of [true, false]) {
    const lab = await twoProviders(t, []);
    await lab.ready();
    lab.gate.onBefore = () =>
      void lab.f.store?.tx((tx) =>
        tx
          .prepare(
            `INSERT INTO prices (provider, model, version, source, tiers, valid_from, created_at)
           VALUES ('one', 'strong', 9, 'owner', 'null', ${lab.clock.now()}, 1)`,
          )
          .run([]),
      );
    if (!released)
      lab.gate.onAfter = () => {
        throw new Error('the disk is full');
      };
    const events = await lab.ask({ chain });
    assert.equal(errorOf(events)?.code, released ? 'tool_failed' : 'accounting_failed');
    assert.equal(lab.server.calls().length, 0);
    assert.deepEqual(
      lab.gate.after_.map((a) => a.r),
      released ? [null] : [],
    );
    if (!released) assert.equal(errorOf(await lab.ask({ chain }))?.code, 'accounting_failed');
    assert.equal(lab.gate.before_.length, 1);
  }
});

test('ticket.unsettled_success: a good answer that cannot be booked ends in that error alone', async (t) => {
  const lab = await twoProviders(t, [says('good')]);
  await lab.ready();
  lab.gate.onAfter = () => {
    throw new Error('the disk is full');
  };
  const events = await lab.ask({ chain });
  assert.deepEqual([...new Set(typesOf(events))], ['text', 'error']);
  assert.deepEqual([errorOf(events)?.code, errorOf(events)?.hadOutput], ['accounting_failed', true]);
});

test('ticket.settings: what changes while the budget thinks is in the request, or the request does not leave', async (t) => {
  const table: [string, (lab: Lab, id: string) => void, (body: JsonObject, lab: Lab) => void][] = [
    [
      'the output limit',
      (lab, id) =>
        edit(lab, id, (p) => void (p['models'] = [{ ...settings('strong'), maxOutputTokens: 43 }])),
      (body) => assert.equal(body['max_tokens'], 43),
    ],
    [
      'the levels of effort',
      (lab, id) => edit(lab, id, (p) => void (p['models'] = [{ ...settings('strong'), efforts: ['max'] }])),
      (body) => assert.deepEqual(body['output_config'], { effort: 'max' }),
    ],
    [
      'the key under the same name',
      (lab, id) => {
        lab.secrets.set(`provider.one.${id}`, 'a-new-key-under-the-old-name');
        edit(lab, id, () => undefined, true);
      },
      (_body, lab) =>
        assert.equal(lab.server.calls()[0]?.headers['x-api-key'], 'a-new-key-under-the-old-name'),
    ],
    ['nothing but the revision', (lab, id) => edit(lab, id, () => undefined), () => undefined],
  ];
  for (const [name, change, check] of table) {
    const lab = await twoProviders(t, [says('ok')]);
    await lab.ready();
    lab.gate.onBefore = () => {
      lab.gate.onBefore = () => undefined;
      change(lab, lab.first);
    };
    assert.equal(textOf(await lab.ask({ chain: [ONE] })), 'ok', name);
    assert.equal(sent(lab).length, 1, name);
    check(sent(lab)[0] ?? {}, lab);
    // The first ticket was for another request, and the hold of the second is for the one that left.
    const [first, second] = lab.gate.before_;
    assert.deepEqual([lab.gate.before_.length, first?.attempt, second?.attempt], [2, 1, 1], name);
    assert.equal(lab.gate.after_[0]?.r, null, name);
    if (name === 'the output limit')
      assert.ok((second?.worstCaseMicro ?? Infinity) < (first?.worstCaseMicro ?? 0));
    lab.gate.check();
  }
});

test('ticket.settings: settings that never rest are passed over, and the next model answers', async (t) => {
  const lab = await twoProviders(t, [says('two', 'main')]);
  await lab.ready();
  lab.gate.onBefore = (a) => {
    if (a.ref.provider === 'one') edit(lab, lab.first, () => undefined);
  };
  assert.equal(textOf(await lab.ask({ chain })), 'two');
  assert.deepEqual([lab.server.calls().length, lab.gate.before_.length], [1, 4]);
  lab.gate.check();
});

test('ticket.last_look: the transport asks once more in the very step in which the request leaves', async () => {
  const seen: string[] = [];
  const transport = new Transport({
    ...{ clock: { now: () => 0, elapsed: () => 0, setTimer: () => ({ cancel: () => undefined }) } },
    ...{ baseUrl: 'https://model.example', signal: new AbortController().signal },
    gate: () => Promise.resolve(void seen.push('gate')),
    leaving: () => {
      seen.push('leaving');
      throw new Error('not any more');
    },
  });
  await assert.rejects(transport.fetch('https://model.example/x', { body: 'x' }), /not any more/);
  assert.deepEqual([seen, transport.sent], [['gate', 'leaving'], false]);
  assert.match(String(transport.refused), /not any more/);
});

test('ticket.no_way: a request whose connection never came about was not sent, one that got no answer was', async (t) => {
  let code = { code: 'ETIMEDOUT', syscall: 'connect' };
  t.mock.method(globalThis, 'fetch', () =>
    Promise.reject(new TypeError('fetch failed', { cause: Object.assign(new Error('no'), code) })),
  );
  const ask = async (): Promise<boolean[]> => {
    const transport = new Transport({
      ...{ clock: { now: () => 0, elapsed: () => 0, setTimer: () => ({ cancel: () => undefined }) } },
      ...{ baseUrl: 'https://model.example', signal: new AbortController().signal },
      gate: () => Promise.resolve(),
    });
    await assert.rejects(transport.fetch('https://model.example/x', { body: 'x' }), /fetch failed/);
    return [transport.unreachable, transport.sent];
  };
  assert.deepEqual(await ask(), [true, false]);
  code = { code: 'ETIMEDOUT', syscall: 'read' };
  assert.deepEqual(await ask(), [false, true]);
});

test('attempts.priced_as_sent: each attempt asks first, at the ratio of the gate and with the output limit', async (t) => {
  // The night job of the wiki counts on this: with ratio 1 a request never costs more than was held for it.
  const lab = await twoProviders(t, [
    fails({ code: 'provider_error' }),
    says('no json', 'main'),
    says('{"a":1}', 'main'),
  ]);
  await lab.ready();
  const gate = new GateLog();
  gate.ratio = () => 1;
  const output = { type: 'object', required: ['a'], properties: { a: { type: 'integer' } } };
  const events = await lab.ask({ chain, attempts: gate, output, maxOutputTokens: 700 });
  assert.equal(textOf(events), '{"a":1}');
  assert.deepEqual(
    gate.before_.map((b) => [b.attempt, b.ref.provider]),
    [
      [1, 'one'],
      [2, 'two'],
      [3, 'two'],
    ],
  );
  for (const [i, b] of gate.before_.entries()) {
    const bytes = Buffer.byteLength(lab.server.calls()[i]?.body ?? '');
    const p = dayPrice(b.ref.model);
    const dearest = Math.max(p.input ?? 0, p.cached ?? 0, p.write ?? 0);
    assert.equal(b.requestBytes, bytes);
    assert.equal(
      b.worstCaseMicro,
      Math.ceil((bytes * dearest) / 1e6) + 2 + Math.ceil((700 * (p.output ?? 0)) / 1e6),
    );
  }
  gate.check();
});

const broken = (): never => {
  throw new Error('the log cannot be written');
};

test('ticket.log_fails: a log that cannot be written changes no bill and no answer', async (t) => {
  const lab = await twoProviders(t, [says('fine'), fails({ code: 'provider_error' }), says('two')]);
  await lab.ready();
  const order: string[] = [];
  lab.gate.onAfter = () => void order.push('after');
  const { log } = lab.host;
  t.mock.method(log, 'info', (event: string) => {
    if (event === 'models.attempt') order.push('log');
    broken();
  });
  t.mock.method(log, 'error', broken);
  assert.equal(textOf(await lab.ask({ chain })), 'fine');
  assert.equal(textOf(await lab.ask({ chain })), 'two');
  // The bill is written down before anything is said about it.
  assert.deepEqual(order, ['after', 'log', 'after', 'log', 'after', 'log']);
  assert.ok((lab.gate.after_[0]?.r?.costMicro ?? 0) > 0);
  lab.gate.check();
  // Nor does it hide that a cost could not be written down.
  lab.script.add(says('lost'));
  lab.gate.onAfter = () => {
    throw new Error('the disk is full');
  };
  assert.equal(errorOf(await lab.ask({ chain }))?.code, 'accounting_failed');
  // The host writes its own lines when it stops.
  t.mock.restoreAll();
});

test('ticket.rejected: whoever waits for a settlement hears of it, though neither it nor the log can be written', async (t) => {
  const s = tempStore(t);
  const prices = new PriceBook(() => s.store, s.clock);
  s.store.tx((tx) =>
    prices.put(tx, { ...NO_PRICE, input: 4, output: 5, ...ONE, source: 'owner', validFrom: 0 }),
  );
  const gate = new GateLog();
  gate.onAfter = () => Promise.reject(new Error('the disk is full'));
  const log = { info: broken, error: broken } as unknown as Logger;
  const desk = new TicketDesk({ chain: { look: broken }, prices, log: () => log });
  const ticket = await desk.take({
    target: { ref: ONE } as never,
    req: { attempts: gate } as never,
    ...{ attempt: 1, size: { requestBytes: 10, images: 0, maxOutputTokens: 10 }, cacheTtl: 'short' },
  });
  const first = ticket.settle(() => null);
  assert.equal(
    ticket.settle(() => null),
    first,
  );
  assert.equal(await Promise.race([first, new Promise((r) => setTimeout(r, 1_000, 'pending'))]), false);
  assert.equal(desk.broken(gate), true);
});
