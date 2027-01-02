import assert from 'node:assert/strict';
import { test } from 'node:test';
import { systemClock } from '../../src/clock.ts';
import { Transport } from '../../src/models/transport.ts';
import { FIRST_OWN, LAST_OWN } from '../../src/web/egress/own-line.ts';
import { blockedPorts } from '../support/blocked-ports.ts';
import { textOf } from '../support/model-lab.ts';
import { ONE, TWO, says, twoProviders } from '../support/two-providers.ts';

test('line.model: a model at an address of this Mac answers, also where the numbers that the system gives are blocked', async (t) => {
  const blocked = blockedPorts(t);
  const lab = await twoProviders(t, [says('from one'), says('from two')]);
  await lab.ready();
  assert.equal(lab.server.requests.filter((r) => r.method === 'GET').length, 2, 'both catalogues came');
  assert.equal(textOf(await lab.ask({ chain: [ONE] })), 'from one');
  assert.equal(textOf(await lab.ask({ chain: [TWO] })), 'from two');
  assert.ok(blocked.asked.every((n) => n !== null && n >= FIRST_OWN && n <= LAST_OWN));
  assert.equal(blocked.hung.length, 0);
  lab.script.check();
});

test('line.model_once: a request waits for a connection that stands, and goes out once', async (t) => {
  let hang = false;
  const blocked = blockedPorts(t, (_, already) => hang && already === 0);
  const lab = await twoProviders(t, [says('fine')]);
  await lab.ready();
  hang = true;
  assert.equal(textOf(await lab.ask({ chain: [ONE] })), 'fine');
  assert.deepEqual([blocked.hung.length, lab.server.calls().length, lab.gate.before_.length], [1, 1, 1]);
  lab.gate.check();
  lab.script.check();
});

test('line.model_never: where no connection comes about, nothing was sent', async (t) => {
  const { hung } = blockedPorts(t, () => true);
  const transport = new Transport({
    ...{ clock: systemClock, baseUrl: 'http://localhost:80/v1', signal: new AbortController().signal },
    gate: () => Promise.resolve(),
  });
  await assert.rejects(transport.fetch('http://localhost:80/v1/x', { body: 'x' }), { code: 'ETIMEDOUT' });
  assert.deepEqual([transport.unreachable, transport.sent, hung.length], [true, false, 4]);
});
