import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject, Labels, ThreadRecord } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { filler, requestTokens, textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { notMe, pairAtHost } from '../support/strangers.ts';
import { NO_LABELS, typed } from '../support/temp-store.ts';
import { fakeTool, words } from '../support/tool-start.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const MINUTE = 60_000;
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const calls = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
const latest = (d: WholeDaemon): string => d.lines.slice(-8).join('');

/** The ids of what stands in a talk, the first one first. */
const messages = (d: WholeDaemon, threadId: string): string[] =>
  d.rows('SELECT id FROM messages WHERE thread_id = ? ORDER BY n', threadId).map((m) => String(m['id']));
/** A new talk that goes on from this message, as an app opens it. */
async function fork(
  d: WholeDaemon,
  messageId: string | undefined,
  more: JsonObject = {},
  by: ScriptedDevice = d.phone,
): Promise<ThreadRecord> {
  const body = { bot: 'primary', space: 'personal', from: messageId ?? '', ...more };
  return (await by.change('POST', '/threads', body))['thread'] as unknown as ThreadRecord;
}
/** Says something there, and gives the first request that the model got for it. */
async function ask(d: WholeDaemon, threadId: string, text: string): Promise<Seen> {
  const from = d.script.seen.length;
  assert.equal(await d.ask(threadId, text), 'succeeded', latest(d));
  return d.script.seen[from] ?? assert.fail('nothing was asked');
}
const spoken = (s: Seen): [string, string | undefined][] => s.blocks.map((b) => [b.role, b.text]);
const inFiles = (d: WholeDaemon, text: string): boolean => {
  const folder = join(d.root, 'blobs');
  return readdirSync(folder).some((f) => readFileSync(join(folder, f), 'latin1').includes(text));
};
async function purge(d: WholeDaemon, ...refs: string[]): Promise<void> {
  const done = (): number => d.rows("SELECT 1 FROM memory_audit WHERE op = 'purge_done'").length;
  const before = done();
  const authority = d.phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
  await d.phone.change('POST', '/memory/purge', { refs, authority });
  await until('the purge', () => done() > before);
}

/** A talk of two questions and two answers, and what the model says after them. */
async function twoRounds(t: TestContext, ...more: Turn[]) {
  const d = await wholeDaemon(t, [says('Pack the tent.'), says('Take the early ferry.'), ...more]);
  const old = await d.thread();
  await ask(d, old, 'What do I need for the island?');
  await ask(d, old, 'And how do I get there?');
  return { d, old, said: messages(d, old) };
}

test('fork.goes_on: a new talk knows what was said up to one message, and the old one goes on by itself', async (t) => {
  const { d, old, said } = await twoRounds(t, says('Four people.'), says('At eight.'), says('Four.'));
  const made = await fork(d, said[1], { title: 'The island, with friends' });
  assert.equal(made.title, 'The island, with friends');
  const [event] = d.rows(
    "SELECT seq FROM events WHERE type = 'message.created' AND payload ->> '$.message.id' = ?",
    said[1] ?? '',
  );
  assert.deepEqual(made.forkedFrom, { threadId: old, messageId: said[1], seq: event?.['seq'] });
  // An app that starts anew is told of it as well, and nothing was copied.
  const { threads } = (await d.phone.snapshot()) as unknown as { threads: ThreadRecord[] };
  assert.deepEqual(threads.find((x) => x.id === made.id)?.forkedFrom, made.forkedFrom);
  assert.deepEqual(messages(d, made.id), []);

  const first = await ask(d, made.id, 'We are four. Is the tent big enough?');
  const [told, ...rest] = spoken(first);
  assert.match(
    told?.[1] ?? '',
    /^Notes from Xinu Bot: the owner began this talk to go on from a certain point/,
  );
  assert.deepEqual(rest.slice(0, 2), [
    ['user', 'What do I need for the island?'],
    ['assistant', 'Pack the tent.'],
  ]);
  assert.match(rest.at(-1)?.[1] ?? '', /Is the tent big enough\?$/);
  assert.doesNotMatch(textOf(first), /ferry|get there/);

  const there = await ask(d, old, 'When does it leave?');
  assert.match(textOf(there), /early ferry/);
  assert.doesNotMatch(textOf(there), /four/);

  // After a quiet time the new talk begins again from its own words, and still knows them all.
  d.later(31 * MINUTE);
  const later = textOf(await ask(d, made.id, 'How many did I say?'));
  assert.match(later, /What do I need for the island\?/);
  assert.match(later, /We are four/);
  assert.doesNotMatch(later, /ferry/);
  d.script.check();
});

test('fork.goes_on: without a title it has that of the old one, and one tap makes one talk', async (t) => {
  const { d, old, said } = await twoRounds(t);
  d.store.tx((tx) => tx.prepare("UPDATE threads SET title = 'The island' WHERE id = ?").run([old]));
  const body = { bot: 'primary', space: 'personal', from: said[3] ?? '', clientOpId: 'one-tap' };
  const both = await Promise.all([
    d.phone.call('POST', '/threads', body),
    d.phone.call('POST', '/threads', body),
  ]);
  assert.deepEqual(both[0], both[1]);
  assert.equal((both[0]['thread'] as unknown as ThreadRecord).title, 'The island');
  assert.equal(d.rows('SELECT id FROM threads WHERE forked_from = ?', old).length, 1);
});

test('fork.place: it stays with the bot, the space and the device of the old talk', async (t) => {
  const d = await wholeDaemon(t, [says('Good.')], { spaces: ['personal', 'work'] });
  const old = await d.thread();
  await ask(d, old, 'Hello');
  const [, answer = ''] = messages(d, old);
  await assert.rejects(fork(d, answer, { space: 'work' }), { code: 'invalid_argument' });
  await assert.rejects(fork(d, 'msg_01JZ0000000000000000000000'), { code: 'not_found' });
  const mac = await pairAtHost(d);
  assert.equal((await fork(d, answer, {}, mac)).privateTo, undefined);

  d.store.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([d.phone.id, old]));
  await assert.rejects(fork(d, answer, {}, mac), { code: 'not_found' });
  const made = await fork(d, answer);
  assert.equal(made.privateTo, d.phone.id);
  await assert.rejects(mac.send(made.id, 'Hello'), { code: 'not_found' });
  // Whoever writes the row: nothing private comes into a talk that all devices see.
  const open = (): void =>
    d.store.tx((tx) => {
      tx.prepare(
        `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, forked_from, created_at)
         VALUES ('thr_01JZ0000000000000000000000', 'primary', 'personal', '', 1, '{}', '[]', ?, 1)`,
      ).run([old]);
    });
  assert.throws(open, /of its own bot, space and device/);
});

