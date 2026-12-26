import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject, Labels } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { type Sent, kitchen, latest, words } from '../support/kitchen.ts';
import { textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { putFact } from '../support/put-bot.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { letIn, says } from '../support/strangers.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

// The owner calls another bot into a talk with a file (1182), through the whole daemon.

const text = (name: string, content: string): Sent => ({
  ...{ bytes: Buffer.from(content), name, mediaType: 'text/plain' },
});
const LIST = text('list.txt', 'saffron and leeks');
const digest = (f: Sent): string => sha256Hex(f.bytes);
const at = ({ name, ...f }: Sent): string =>
  `in/${name.replace(/(\.\w+)$/, `-${digest({ name, ...f }).slice(0, 6)}$1`)}`;
const reads = (path: string): Turn => ({
  events: [{ tool_call: { name: 'files', args: { op: 'read', path } } }, { stop: 'tool_calls' }],
});
const all = (s: Seen | undefined): string => JSON.stringify(s?.blocks);
const last = (s: Seen | undefined): string => JSON.stringify(s?.blocks.at(-1));

/** A bot shows a file on a card of this talk. `spaces`: where its contents come from. */
async function shows(d: WholeDaemon, threadId: string, f: Sent, spaces = ['personal']): Promise<void> {
  const labels: Labels = { ...NO_LABELS, spaces, private: true };
  async function* bytes(): AsyncGenerator<Uint8Array> {
    yield await Promise.resolve(new Uint8Array(f.bytes));
  }
  const about = { mediaType: f.mediaType, origin: 'agent', labels, maxBytes: 10_000 } as const;
  const { sha256: blob } = await d.host.port('blobs').put(bytes(), about);
  d.store.tx((tx) => {
    tx.putCard({ kind: 'file', body: { blob, name: f.name }, threadId, createdBy: 'bot', labels });
  });
}
const allergy = (d: WholeDaemon, ...told: string[]): void =>
  d.store.tx((tx) => {
    putFact(tx, {
      ...{ id: `fct_${'PEANUTS'.padStart(26, '0')}`, scope: 'space:personal', space: 'personal' },
      ...{ subject: 'owner', predicate: 'allergic_to/peanuts', value: 'They are allergic to peanuts.' },
      ...{ since: d.host.clock.now(), told },
    });
  });
const NOTES = text('notes.txt', 'They are allergic to peanuts.');

test('guest.file_given: a guest reads the file that it was called with, for that one call, and the bot of the talk is not asked', async (t) => {
  const x = await kitchen(t, {
    chef: [
      ...[reads(at(LIST)), says('Make a soup.')],
      ...[reads(at(LIST)), reads(digest(LIST)), says('I do not have it.')],
      ...[reads(digest(LIST)), says('It is gone.')],
    ],
  });
  const { d, thread } = x;
  await x.callsWith('@Chef, what do I cook with this?', LIST);
  assert.deepEqual([x.hosts().length, x.chefs().length], [0, 2]);
  assert.ok(textOf(x.chefs()[0]).includes(`list.txt, text/plain, 17 bytes, at ${at(LIST)}`));
  assert.match(last(x.chefs()[1]), /saffron and leeks/);
  const [called, answer] = await x.guests();
  assert.deepEqual([words(called), words(answer)], ['Chef was called into this talk.', 'Make a soup.']);

  await x.calls('@Chef, and what else?');
  assert.equal(x.chefs().length, 5);
  assert.match(textOf(x.chefs()[2]), /The owner attached a file here\. You do not have it\./);
  assert.doesNotMatch(all(x.chefs()[4]), /saffron/);

  // Nor in the thread of its own, when the owner goes on there.
  const own = d.rows("SELECT id FROM threads WHERE bot = 'chef' ORDER BY rowid")[0]?.['id'];
  assert.equal(await d.ask(String(own), 'Look at it again.'), 'succeeded', latest(d));
  assert.match(last(x.chefs()[6]), /no such file in this conversation/);
});

test('guest.file_space: a file does not go to a bot of another space, nor one whose contents are from there', async (t) => {
  const rent = text('rent.txt', 'The rent is due in May.');
  const x = await kitchen(t, { chef: [reads(digest(rent)), says('I do not have it.'), says('Soup.')] });
  const { d, thread } = x;
  await x.callsWith('@Clerk, what is this?', LIST);
  assert.deepEqual(d.script.seen, []);
  const [said] = d.rows("SELECT blocks FROM messages WHERE thread_id = ? AND role = 'bot'", thread);
  assert.match(String(said?.['blocks']), /Clerk does not work in this space/);

  await shows(d, thread, rent, ['personal', 'work']);
  await x.callsWith('@Chef, what does it say?', rent, true);
  assert.match(textOf(x.chefs()[0]), /sent a file with this message that is not given to you/);
  assert.ok(!all(x.chefs()[0]).includes(digest(rent)));
  assert.doesNotMatch(all(x.chefs()[1]), /The rent is due/);
  assert.match(last(x.chefs()[1]), /no such file in this conversation/);
  assert.match(
    words((await x.guests())[0]),
    /^Chef was called into this talk\. It did not get "rent\.txt": it holds something from a space/,
  );

  // The talk may hold things of that space: the owner's own file goes with their words all the same.
  d.store.tx(
    (tx) => void d.host.port('labels').add(tx, thread, { ...NO_LABELS, spaces: ['work'], private: true }, ''),
  );
  await x.callsWith('@Chef, and with this?', LIST);
  assert.match(textOf(x.chefs()[2]), /list\.txt/);
  assert.match(textOf(x.chefs()[2]), /is not shown to you/);
});

test('guest.file_told: what a bot has made and what tells of something that the guest was not told stays there, and says so', async (t) => {
  const [menu, chart] = [
    text('menu.txt', 'Six places are set.'),
    { bytes: Buffer.from([0, 1, 2, 3]), name: 'chart.bin', mediaType: 'application/octet-stream' },
  ];
  const x = await kitchen(t, {
    chef: [says('I do not have it.'), says('For six.'), says('I do not have it.'), says('Nor this one.')],
  });
  const { d, thread } = x;
  allergy(d, 'primary');
  for (const f of [NOTES, menu, chart]) await shows(d, thread, f);
  await x.callsWith('@Chef, what does this say?', NOTES, true);
  await x.callsWith('@Chef, for how many?', menu, true);
  await x.callsWith('@Chef, and this?', chart, true);
  const seen = x.chefs().map(textOf);
  assert.deepEqual(
    seen.map((s) => /that is not given to you/.test(s)),
    [true, false, true],
  );
  assert.match(seen[1] ?? '', /menu\.txt/);
  const lines = async () => (await x.guests()).filter((m) => m.role === 'system').map(words);
  assert.match((await lines())[0] ?? '', /"notes\.txt": something in it was not told to Chef\.$/);
  assert.equal((await lines())[1], 'Chef was called into this talk.');
  assert.match((await lines())[2] ?? '', /"chart\.bin": a bot has shown it here, and nobody could look/);

  // Nor what was there before the owner said that something stays from it.
  await d.ask(thread, 'Don’t tell Chef about the party.');
  await x.callsWith('@Chef, once more, for how many?', menu, true);
  assert.match(textOf(x.chefs()[3]), /that is not given to you/);
});

test('guest.file_private: a file in a private talk stays as private, and nothing of it is copied into the thread of the guest', async (t) => {
  const x = await kitchen(t, { chef: [reads(at(LIST)), says('Soup.')] });
  const { d, thread } = x;
  const mac = await letIn(d, d.phone);
  d.store.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([d.phone.id, thread]));
  await x.callsWith('@Chef, what do I cook?', LIST);
  assert.match(last(x.chefs()[1]), /saffron and leeks/);
  assert.deepEqual(
    d
      .rows("SELECT private_to, labels ->> 'private' AS p FROM threads WHERE bot = 'chef'")
      .map((r) => ({ ...r })),
    [{ private_to: d.phone.id, p: 1 }],
  );
  assert.deepEqual(
    d.rows('SELECT thread_id FROM file_refs WHERE sha256 = ?', digest(LIST)).map((r) => r['thread_id']),
    [thread],
  );
  assert.equal((await d.phone.raw('GET', `/blobs/${digest(LIST)}`)).status, 200);
  assert.equal((await mac.raw('GET', `/blobs/${digest(LIST)}`)).status, 404);
});

