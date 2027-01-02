import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import type { Redactor } from '../../src/ports.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { swapped } from '../../src/redact/withheld.ts';

const shed = { words: '4471', standIn: '[vault: Shed]', item: 'itm_1' };
const know = { words: 'summer', standIn: '[vault: Know]', item: 'itm_2' };
const [here, there] = [{ thread: 'thr_a' }, { thread: 'thr_b' }];
const inMemory = { ...here, inMemory: true } as const;

test('redact.withheld: words that were found late go out of all that is redacted, until the last one lets go', () => {
  const redactor = new PatternRedactor();
  const said = { v: 1, args: { text: 'shed 4471, order 44718', list: ['4471'] } };
  assert.deepEqual(redactor.withoutWithheld(said, here), said);

  const held = { threads: ['thr_a'], swaps: [shed] };
  for (const letsGo of [redactor.withhold(held), redactor.withhold(held)]) {
    // A longer number that only begins with it is another one.
    assert.deepEqual(redactor.withoutWithheld(said, here), {
      v: 1,
      args: { text: 'shed [vault: Shed], order 44718', list: ['[vault: Shed]'] },
    });
    assert.equal(redactor.redact('the 4471 shed', 'store', here).text, 'the [vault: Shed] shed');
    letsGo();
  }
  assert.equal(redactor.redact('the 4471 shed', 'store', here).text, 'the 4471 shed');
});

test('redact.withheld: what points into a text points at the same words afterwards', () => {
  const redactor = new PatternRedactor();
  redactor.withhold({ threads: ['thr_a'], swaps: [shed] });
  const text = 'use 4471 and ask @kim';
  const at = text.indexOf('@kim');
  const block = { type: 'text', text, ranges: [{ start: at, end: at + 4, kind: 'mention' }] };
  const out = redactor.withoutWithheld(block, here);
  const [range] = out.ranges;
  assert.equal(out.text.slice(range?.start, range?.end), '@kim');
  assert.ok(!JSON.stringify(out).includes('4471'));
});

test('withheld.thread: another conversation keeps its words, and so does what is of none', () => {
  const redactor = new PatternRedactor();
  redactor.withhold({ threads: ['thr_a'], swaps: [know] });
  const text = 'a house for the summer';
  assert.equal(redactor.redact(text, 'store', here).text, 'a house for the [vault: Know]');
  for (const whose of [there, { thread: null }, null])
    assert.equal(redactor.redact(text, 'store', whose).text, text);
  assert.equal(redactor.redact(text, 'log').text, 'a house for the [vault: Know]');
});

test('withheld.named: whoever cleans a text says of which conversation it is, or that it is of none', () => {
  const redactor: Redactor = new PatternRedactor();
  // @ts-expect-error the compiler names every caller that leaves it out
  assert.equal(redactor.redact('words', 'store').text, 'words');
  // @ts-expect-error of a value too
  assert.equal(redactor.redactJson('words', 'store').value, 'words');
  // @ts-expect-error and nobody says it by saying nothing
  assert.equal(redactor.redact('words', 'store', {}).text, 'words');
});

test('withheld.marked: a value that is no ordinary word goes also out of what names no conversation', () => {
  const redactor = new PatternRedactor();
  redactor.withhold({ threads: ['thr_a'], swaps: [shed] });
  assert.equal(redactor.redact('4471', 'provider').text, '[vault: Shed]');
  assert.equal(redactor.redact('4471', 'store', there).text, '4471');
});

test('withheld.owner: words of the owner are stored as the intake left them, and a copy loses the message that gave it', () => {
  const redactor = new PatternRedactor();
  const was = 'they know me as Summer';
  redactor.withhold({ threads: ['thr_a'], swaps: [know, shed], was: [was] });
  const message = { role: 'owner', blocks: [{ type: 'text', text: was }] };
  assert.deepEqual(redactor.redactJson({ message }, 'store', here).value, { message });
  const part = (kind: string, text: string): JsonObject => ({ kind, block: { type: 'text', text } });
  assert.deepEqual(
    redactor.withoutWithheld(
      [part('owner', was), part('owner', 'to Crete in summer, 4471'), part('bot', 'Summer it is')],
      inMemory,
    ),
    [
      part('owner', 'they know me as [vault: Know]'),
      part('owner', 'to Crete in summer, [vault: Shed]'),
      part('bot', '[vault: Know] it is'),
    ],
  );
});

