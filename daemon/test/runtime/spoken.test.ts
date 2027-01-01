import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Json, MessageBlock } from '@xinu/proto';
import { item } from '../support/capture-lab.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { until } from '../support/model-lab.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { says } from '../support/teach-day.ts';
import { factsOf, fakeTool } from '../support/tool-start.ts';
import { BACKGROUND, type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

type Kind = 'typed' | 'spoken';

/** Sends one message as an app does, and gives its run. */
async function say(
  d: WholeDaemon,
  threadId: string,
  text: string,
  inputKind: Kind = 'spoken',
  pasted?: string,
): Promise<string> {
  const start = pasted === undefined ? -1 : text.indexOf(pasted);
  const ranges = [{ start, end: start + (pasted?.length ?? 0), kind: 'pasted' as const }];
  const blocks: MessageBlock[] = [{ type: 'text', text, inputKind, ...(start < 0 ? {} : { ranges }) }];
  const { runId } = await d.phone.send(threadId, text, { blocks: blocks as unknown as Json });
  return runId as string;
}

const states = (d: WholeDaemon): unknown[] =>
  d.rows('SELECT state FROM runs ORDER BY id').map((r) => r['state']);

/** A request without what is another one each time: the ids and the time of day. */
const bare = (seen: Seen | undefined): string =>
  JSON.stringify([seen?.head, seen?.blocks, seen?.tools])
    .replaceAll(/\b[a-z]{3}_[0-9A-Za-z]{10,}/g, 'ID')
    .replaceAll(/\d{1,2}:\d{2}(?::\d{2})?/g, 'TIME');

test('daemon.spoken: a spoken sentence is asked and worked on like the same one typed', async (t) => {
  const d = await wholeDaemon(t, [says('At noon.'), says('At noon.')]);
  const text = 'When does the ferry leave tomorrow?';
  for (const kind of ['typed', 'spoken'] as const) {
    const run = await say(d, await d.thread(), text, kind);
    assert.equal(await d.settled(run), 'succeeded', d.lines.slice(-8).join(''));
    const [row] = d.rows('SELECT source, attended FROM runs WHERE id = ?', run);
    assert.deepEqual([row?.['source'], row?.['attended']], ['owner', 1], kind);
  }
  d.script.check();
  const [typed, spoken, ...more] = d.script.seen;
  assert.equal(more.length, 0);
  assert.ok(bare(typed).includes(text), 'the request holds what was asked');
  assert.equal(bare(spoken), bare(typed));
  const kinds = d.rows("SELECT blocks FROM messages WHERE role = 'owner' ORDER BY id");
  assert.deepEqual(
    kinds.map((m) => (JSON.parse(String(m['blocks'])) as { inputKind: string }[])[0]?.inputKind),
    ['typed', 'spoken'],
  );
});

test('daemon.spoken: what the app sends for a spoken message is taken as it is', async (t) => {
  // `NoAudioLeavesTests` of the app compares what it sends with this file.
  const file = new URL('../../../proto/fixtures/spoken-message.json', import.meta.url);
  const { blocks } = JSON.parse(readFileSync(file, 'utf8')) as { blocks: Json };
  const d = await wholeDaemon(t, [says('At noon.')]);
  const { runId } = await d.phone.send(await d.thread(), '', { blocks });
  assert.equal(await d.settled(runId as string), 'succeeded', d.lines.slice(-8).join(''));
  const kept = d.rows("SELECT blocks FROM messages WHERE role = 'owner'");
  assert.deepEqual(
    kept.map((m) => JSON.parse(String(m['blocks'])) as Json),
    [blocks],
  );
  assert.ok(bare(d.script.seen[0]).includes('The boat at noon'));
});

test('daemon.spoken: a spoken "Stop." ends the run at work, and "stop at the bakery" does not', async (t) => {
  const waits: Turn = { events: [{ text: 'I look. ' }, { stall_ms: 600_000 }, { stop: 'end' }] };
  let asked = 0;
  const d = await wholeDaemon(t, () => {
    asked += 1;
    return waits;
  });
  const threadId = await d.thread();
  const run = await say(d, threadId, 'Plan the way home');
  await until('the model is asked', () => asked === 1);
  await say(d, threadId, 'Stop at the bakery.');
  assert.deepEqual(states(d), ['running'], 'it is one more wish for the same run');
  await say(d, threadId, 'Stop.');
  assert.equal(await d.settled(run), 'cancelled', d.lines.slice(-8).join(''));
});

test('daemon.spoken: a spoken "approve" beside an open approval decides nothing', async (t) => {
  const payload = new TextEncoder().encode('See you at noon');
  const post = fakeTool(
    'post',
    { send: { effect: 'external_effect' } },
    { facts: () => Promise.resolve(factsOf({ target: { to: 'the board' }, payload })) },
  );
  const sends: Turn = {
    events: [{ tool_call: { name: 'post', args: { op: 'send', text: 'hi' } } }, { stop: 'tool_calls' }],
  };
  let asked = 0;
  const d = await wholeDaemon(
    t,
    () => ((asked += 1) === 1 ? sends : says('It waits for your yes on the card.')),
    {
      tools: [post],
    },
  );
  const threadId = await d.thread();
  assert.equal(await d.settled(await say(d, threadId, 'Tell them.')), 'needs_owner');
  const open = (): number => d.rows("SELECT id FROM cards WHERE kind = 'approval' AND state = 'open'").length;
  assert.equal(open(), 1);
  const heard = (): number => d.rows("SELECT id FROM messages WHERE role = 'owner'").length;
  for (const words of ['Approve.', 'Yes, send it.', 'Resume.']) {
    const before = heard();
    await say(d, threadId, words);
    await until('the words are in the talk', () => heard() === before + 1);
  }
  assert.deepEqual(d.rows('SELECT id FROM approvals'), []);
  assert.equal(post.ran.length, 0);
  assert.deepEqual(
    d.rows('SELECT state FROM actions').filter((a) => a['state'] === 'confirmed'),
    [],
  );
  // The card still takes the signed yes.
  assert.equal(open(), 1);
  await d.approve();
  await until('it is sent once', () => post.ran.length === 1);
});

test('daemon.spoken: a card number that was spoken is in no message and in no request', async (t) => {
  const d = await wholeDaemon(t, () => says('It is in your vault.'));
  const number = '4111 1111 1111 1111';
  const run = await say(d, await d.thread(), `the travel card: ${number} exp 04/29`);
  assert.equal(await d.settled(run), 'succeeded', d.lines.slice(-8).join(''));
  const digits = number.replaceAll(' ', '');
  const without = (where: string, text: string): void =>
    assert.ok(!text.replaceAll(/[\s-]/g, '').includes(digits), where);
  without('messages', JSON.stringify(d.rows('SELECT blocks FROM messages')));
  without('events', JSON.stringify(d.rows('SELECT payload FROM events')));
  without('requests', JSON.stringify([d.script.seen, d.server.calls()]));
  without('log', d.lines.join(''));
  assert.equal(d.rows('SELECT item_id FROM vault_versions').length, 1, 'it was put into the vault');
  assert.match(
    String(d.rows("SELECT blocks FROM messages WHERE role = 'owner'")[0]?.['blocks']),
    /travel card/,
  );
});

test('daemon.spoken: a spoken "remember that" is kept as the owner\'s word, and a paste beside it is not', async (t) => {
  // The model that reads the messages finds both each time. What of it counts is not for the model to say.
  const found = [
    item({ subject: 'the umbrella', predicate: 'place', value: 'behind the door' }),
    item({ subject: 'the fence', predicate: 'colour', value: 'dark green' }),
  ];
  const d = await wholeDaemon(
    t,
    (seen) => says(seen.model === BACKGROUND ? JSON.stringify({ items: found }) : 'Fine.'),
    { background: true },
  );
  assert.equal(await d.host.need('memory'), 'ready', d.lines.slice(-8).join(''));
  const kept = async (text: string, pasted?: string): Promise<unknown[]> => {
    const run = await say(d, await d.thread(), text, 'spoken', pasted);
    assert.equal(await d.settled(run), 'succeeded', d.lines.slice(-8).join(''));
    await until('the reading', () => d.rows('SELECT 1 FROM memory_due WHERE read = 0').length === 0);
    return d.rows('SELECT value, origin FROM facts ORDER BY created_at, id').map((f) => ({ ...f }));
  };
  const umbrella = { value: 'behind the door', origin: 'owner' };
  const fence = 'The fence is dark green';
  assert.deepEqual(await kept(`Remember that the umbrella is behind the door. ${fence}`, fence), [umbrella]);
  // The same sentence counts once it is spoken.
  assert.deepEqual(await kept(`Remember this too. ${fence}`), [
    umbrella,
    { value: 'dark green', origin: 'owner' },
  ]);
});

test('daemon.spoken: the first sentence of an answer is there to be read while the model still writes', async (t) => {
  const answer: Turn = {
    events: [
      { text: 'At noon. ', chunks: 3 },
      { stall_ms: 1000 },
      { text: 'It leaves from pier two.' },
      { stop: 'end' },
    ],
  };
  const modelClock = new FakeClock();
  const d = await wholeDaemon(t, [answer], { modelClock });
  await d.phone.sync();
  await d.phone.connect();
  const threadId = await d.thread();
  const pieces = (): string =>
    d.phone
      .frames('message.delta')
      .map(({ frame }) => (frame['payload'] as { text: string }).text)
      .join('');
  const from = performance.now();
  const run = await say(d, threadId, 'When does the ferry leave?');
  await until('the first sentence', () => pieces().startsWith('At noon.'));
  const took = Math.round(performance.now() - from);
  t.diagnostic(`first sentence after ${took} ms with a model that answers at once`);
  assert.deepEqual(d.rows("SELECT id FROM messages WHERE role = 'bot'"), [], 'the answer is not over');
  await modelClock.advance(1000);
  assert.equal(await d.settled(run), 'succeeded', d.lines.slice(-8).join(''));
  // What still waited to be sent comes with the stored message, which holds all of it.
  const kept = d.rows("SELECT blocks FROM messages WHERE role = 'bot'").map((m) => String(m['blocks']));
  assert.match(kept.join(''), /At noon\..*pier two\./);
  // Without a gap, and with the word that the store would take it as it is: only then does an app read it.
  const told = new Map<number, number>();
  for (const { frame } of d.phone.frames('message.delta')) {
    const p = frame['payload'] as { blockIndex: number; text: string; cleanFrom?: number };
    const from = told.get(p.blockIndex) ?? 0;
    assert.equal(p.cleanFrom, from);
    told.set(p.blockIndex, from + p.text.length);
  }
  assert.ok(took < 5000, `${took} ms`);
});

test('daemon.spoken: running text that holds a secret is not offered to be read aloud', async (t) => {
  const answer: Turn = {
    events: [{ text: 'It is here. password: hunter2x\nGood night.' }, { stall_ms: 1000 }, { stop: 'end' }],
  };
  const modelClock = new FakeClock();
  const d = await wholeDaemon(t, [answer], { modelClock });
  await d.phone.sync();
  await d.phone.connect();
  const run = await say(d, await d.thread(), 'What is it?');
  // While the model still writes: afterwards the stored message comes in place of the running text.
  await until('the running text', () => d.phone.frames('message.delta').length > 0);
  await modelClock.advance(1000);
  assert.equal(await d.settled(run), 'succeeded', d.lines.slice(-8).join(''));
  const told = d.phone.frames('message.delta').map(({ frame }) => frame['payload'] as { cleanFrom?: number });
  assert.ok(told.length > 0);
  assert.ok(told.every((p) => p.cleanFrom === undefined));
  const [kept] = d.rows("SELECT blocks FROM messages WHERE role = 'bot'");
  assert.doesNotMatch(String(kept?.['blocks']), /hunter/);
});