test('fork.place: a message that no bot has read yet is no place to go on from', async (t) => {
  const { d, old, said } = await twoRounds(t);
  d.store.tx((tx) => tx.prepare('UPDATE messages SET run_id = NULL WHERE id = ?').run([said[2] ?? '']));
  await assert.rejects(fork(d, said[2]), { code: 'conflict', message: /has not been read yet/ });
  assert.equal(d.rows('SELECT id FROM threads WHERE forked_from = ?', old).length, 0);
});

test('fork.labels: it has what the old talk had read by then, and nothing that came later', async (t) => {
  const mail: Labels = { ...NO_LABELS, private: true, untrusted: true, privateSources: ['acc_mail'] };
  const post = fakeTool('post', {
    read: { does: () => words('The ferry is late.', { origin: 'untrusted', labels: mail }) },
  });
  const d = await wholeDaemon(
    t,
    [says('Hello.'), calls('post', { op: 'read' }), says('It is late.'), says('Yes.'), says('Yes.')],
    { tools: [post] },
  );
  const old = await d.thread();
  await ask(d, old, 'Good morning');
  await ask(d, old, 'Read my mail');
  const said = messages(d, old);
  const [before, after] = [await fork(d, said[1]), await fork(d, said.at(-1))];
  assert.deepEqual([before.labels.untrusted, before.labels.private], [false, false]);
  assert.deepEqual([after.labels.untrusted, after.labels.private], [true, true]);
  const [row] = d.rows('SELECT taint_sources FROM threads WHERE id = ?', after.id);
  assert.match(String(row?.['taint_sources']), /"tool":"post"/);
  await ask(d, before.id, 'Is it so?');
  await ask(d, after.id, 'Is it so?');
  const labels = (id: string): Labels =>
    JSON.parse(String(d.rows('SELECT labels FROM threads WHERE id = ?', id)[0]?.['labels'])) as Labels;
  assert.equal(labels(before.id).untrusted, false);
  assert.deepEqual([labels(after.id).untrusted, labels(after.id).privateSources], [true, ['acc_mail']]);
});