test('withheld.form: a word that is also the name of a kind or a role leaves the record whole', () => {
  for (const words of ['typed', 'text', 'type', 'owner', 'queued', 'tool', 'user', 'bot', 'end', 'send']) {
    const redactor = new PatternRedactor();
    redactor.withhold({ threads: ['thr_a'], swaps: [{ ...know, words }], was: [`it is ${words}`] });
    const step = (said: string): JsonObject => ({
      ...{ v: 2, sessionId: 'ses_1', reason: 'end', through: 3 },
      input: [
        {
          role: 'user',
          parts: [{ kind: 'owner', block: { type: 'text', text: `it is ${said}` } }],
          run: 'r',
        },
      ],
      output: {
        role: 'assistant',
        parts: [
          { kind: 'bot', block: { type: 'text', text: `so ${said}?` } },
          {
            kind: 'bot',
            block: {
              type: 'tool_call',
              id: 'c1',
              name: 'tool',
              args: { op: 'send', type: 'text', text: said },
            },
          },
        ],
      },
    });
    const out = redactor.withoutWithheld(step(words), inMemory);
    assert.deepEqual(out, step(know.standIn), words);
    const event = (text: string): JsonObject => ({
      messageId: 'msg_1',
      block: { type: 'text', inputKind: 'typed', text },
    });
    assert.deepEqual(
      redactor.redactJson(event(words), 'store', here).value,
      event(know.standIn),
      `the event of ${words}`,
    );
  }
});

test('withheld.number: a value that is stored as a number goes as well, and a count or a place stays', () => {
  const [pin, short] = [
    { words: '4471829', standIn: '[vault: Shed]', item: 'itm_1' },
    { words: '12', standIn: '[vault: Few]', item: 'itm_3' },
  ];
  const redactor = new PatternRedactor();
  redactor.withhold({ threads: ['thr_a'], swaps: [pin, short] });
  const said = (of: Json): JsonObject => ({ v: 12, at: 4471829, args: { pin: of, list: [1, of], n: 12 } });
  assert.deepEqual(redactor.withoutWithheld(said(4471829), here), said('[vault: Shed]'));
  // Another number of which it is a part is no such value.
  for (const other of [44718291, 4471, -5])
    assert.deepEqual(redactor.withoutWithheld(said(other), here), said(other));

  // What a bot composed for the screen has numbers by any name, and what holds it together is none of them.
  const only = (value: Json): JsonObject => ({ id: 'each', value });
  assert.deepEqual(swapped(only(4471829), [pin]), only(4471829));
  assert.deepEqual(swapped(only(4471829), [pin], { numbers: true }), only('[vault: Shed]'));
  assert.deepEqual(swapped({ at: 4471829 }, [pin], { numbers: true }), { at: 4471829 });
  assert.deepEqual(swapped(only(12), [short], { numbers: true }), only(12));
});

test('withheld.stops: a text that is still written stops inside of a value only in the conversation that keeps it', () => {
  const redactor = new PatternRedactor();
  assert.equal(redactor.stopsInside('a house for the sum', here), false);
  const letsGo = redactor.withhold({ threads: ['thr_a'], swaps: [know] });
  assert.equal(redactor.stopsInside('a house for the sum', here), true);
  assert.equal(redactor.stopsInside('a house for the sun', here), false);
  for (const whose of [there, { thread: null }, null])
    assert.equal(redactor.stopsInside('a house for the sum', whose), false);
  letsGo();
  assert.equal(redactor.stopsInside('a house for the sum', here), false);
});

test('redact.stops: behind the name of a secret an open quote can hold whole sentences, and a closed one holds none', () => {
  const redactor = new PatternRedactor();
  for (const text of ["password: 'come in. Then", 'The password is "come in. Then', 'api_key = "one. Two'])
    assert.equal(redactor.stopsInside(text, here), true, text);
  for (const text of ["password: 'come in' and", 'She said "come in. Then', 'The password is not here. It'])
    assert.equal(redactor.stopsInside(text, here), false, text);
});
