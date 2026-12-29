import assert from 'node:assert/strict';
import { once } from 'node:events';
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
  const result = { site: 'https://example.test', items: [{ name: 'Save', ref: 'one', kind: 'button' }] };
  socket.write(frame({ request, result }));
  assert.deepEqual(await ask, result);
  assert.deepEqual(b.details('click', { ref: 'one' }, 'run'), {
    site: result.site,
    control: 'Save',
    kind: 'button',
  });
  assert.throws(() => b.details('click', { ref: 'two' }, 'run'));
  assert.throws(() => b.details('click', { ref: 'one' }, 'other'));
  await assert.rejects(b.ask('read', {}, t.signal, 'other'));
  const waiting = b.ask('read', {}, t.signal, 'run');
  assert.throws(() => b.details('click', { ref: 'one' }, 'run'));
  socket.end();
  await assert.rejects(waiting);
  await assert.rejects(b.ask('read', {}, t.signal, 'run'));
});
