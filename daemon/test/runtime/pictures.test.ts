import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { MessageBlock } from '@xinu/proto';
import type { ModelRef } from '../../src/models/types.ts';
import { promptPart } from '../../src/prompt/parts.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { noteReader } from '../../src/runtime/pictures.ts';
import { until } from '../support/engine-start.ts';
import { BACKGROUND, type LoopTest, MAIN, calls, loopLab, says, textOf } from '../support/loop-lab.ts';
import type { ScriptEvent, ScriptModel, Seen, Turn } from '../support/scripted-provider/script.ts';
import { fakeTool, words } from '../support/tool-start.ts';

const NONE = { spaces: [], private: false, untrusted: false, privateSources: [] };
const think: ScriptEvent = { think: 'what is in it' };
/** Refuses a request whose part before an answer with provider state has changed. */
const SEES: ScriptModel = { ...MAIN, tokensPerByte: 1 / 3.5, bindsHistory: true };
const BLIND: ScriptModel = { ...SEES, provider: 'blind', capabilities: ['cache', 'reasoning'] };

async function lab(t: TestContext, o: { models?: ScriptModel[]; notes?: boolean } = {}) {
  const models = o.models ?? [SEES];
  const [primary, ...fallback] = models.map(({ provider, model }): ModelRef => ({ provider, model }));
  assert.ok(primary !== undefined);
  const model = { primary, fallback, background: { provider: 'notes', model: 'background' } };
  const notes = new Map<string, string>();
  let shot = '';
  const camera = fakeTool('camera', {
    read: { does: ({ n }) => words(`page ${JSON.stringify(n)}`) },
    look: {
      does: () => ({
        ...words(''),
        content: [{ type: 'image', blob: shot, mediaType: 'image/jpeg' }],
      }),
    },
  });
  const x = await loopLab(t, [], {
    wire_: 'anthropic',
    models: [...models, { ...BACKGROUND, provider: 'notes' }],
    tools: [camera],
    ...(o.notes === true && { pictures: { attachmentNote: (blob) => notes.get(blob) ?? '' } }),
    extend() {
      promptPart('bot', () => Promise.resolve({ model }), ['model']);
    },
  });
  x.policy.allow('camera.read', 'camera.look');
  const put = async (bytes: string, mediaType = 'image/png'): Promise<string> => {
    const data = new TextEncoder().encode(bytes);
    const about = { mediaType, origin: 'owner', labels: NONE, maxBytes: 1_000 } as const;
    const one = async function* (): AsyncGenerator<Uint8Array> {
      yield await Promise.resolve(data);
    };
    return (await x.h.port('blobs').put(one(), about)).sha256;
  };
  const blob = await put('the pixels of a whiteboard');
  shot = await put('the pixels of a screen', 'image/jpeg');
  const file: MessageBlock = {
    type: 'attachment',
    blob,
    name: 'board.png',
    mediaType: 'image/png',
    size: 26,
    inputKind: 'attached',
  };
  const send = async (thread: string, text: string, ...more: MessageBlock[]): Promise<string> => {
    const run = await x.sendBlocks(thread, [{ type: 'text', text, inputKind: 'typed' }, ...more]);
    x.script.check();
    assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-8).join(''));
    return run;
  };
  return { x, thread: x.thread(), notes, blob, shot, file, send };
}
const read = (n: number): Turn => ({
  events: [think, ...calls({ name: 'camera', args: { op: 'read', n } }).events],
});
const look: Turn = { events: [think, ...calls({ name: 'camera', args: { op: 'look' } }).events] };
const pixels = (s: Seen): number =>
  s.blocks.filter((b) => b.type === 'image' || (b.type === 'tool_result' && b.body.includes('base64,')))
    .length;
const shows = (x: LoopTest): number[] =>
  x.asked.map(
    (r) =>
      r.messages
        .flatMap((m) => m.content.flatMap((b) => (b.type === 'tool_result' ? b.content : [b])))
        .filter((b) => b.type === 'image').length,
  );
const bodies = (s: Seen | undefined): string[] =>
  (s?.blocks ?? []).filter((b) => b.state === undefined).map((b) => `${b.role} ${b.type} ${b.body}`);
/** Every request holds all of the one before it. */
function grows(seen: readonly (Seen | undefined)[]): void {
  for (const [i, s] of seen.entries()) {
    const before = i === 0 ? [] : bodies(seen[i - 1]);
    assert.deepEqual(bodies(s).slice(0, before.length), before, `request ${i + 1}`);
  }
}