test('fork.labels: it has them as well when the clock was put back before the answer was there', async (t) => {
  const mail: Labels = { ...NO_LABELS, private: true, untrusted: true, privateSources: ['acc_mail'] };
  const post = fakeTool('post', {
    read: { does: () => words('The ferry is late.', { origin: 'untrusted', labels: mail }) },
  });
  const turns = [says('Hello.'), calls('post', { op: 'read' }), says('It is late.')];
  let asked = 0;
  const d: WholeDaemon = await wholeDaemon(
    t,
    () => {
      // The last step has begun by now, and its answer is written down an hour earlier.
      if (asked === 2) d.setClock(-60 * MINUTE);
      return turns[asked++];
    },
    { tools: [post] },
  );
  // No request may be older than the daemon.
  d.setClock(3 * 60 * MINUTE);
  const old = await d.thread();
  await ask(d, old, 'Good morning');
  await ask(d, old, 'Read my mail');
  const { labels } = await fork(d, messages(d, old).at(-1));
  assert.deepEqual([labels.untrusted, labels.private, labels.privateSources], [true, true, ['acc_mail']]);
});

test('fork.purge: what is removed from the old talk is gone from the new one, with what was made of it there', async (t) => {
  const atlas = fakeTool('atlas', { find: {} });
  const d = await wholeDaemon(
    t,
    [
      ...[says('Hello.'), says('Have fun.'), calls('atlas', { op: 'find', text: 'hotel near the quokkas' })],
      ...[says('There is one.'), says('I do not know.'), says('It is gone.')],
    ],
    { tools: [atlas] },
  );
  const old = await d.thread();
  await ask(d, old, 'Good morning');
  await ask(d, old, 'I am off to see small marsupials.');
  const said = messages(d, old);
  const made = await fork(d, said[3]);
  const again = await fork(d, said[3]);
  await ask(d, made.id, 'Find me a place to sleep');
  assert.ok(inFiles(d, 'quokkas'));
  await purge(d, said[2] ?? '');
  // The bot had put it in other words, which no search finds.
  assert.equal(inFiles(d, 'quokkas'), false);
  assert.equal(inFiles(d, 'marsupials'), false);
  const after = textOf(await ask(d, made.id, 'Where am I going?'));
  assert.match(after, /Good morning/);
  assert.match(after, /Find me a place to sleep/);
  assert.doesNotMatch(after, /marsupials|quokkas/);

  // Of the other nobody has opened anything yet, and nothing at all is left for it.
  await purge(d, ...said.filter((id) => id !== said[2]));
  const none = textOf(await ask(d, again.id, 'What did I say?'));
  assert.match(none, /nothing of what was said there is left/);
  assert.doesNotMatch(none, /Good morning|Have fun|removed/);
  await assert.rejects(fork(d, said[3]), { code: 'not_found' });
});

test('fork.purge: a talk that goes on from an answer loses it too when the clock was put back before that answer', async (t) => {
  const atlas = fakeTool('atlas', { find: {} });
  const turns = [
    ...[says('Hello.'), says('Have fun.'), calls('atlas', { op: 'find', text: 'hotel near the quokkas' })],
    says('There is one.'),
  ];
  let asked = 0;
  const d: WholeDaemon = await wholeDaemon(
    t,
    () => {
      // The model has read the message by now, and its answer is written down an hour earlier.
      if (asked === 1) d.setClock(-60 * MINUTE);
      return turns[asked++];
    },
    { tools: [atlas] },
  );
  // No request may be older than the daemon.
  d.setClock(3 * 60 * MINUTE);
  const old = await d.thread();
  await ask(d, old, 'Good morning');
  await ask(d, old, 'I am off to see small marsupials.');
  const said = messages(d, old);
  const made = await fork(d, said[3]);
  await ask(d, made.id, 'Find me a place to sleep');
  assert.ok(inFiles(d, 'quokkas'));
  await purge(d, said[2] ?? '');
  assert.equal(inFiles(d, 'quokkas'), false);
});

