import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import type { Turn } from '../support/scripted-provider/script.ts';

const SECOND = {
  id: 'B',
  label: 'Another key',
  slug: 'other',
  wire: 'openai_compatible',
  model: 'second',
} as const;
const says = (provider: string, text: string): Turn => ({
  expect: { provider },
  events: [{ text }, { stop: 'end' }],
});
const cards = (d: WholeDaemon, threadId: string, kind: string) =>
  d
    .rows('SELECT id, state, body FROM cards WHERE thread_id = ? AND kind = ? ORDER BY id', threadId, kind)
    .map((c) => ({ state: c['state'], body: JSON.parse(String(c['body'])) as Record<string, unknown> }));
const texts = (d: WholeDaemon, threadId: string): unknown[] =>
  cards(d, threadId, 'notice').map((c) => c.body['text']);

test('journey: "use the other model for everyone": the owner sees what changes, says yes, and takes it back', async (t) => {
  const d = await wholeDaemon(t, [says('fake', 'One.'), says('other', 'Two.'), says('fake', 'Three.')], {
    signIns: [SECOND],
  });
  const [here, elsewhere] = [await d.thread(), await d.thread()];
  assert.equal(await d.ask(here, 'Hello'), 'succeeded', d.lines.slice(-6).join(''));

  assert.equal(
    await d.ask(here, 'Use the other model for everyone.'),
    'succeeded',
    d.lines.slice(-6).join(''),
  );
  const [card] = cards(d, here, 'model_picker');
  const change = card?.body['change'] as { lines: string[] };
  assert.equal(card?.body['title'], 'Use second for everyone?');
  assert.deepEqual(change.lines, [
    'Chief of staff in work still has none: this space may not use it',
    'Chief of staff in personal: main → second',
  ]);
  assert.equal(d.rows('SELECT 1 FROM model_choices').length, 0, 'nothing holds before the yes');

  await d.ask(here, 'Yes');
  assert.equal(cards(d, here, 'model_picker')[0]?.state, 'resolved');
  assert.deepEqual(texts(d, here), ['Everyone uses second from now on.']);
  assert.equal(await d.ask(elsewhere, 'And here?'), 'succeeded');

  await d.ask(here, 'Take it back');
  assert.match(String(texts(d, here).at(-1)), /^Taken back\. This talk uses main/);
  assert.equal(d.rows('SELECT 1 FROM model_choices').length, 0);
  assert.equal(await d.ask(elsewhere, 'And now?'), 'succeeded');
  d.script.check();
});

test('journey: a limit is reached in the middle of a talk, and the answer comes all the same with one honest line', async (t) => {
  const limit: Turn = {
    expect: { provider: 'fake' },
    events: [{ error: { code: 'provider_capacity', retryAfterMs: 3_600_000 } }],
  };
  const d = await wholeDaemon(
    t,
    [says('fake', 'One.'), limit, says('other', 'Two.'), says('other', 'Three.')],
    { signIns: [{ ...SECOND, role: 'background' }] },
  );
  const id = await d.thread();
  await d.ask(id, 'Hello');
  assert.deepEqual(texts(d, id), []);
  assert.equal(await d.ask(id, 'Go on'), 'succeeded', d.lines.slice(-6).join(''));
  const [line, ...more] = texts(d, id);
  assert.match(
    String(line),
    /^second answers here, because main cannot take more now\. It is back (at|on) .*\d\d:\d\d\.$/,
  );
  assert.deepEqual(more, []);
  assert.equal(await d.ask(id, 'And on'), 'succeeded');
  assert.equal(texts(d, id).length, 1, 'said once');
  d.script.check();
});