test('pictures.once: pixels go out with one request, and from the second one on nothing before it changes', async (t) => {
  const { x, thread, blob, file, send } = await lab(t);
  x.script.add(says('hello', [think]));
  await send(thread, 'hi');
  x.script.add(read(1), read(2), says('a plan with four boxes', [think]));
  await send(thread, 'what is this?', file);
  for (const n of [3, 4]) {
    x.script.add(read(n), says('yes', [think]));
    await send(thread, `question ${n}`);
  }
  // Also after a restart and a pause longer than any cache.
  await x.crash();
  x.script.add(says('still', [think]));
  await send(thread, 'and now?');
  await x.clock.advance(12 * 60_000);
  x.script.add(says('and still', [think]));
  await send(thread, 'and later?');
  assert.deepEqual(shows(x), [0, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(
    x.script.seen.reduce((n, s) => n + pixels(s), 0),
    1,
  );
  const line = `[Attached file: board.png, image/png, 26 bytes, at in/board-${blob.slice(0, 6)}.png, file ${blob}]`;
  for (const s of x.script.seen.slice(1)) assert.equal(textOf(s).split(line).length, 2);
  grows(x.script.seen.slice(2, 9));
  // Before the picture nothing changes at all.
  const first = bodies(x.script.seen[1]);
  const at = first.findIndex((b) => b.includes(line));
  assert.ok(at > 2);
  assert.deepEqual(bodies(x.script.seen[2]).slice(0, at + 1), first.slice(0, at + 1));
  // What is written to a cache never holds the pixels, as nothing would read it back.
  const marks = x.script.seen[1]?.blocks.flatMap((b, i) => (b.mark ? [i] : [])) ?? [];
  assert.ok(marks.length > 0 && Math.max(...marks) < at);
  // The steps say the same as what is held in memory.
  const { history } = await x.context(thread);
  assert.ok(!JSON.stringify(history).includes('"image"'));
});

test('pictures.once: the note stands in its place from the second request on, the same after a restart and in a new session', async (t) => {
  const { x, thread, notes, blob, file, send } = await lab(t, { notes: true });
  const note = `[Picture board.png: "ROADMAP Q3"; a whiteboard with four boxes. File ${blob}]`;
  x.script.add({
    // The answer to the request that shows it brings the note.
    get events() {
      notes.set(blob, note);
      return read(1).events;
    },
  });
  x.script.add(says('four boxes', [think]));
  await send(thread, 'what is this?', file);
  notes.set(blob, 'another text, which comes too late');
  x.script.add(says('yes'));
  await send(thread, 'sure?');
  await x.crash();
  x.script.add(says('yes'));
  await send(thread, 'really?');
  assert.deepEqual(shows(x), [1, 0, 0, 0]);
  const [first, ...rest] = x.script.seen;
  assert.match(
    textOf(first),
    /\[Attached file: board\.png, image\/png, 26 bytes, at in\/board-[0-9a-f]{6}\.png, file /,
  );
  grows(rest);
  for (const s of rest) {
    assert.ok(textOf(s).includes(note));
    assert.doesNotMatch(textOf(s), /Attached file|too late/);
  }
  // A new session has the note as well: first in the digest, and word for word in the last exchanges.
  notes.set(blob, note);
  await x.clock.advance(31 * 60_000);
  x.script.add(says('a plan'));
  await send(thread, 'what was it?');
  assert.match(
    textOf(x.script.seen.at(-1)),
    /the owner wrote: what is this\?\n[^\n]*: a program described what the owner had attached: \[Picture board\.png: "ROADMAP Q3"/,
  );
  x.script.add(says('the same'));
  await send(thread, 'and this one?', file);
  await x.clock.advance(31 * 60_000);
  x.script.add(says('yes'));
  await send(thread, 'both?');
  assert.ok(
    textOf(x.script.seen.at(-1)).includes(
      `and this one?\n[a program described what the owner had attached:]\n${note}`,
    ),
  );
  assert.doesNotMatch(textOf(x.script.seen.at(-1)), /Attached file/);
  assert.deepEqual(shows(x), [1, 0, 0, 0, 0, 1, 0]);
});

for (const [name, breaks] of [
  ['before it was seen', { events: [{ error: { code: 'provider_quota' } }] }],
  ['in the middle of the answer to it', { events: [{ text: 'I see' }, { cut: true }] }],
] as [string, Turn][])
  test(`pictures.once: a switch ${name} to a model without vision goes on from the line`, async (t) => {
    const { x, thread, blob, file, send } = await lab(t, { models: [SEES, BLIND] });
    x.script.add(breaks, says('It is a file with the name board.png', [think]));
    await send(thread, 'what is this?', file);
    assert.deepEqual(
      x.script.seen.map((s) => s.provider),
      ['fake', 'blind'],
    );
    assert.equal(pixels(x.script.seen[1] as Seen), 0);
    assert.match(
      textOf(x.script.seen[1]),
      new RegExp(`file ${blob}\\]\\n\\[This model cannot see the picture`),
    );
    x.script.add(says('as I said', [think]));
    await send(thread, 'and?');
    assert.deepEqual(shows(x).slice(1), [0, 0]);
  });

test('pictures.once: after the first request any model goes on, in the middle of a run and later', async (t) => {
  const { x, thread, file, send } = await lab(t, { models: [SEES, BLIND] });
  x.script.add(read(1), { events: [{ text: 'So' }, { cut: true }] }, read(2), says('four boxes', [think]));
  await send(thread, 'what is this?', file);
  assert.deepEqual(
    x.script.seen.map((s) => s.provider),
    ['fake', 'fake', 'blind', 'blind'],
  );
  assert.deepEqual(shows(x), [1, 0, 0, 0]);
  grows(x.script.seen.slice(1));
  assert.doesNotMatch(textOf(x.script.seen.at(-1)), /cannot see/);
});

test('pictures.once: a new picture goes to a model that can see it, also when another stands first', async (t) => {
  const { x, thread, file, send } = await lab(t, { models: [BLIND, SEES] });
  x.script.add(says('hello'));
  await send(thread, 'hi');
  x.script.add(says('four boxes'));
  await send(thread, 'what is this?', file);
  x.script.add(says('yes'));
  await send(thread, 'sure?');
  assert.deepEqual(
    x.script.seen.map((s) => s.provider),
    ['blind', 'fake', 'blind'],
  );
  assert.deepEqual(shows(x), [0, 1, 0]);
});

test('pictures.once: a picture from a tool has a line too, and is shown once', async (t) => {
  const { x, thread, shot, send } = await lab(t);
  x.script.add(look, read(1), says('a login screen', [think]));
  await send(thread, 'look at the screen');
  assert.deepEqual(shows(x), [0, 1, 0]);
  const line = `[Attached file: image/jpeg, 22 bytes, file ${shot}]`;
  for (const s of x.script.seen.slice(1)) assert.ok(textOf(s).includes(line));
  assert.doesNotMatch(JSON.stringify(x.script.seen[2]), /aGUgcGl4ZWxz|image\/jpeg:/);
  await x.crash();
  x.script.add(says('yes', [think]));
  await send(thread, 'sure?');
  grows(x.script.seen.slice(2));
});

test('pictures.once: one that comes while the model answers is shown with the next request', async (t) => {
  const { x, thread, file } = await lab(t);
  x.script.add(
    { events: [{ text: 'let me see' }, { stall_ms: 1_000 }, { stop: 'end' }] },
    says('four boxes'),
  );
  const run = x.say(thread, 'I will send you something');
  await until('it speaks', () => x.deltas.length > 0);
  x.tx((tx) =>
    tx.acceptOwnerMessage({
      ...{ deviceId: x.e.newId('dev'), clientOpId: 'more', threadId: thread },
      blocks: [{ type: 'text', text: 'here', inputKind: 'typed' }, file],
    }),
  );
  x.e.notify(thread);
  await x.clock.advance(1_000);
  await x.settled(run);
  x.script.check();
  assert.deepEqual(shows(x), [0, 1]);
  assert.equal(x.run(run).state, 'succeeded');
});

test('pictures.once: a crash before the answer shows it again, and only then', async (t) => {
  const { x, thread, file } = await lab(t);
  x.script.add({ events: [{ stall_ms: 60_000 }, { stop: 'end' }] });
  const sent = x.sendBlocks(thread, [{ type: 'text', text: 'what is this?', inputKind: 'typed' }, file]);
  sent.catch(() => undefined);
  await until('it is asked', () => x.script.seen.length === 1);
  x.script.add(read(1), says('four boxes'));
  await x.crash();
  const run = x.messages(thread)[0]?.runId ?? '';
  await x.settled(run);
  x.script.check();
  assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-8).join(''));
  assert.deepEqual(shows(x), [1, 1, 0]);
});

test('pictures.of_a_talk: a word taken out of this conversation does not come back with the note of a picture', () => {
  const redactor = new PatternRedactor();
  // An ordinary word: nothing but the conversation says that it is the value.
  const swaps = [{ words: 'summer', standIn: '[vault: Know]', item: 'itm_1' }];
  redactor.withhold({ threads: ['thr_a'], swaps });
  const noteOf = noteReader({
    log: () => assert.fail('nothing goes wrong'),
    redactor: () => redactor,
    pictures: () => ({ attachmentNote: () => '[Picture board.png: "a house for the summer"]' }),
  });
  assert.equal(noteOf('b', 'thr_a'), '[Picture board.png: "a house for the [vault: Know]"]');
  assert.equal(noteOf('b', 'thr_b'), '[Picture board.png: "a house for the summer"]');
});
