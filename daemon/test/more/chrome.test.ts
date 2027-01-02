import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { TabBridge, frame } from '../../src/connectors/more/chrome.ts';
import { systemClock } from '../../src/clock.ts';
import { scratch } from '../support/fake-network.ts';

test('Chrome native messaging: one handoff, one run, stop cancels the outstanding call', async (t) => {
  const path = join(scratch(t), 'tab');
  const b = new TabBridge();
  await b.listen(path, systemClock);
  t.after(() => b.stop());
  const socket = connect(path);
  t.after(() => {
    socket.destroy();
  });
  await once(socket, 'connect');
  const hello = frame({ start: true });
  socket.write(hello.subarray(0, 2));
  socket.write(hello.subarray(2));
  await once(socket, 'data');
  const ask = b.ask('read', {}, t.signal, 'run');
  const [command] = (await once(socket, 'data')) as [Buffer];
  const { request } = JSON.parse(command.subarray(4).toString()) as { request: string };
  const result = {
    site: 'https://example.test',
    money: 'Wind Shop\nTotal $18.00',
    items: [
      { name: 'Save', ref: 'one', kind: 'button', tag: 'button', visible: 'Save' },
      { name: 'Name', ref: 'field', kind: 'text', tag: 'input' },
      { name: 'Pay now', ref: 'order', kind: 'submit', tag: 'button' },
    ],
  };
  socket.write(frame({ request, result }));
  assert.deepEqual(await ask, result);
  const facts = b.details('click', { ref: 'one' }, 'run');
  assert.equal(facts.target.origin, result.site);
  assert.equal(facts.target.control, 'Save');
  assert.match(facts.payload.toString(), /Click “Save” on https:\/\/example.test/);
  assert.ok(b.details('click', { ref: 'order' }, 'run').risks.includes('purchase'));
  assert.match(b.details('click', { ref: 'order' }, 'run').payload.toString(), /Wind Shop.*Total \$18\.00/s);
  assert.deepEqual(b.details('type', { ref: 'field', text: 'Sam' }, 'run').typed, {
    origin: result.site,
    text: 'Sam',
  });
  assert.throws(() => b.details('click', { ref: 'two' }, 'run'));
  assert.throws(() => b.details('click', { ref: 'one' }, 'other'));
  await assert.rejects(b.ask('read', {}, t.signal, 'other'));
  const click = b.ask('click', { ref: 'order' }, t.signal, 'run');
  const [retry] = (await once(socket, 'data')) as [Buffer];
  const id = (JSON.parse(retry.subarray(4).toString()) as { request: string }).request;
  const changed = {
    ...result,
    stopped: 'Payment details changed.',
    money: 'Wind Shop\nTotal $80.00',
    items: [{ name: 'Pay now', ref: 'updated', kind: 'submit', tag: 'button' }],
  };
  socket.write(frame({ request: id, result: changed }));
  assert.deepEqual(await click, changed);
  assert.throws(() => b.details('click', { ref: 'order' }, 'run'));
  const updated = b.details('click', { ref: 'updated' }, 'run');
  assert.ok(updated.risks.includes('purchase'));
  assert.match(updated.payload.toString(), /Total \$80\.00/);
  const waiting = b.ask('read', {}, t.signal, 'run');
  assert.throws(() => b.details('click', { ref: 'one' }, 'run'));
  socket.end();
  await assert.rejects(waiting);
  await assert.rejects(b.ask('read', {}, t.signal, 'run'));
});

test('Chrome native messaging: a stop in the same breath ends the start, and of two starts one server is left', async (t) => {
  const folder = scratch(t);
  const [first, second] = [join(folder, 'first'), join(folder, 'second')];
  const b = new TabBridge();
  t.after(() => b.stop());
  const begun = b.listen(first, systemClock);
  b.stop();
  await begun;
  assert.equal(existsSync(first), false);

  // The host tries a part again whose start took too long, and nothing would ever close the server of the first try.
  await b.listen(first, systemClock);
  await Promise.all([b.listen(first, systemClock), b.listen(second, systemClock)]);
  assert.equal(existsSync(first), false);
  const socket = connect(second);
  await once(socket, 'connect');
  socket.write(frame({ start: true }));
  await once(socket, 'data');
  assert.ok(b.active);
  b.stop();
  await once(socket, 'close');
  assert.equal(existsSync(second), false);
});
