import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Turn } from '../support/scripted-provider/script.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
/** Longer than any test waits. */
const never: Turn = { events: [{ stall_ms: 600_000 }, { stop: 'end' }] };

test('the started daemon: killed as it has taken a Stop, it does not go on with that run, also when no device asks again', async (t) => {
  let asked = 0;
  const d = await wholeDaemon(t, () => ((asked += 1) === 1 ? never : says('Too late.')));
  const thread = await d.thread();
  // The message is the first thing that it accepts, and the Stop is the second.
  const doomed = await d.asProcess({ XINU_FAULT: 'after_accept_commit:2' });
  const runId = (await d.phone.send(thread, 'Plan the trip.'))['runId'] as string;
  const end = performance.now() + 60_000;
  while (asked === 0 && performance.now() < end) await d.phone.sync();
  assert.equal(asked, 1, 'the run is at work');
  await d.phone.change('POST', `/runs/${runId}/cancel`, {}).catch(() => undefined);
  assert.equal((await doomed.ended).signal, 'SIGKILL');

  const again = await d.asProcess();
  assert.equal(await d.settled(runId), 'cancelled', again.lines().slice(-10).join('\n'));
  again.child.kill('SIGTERM');
  await again.ended;
  assert.equal(asked, 1, 'nothing more of it was asked of a model');
  assert.equal(d.rows("SELECT id FROM messages WHERE role = 'bot'").length, 0);
});
