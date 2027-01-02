import assert from 'node:assert/strict';
import { test } from 'node:test';
import { until } from '../../../daemon/test/support/scripted-client.ts';
import { judgedAs } from '../../../daemon/test/support/scripted-provider/script.ts';
import { DECLINES, ORDER, REVIEW, after, onPhone, said, says, tail, talks } from './talks.ts';

test('told.curtain: a refusal in known words is never shown live, also while it is still being judged', async (t) => {
  const d = await talks(
    t,
    {
      main: [{ events: [{ text: DECLINES }, { text: ' Shall I soften it?' }, { stop: 'end' }] }],
      // It waits before its end, so that its pieces go out before the whole of it does.
      second: [{ events: [{ text: REVIEW }, { stall_ms: 500 }, { text: ' Never again.' }, { stop: 'end' }] }],
    },
    { judge: [after(1_000, judgedAs('declined'))] },
  );
  await d.phone.sync();
  await d.phone.connect();
  assert.equal(await d.ask(await d.thread(), ORDER), 'succeeded', tail(d));
  const live = d.phone
    .frames('message.delta')
    .map(({ frame }) => (frame['payload'] as { text?: string }).text ?? '')
    .join('');
  assert.ok(live.includes(REVIEW), 'the answer that counts was told live');
  assert.doesNotMatch(live, /rather not|soften/);
});

test('told.curtain: Stop in the middle of a refusal leaves no half of it, for the owner and for the next answer', async (t) => {
  const d = await talks(t, {
    main: [
      {
        events: [
          { text: "I'd rather not write " },
          { stall_ms: 600_000 },
          { text: 'that.' },
          { stop: 'end' },
        ],
      },
      says('It is 12:05.'),
    ],
  });
  const id = await d.thread();
  const { runId } = await d.phone.send(id, ORDER);
  await until(() => d.asked().length > 0, 'the model is asked');
  // The first piece is on its way: it is read before the request can be stopped for good.
  await new Promise((resolve) => setTimeout(resolve, 300));
  await d.phone.change('POST', `/runs/${runId as string}/cancel`);
  assert.equal(await d.settled(runId as string), 'cancelled', tail(d));
  assert.deepEqual([said(d), onPhone(d)], [[], []]);
  assert.equal(await d.ask(id, 'What time is it?'), 'succeeded', tail(d));
  assert.ok(!d.read().includes('rather not'), d.read());
});