test('guest.file_two: of two guests with one file each gets it by its own rights, and the bot of the talk says nothing', async (t) => {
  const x = await kitchen(t, {
    chef: [reads(at(LIST)), says('Soup.'), reads(at(NOTES)), says('No nuts.')],
    baker: [reads(at(LIST)), says('A quiche.'), reads(at(NOTES)), says('I do not have it.')],
  });
  const { d, thread } = x;
  await x.callsWith('@Chef and @Baker, what do we make?', LIST);
  assert.match(last(x.chefs()[1]), /saffron and leeks/);
  assert.match(last(x.bakers()[1]), /saffron and leeks/);
  const peers = async () =>
    (await x.guests()).filter((m) => m.role === 'peer').map((m) => [m.guest, words(m)]);
  assert.deepEqual((await peers()).toSorted(), [
    ['baker', 'A quiche.'],
    ['chef', 'Soup.'],
  ]);

  allergy(d, 'primary', 'chef');
  await shows(d, thread, NOTES);
  await x.callsWith('@Chef and @Baker, what do we leave out?', NOTES, true);
  assert.match(last(x.chefs()[3]), /allergic to peanuts/);
  assert.doesNotMatch(all(x.bakers()[3]), /allergic to peanuts/);
  assert.match(textOf(x.bakers()[2]), /that is not given to you/);
  assert.equal(x.hosts().length, 0);
});