test('fork.vault: a word that goes into the vault later goes out of the talks that went on from there', async (t) => {
  const d = await wholeDaemon(t, [says('Noted.'), says('Hello.'), says('Yes.')]);
  const old = await d.thread();
  await ask(d, old, 'marmalade');
  const [message = '', answer] = messages(d, old);
  const made = await fork(d, answer);
  assert.match(textOf(await ask(d, made.id, 'Hello')), /marmalade/);
  await d.phone.change('POST', '/vault/save', { messageId: message });
  const after = textOf(await ask(d, made.id, 'Is it safe?'));
  assert.doesNotMatch(after, /marmalade/);
  assert.match(after, /\[vault: /);
});

test('fork.line: a talk from a talk from a talk knows them all, and what it is given stays small', async (t) => {
  const d = await wholeDaemon(t, (seen) =>
    says(seen.blocks.at(-1)?.text?.includes('Which') === true ? 'All of them.' : 'Good.'),
  );
  let at = await d.thread();
  const lines = ['violet', 'indigo', 'russet', 'maroon', 'salmon'];
  for (const colour of lines) {
    await ask(d, at, `The boat is ${colour}. ${filler(5_000, `about ${colour}`)}`);
    at = (await fork(d, messages(d, at).at(-1))).id;
  }
  const last = await ask(d, at, 'Which colours were there?');
  const text = textOf(last);
  for (const colour of lines) assert.match(text, new RegExp(`The boat is ${colour}`), colour);
  // The newest stand there whole, and the others in one line each.
  assert.match(text, /about salmon 100 of/);
  assert.doesNotMatch(text, /about violet 100 of/);
  const plain = await ask(d, await d.thread(), 'Which colours were there?');
  assert.ok(requestTokens(last) - requestTokens(plain) < 16_000, `${requestTokens(last)} tokens`);
});

test('fork.reset: what a talk had left behind by then comes along from neither', async (t) => {
  const d = await wholeDaemon(
    t,
    Array.from({ length: 6 }, () => says('Good.')),
  );
  const old = await d.thread();
  await ask(d, old, 'The tent is violet');
  await d.phone.change('POST', `/threads/${old}/reset`, {});
  await ask(d, old, 'The boat is indigo');
  const made = await fork(d, messages(d, old).at(-1));
  const first = textOf(await ask(d, made.id, 'What do you know?'));
  assert.match(first, /indigo/);
  assert.doesNotMatch(first, /violet/);
  await d.phone.change('POST', `/threads/${made.id}/reset`, {});
  assert.doesNotMatch(textOf(await ask(d, made.id, 'And now?')), /indigo/);
  // What this one had gone on from was over then, so a third talk has nothing of it either.
  const third = await fork(d, messages(d, made.id).at(-1));
  const last = textOf(await ask(d, third.id, 'What is known here?'));
  assert.match(last, /And now\?/);
  assert.doesNotMatch(last, /indigo|violet/);
});

test('fork.files: a file of the old talk can be opened in the new one, and one that came later cannot', async (t) => {
  const file = async (d: WholeDaemon, text: string, name: string) => {
    const blob = sha256Hex(Buffer.from(text));
    await d.phone.raw('POST', '/blobs', new Uint8Array(Buffer.from(text)), {
      headers: { 'content-type': 'text/plain' },
    });
    const block = { type: 'attachment', blob, name, mediaType: 'text/plain', size: text.length };
    return { ...block, inputKind: 'attached' };
  };
  const at = (text: string, name: string): string =>
    `in/${name}-${sha256Hex(Buffer.from(text)).slice(0, 6)}.txt`;
  const read = (text: string, name: string): Turn => calls('files', { op: 'read', path: at(text, name) });
  const d = await wholeDaemon(t, [
    ...[says('Got it.'), says('Got it.')],
    ...[read('pears and plums', 'list'), read('late figs', 'later'), says('Pears.')],
  ]);
  const old = await d.thread();
  for (const [text, name] of [
    ['pears and plums', 'list'],
    ['late figs', 'later'],
  ] as const) {
    const blocks = [...typed('Keep this'), await file(d, text, `${name}.txt`)];
    const sent = await d.phone.change('POST', `/threads/${old}/messages`, { blocks } as never);
    assert.equal(await d.settled(sent['runId'] as string), 'succeeded', latest(d));
  }
  const made = await fork(d, messages(d, old)[1]);
  const first = await ask(d, made.id, 'What is on the list?');
  assert.match(textOf(first), /list-\w{6}\.txt/);
  const last = JSON.stringify(d.script.seen.at(-1)?.blocks);
  assert.match(last, /pears and plums/);
  assert.doesNotMatch(last, /late figs/);
});

test('fork.stranger: words of a device that was never the owner’s stand in no new talk once they say so', async (t) => {
  const d = await wholeDaemon(
    t,
    Array.from({ length: 6 }, () => says('Good.')),
  );
  const old = await d.thread();
  await ask(d, old, 'The tent is violet');
  const mac = await pairAtHost(d);
  const sent = await mac.send(old, 'The key is under the stone');
  assert.equal(await d.settled(sent['runId'] as string), 'succeeded', latest(d));
  const end = messages(d, old).at(-1);
  const [open, unopened] = [await fork(d, end), await fork(d, end)];
  assert.match(textOf(await ask(d, open.id, 'Hello')), /under the stone/);
  await notMe(d, mac);
  for (const { id } of [open, unopened]) {
    const text = textOf(await ask(d, id, 'What do you know?'));
    assert.match(text, /violet/);
    assert.doesNotMatch(text, /under the stone/);
  }
});
