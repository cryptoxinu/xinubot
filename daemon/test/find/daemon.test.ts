import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { makePdf } from '../fixtures/workbooks/docs.ts';
import { sends } from '../documents/support/talk.ts';
import { textOf } from '../support/loop-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const HOUR = 60 * 60_000;
const CANARY = 'canary-7f3a-in-the-text';
const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const find = (query: JsonObject): Turn => call('find_file', { op: 'search', query });

test('daemon.find: a sentence finds the file that lies in another chat, with its place and why, and nothing is opened', async (t) => {
  const d = await wholeDaemon(t, [
    says('I keep it.'),
    ...[find({ words: ['harbour', 'lease'], about: 'the lease from last spring' }), says('Here it is.')],
    ...[find({ words: ['orchid'] }), says('I did not find it.')],
  ]);
  const lease = makePdf([[[50, 800, `Rent for the harbour flat. ${CANARY}`]]]);
  const first = await d.thread();
  await d.settled(await sends(d.phone, first, 'Keep this.', 'Lease Harbour Street.pdf', lease));

  assert.equal(
    await d.ask(await d.thread(), 'Find the lease from last spring.'),
    'succeeded',
    d.lines.slice(-8).join(''),
  );
  const seen = textOf(d.script.seen.at(-1)).replaceAll('\\', '');
  assert.match(seen, /"found":true,"isClear":true/);
  assert.match(seen, /"name":"Lease Harbour Street\.pdf"/);
  assert.match(seen, /"place":"Your chats/);
  assert.match(seen, /"why":\["name"/);
  assert.equal(seen.includes(CANARY), false, 'nothing of what stands in it');

  assert.equal(await d.ask(await d.thread(), 'Find the paper about the orchid.'), 'succeeded');
  const none = textOf(d.script.seen.at(-1)).replaceAll('\\', '');
  assert.match(none, /"found":false/);
  assert.match(none, /"place":"Your chats","state":"searched","found":0/);
  assert.equal(none.includes('Lease Harbour'), false, 'no weak match is shown as the answer');
  assert.equal(d.lines.join('').includes('Lease Harbour'), false, 'no name in the log');

  // find.idle: a day without a request.
  const steps = (): unknown => d.rows("SELECT count(*) AS n FROM steps WHERE tool = 'find_file'")[0]?.['n'];
  const [before, asked] = [steps(), d.script.seen.length];
  for (let hour = 0; hour < 24; hour += 1) await d.waited(HOUR);
  assert.deepEqual([steps(), d.script.seen.length], [before, asked]);
});