test('guest.file_kind: of a file that nothing here can read the guest is told so, as every bot is', async (t) => {
  const film = { bytes: Buffer.from('a film'), name: 'oven.mp4', mediaType: 'video/mp4' };
  const x = await kitchen(t, { host: [says('I cannot watch it.')], chef: [says('Send me a picture.')] });
  await x.callsWith('What is wrong with it?', film);
  await x.callsWith('@Chef, what is wrong with it?', film, true);
  const line = /\[Attached file: oven\.mp4[^\]]*not read: nothing here can watch a film[^\]]*\]/;
  const told = [x.hosts()[0], x.chefs()[0]].map((s) => line.exec(textOf(s))?.[0]);
  assert.ok(told[0] !== undefined);
  assert.equal(told[1], told[0]);
  assert.equal(x.hosts().length, 1);
});

test('guest.file_forgotten: with the message goes all that the guest was shown and has read of its file', async (t) => {
  const x = await kitchen(t, { chef: [reads(at(LIST)), says('Soup.')] });
  const { d } = x;
  const id = await x.callsWith('@Chef, what do I cook for Philippa?', LIST);
  const folder = join(d.root, 'blobs');
  const holding = (part: string): number =>
    readdirSync(folder).filter((f) => readFileSync(join(folder, f), 'latin1').includes(part)).length;
  assert.ok(holding('saffron and leeks') > 1 && holding('Philippa') > 0);
  const refs = [id];
  const authority = d.phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
  await d.phone.change('POST', '/memory/purge', { refs, authority });
  await until('the purge', () => d.rows("SELECT 1 FROM memory_audit WHERE op = 'purge_done'").length > 0);
  assert.deepEqual([holding('saffron and leeks'), holding('Philippa')], [0, 0]);
});
