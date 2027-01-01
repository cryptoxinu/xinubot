import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MeetingAsked } from '@xinu/proto';
import { call, notesDesk, says } from '../support/fake-notes.ts';
import { textOf } from '../support/loop-lab.ts';
import { OpenApp } from '../support/open-app.ts';
import { until } from '../support/scripted-client.ts';

// R-680 with the lock: whoever holds a locked phone or wears the Watch could be anybody, so their words alone open no
// microphone. In the open app the same words are the owner's, and are done at once.

const START = call('tool_call', { op: 'call', name: 'meeting', operation: 'start', args: {} });
const ORDER = 'Take notes of this meeting';

test('meetings.closed: while the app is closed no Mac begins to listen, and in the open app it is asked at once', async (t) => {
  const x = await notesDesk(t);
  const { d } = x;
  const why = (): string => d.lines.slice(-8).join('');
  assert.equal(await d.host.need('meetings'), 'ready', why());
  const mac = x.mac.device;
  const asked = (): MeetingAsked[] =>
    mac.frames('meeting.asked').map(({ frame }) => frame['payload'] as unknown as MeetingAsked);
  const app = new OpenApp(d.phone, () => d.host.clock.now());
  await app.open();

  for (const way of ['watch', 'siri']) {
    x.next.push(START, says('It waits for you.'));
    const { runId } = await d.phone.send(await d.thread(), ORDER, { way });
    assert.equal(await d.settled(runId as string), 'needs_owner', `${way}: ${why()}`);
    const [action] = d.rows('SELECT decision FROM actions WHERE run_id = ?', runId as string);
    assert.match(String(action?.['decision']), /while_closed/, way);
    x.next.length = 0;
  }
  assert.deepEqual(asked(), [], 'a Mac was asked before the owner');

  x.next.push(START, says('Not yet.'));
  const { runId } = await app.say(await d.thread(), ORDER);
  await until(() => asked().length === 1, 'the Mac is asked');
  const [q] = asked();
  assert.equal(q?.what, 'start');
  await mac.call('POST', '/meetings/answers', { askId: q?.askId ?? '', reason: 'unsupported' });
  assert.equal(await d.settled(runId as string), 'succeeded', why());
  assert.match(textOf(d.script.seen.at(-1) ?? assert.fail()), /cannot write down what is said yet/);
});
