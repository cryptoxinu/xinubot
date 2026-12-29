import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DraftCard } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { DaemonModule } from '../../src/host.ts';
import type { DraftContext, LintReport } from '../../src/voices/types.ts';
import { FixtureChannel } from '../fakes/fixture-channel.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { finds } from '../support/spellings.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { calls, everywhere, items, says, textsOf } from './catch-lab.ts';

/*
 * R-545 for what is written to other people: a draft keeps its text, the text of the model, what was asked for and what
 * the owner changed, each in a row or a file of its own.
 */

const VALUE = 'Heron#Lamp';
const textIn = (seen: Seen): string =>
  [...seen.head.map((h) => h.body), ...seen.blocks.map((b) => b.text ?? b.body)].join('\n');
/** The bot asks for a text to Nora, and the model writes it, both with the word. */
const writes =
  (word: string) =>
  (seen: Seen): Turn => {
    if (/^BRIEF /m.test(textIn(seen)))
      return says(JSON.stringify({ text: `ask for ${word} at the door`, missing: [`who ${word} is`] }));
    const last = seen.blocks.at(-1);
    if (last?.type !== 'text' || last.text?.includes('Nora') !== true) return says('Good.');
    return calls('draft_message', {
      ...{ op: 'draft', channel: 'text', brief: `she asks for ${word} at the door` },
      recipients: [{ handle: '+12125550101', entity: 'Nora' }],
    });
  };
const withChannels = (m: DaemonModule): DaemonModule => {
  if (m.name !== 'voices') return m;
  const channels = new FixtureChannel().module();
  return { ...m, wire: (h) => void (channels.wire(h), m.wire(h)) };
};

const cardOf = (d: WholeDaemon): { id: string; body: DraftCard } => {
  const [row] = d.rows("SELECT id, body FROM cards WHERE kind = 'draft'");
  assert.ok(row !== undefined, d.lines.slice(-8).join(''));
  return { id: String(row['id']), body: JSON.parse(String(row['body'])) as DraftCard };
};
const only = (d: WholeDaemon, sql: string): Record<string, unknown> => {
  const rows = d.rows(sql);
  assert.equal(rows.length, 1, sql);
  return rows[0] ?? {};
};
/** A draft with the word, which the owner has changed on the phone. */
async function drafted(d: WholeDaemon, word: string): Promise<void> {
  d.store.tx((tx) => FixtureChannel.connect(tx, 'personal', 'sam@post.example'));
  assert.equal(await d.host.need('voices'), 'ready');
  const asked = `Text my friend Nora that the club knows me as ${word}.`;
  assert.equal(await d.ask(await d.thread(), asked), 'succeeded', d.lines.slice(-8).join(''));
  const { id, body } = cardOf(d);
  await d.phone.answer(id, { action: 'edit', rev: body.rev, text: `Ask for ${word} at the back door.` });
  assert.equal(items(d).length, 0, 'nobody takes it for a secret there');
}
const options = { swap: withChannels, without: ['mail', 'slack', 'apple-messages'] };

test('a draft loses it in its text, in what was asked for, and in what the owner changed, and goes on (R-545)', async (t) => {
  const d = await wholeDaemon(t, writes(VALUE), options);
  await drafted(d, VALUE);
  const ofBlob = async (sha256: unknown): Promise<string> =>
    Buffer.concat(await Array.fromAsync(d.host.port('blobs').open(String(sha256)))).toString();
  const before = only(d, 'SELECT * FROM style_events');
  for (const name of ['draft_blob', 'final_blob']) assert.match(await ofBlob(before[name]), /Heron#Lamp/);
  assert.match(String(only(d, 'SELECT context FROM drafts')['context']), /Heron#Lamp/);

  assert.equal(await d.ask(await d.thread(), `my netflix password is ${VALUE}`), 'succeeded');
  assert.equal(items(d).length, 1, d.lines.slice(-5).join(''));
  assert.deepEqual(finds(VALUE, await everywhere(d)), []);

  // Every copy says the same, and each one is still found by the digest of the model's text.
  const [draft, style, card] = [
    only(d, 'SELECT * FROM drafts'),
    only(d, 'SELECT * FROM style_events'),
    cardOf(d),
  ];
  const context = JSON.parse(String(draft['context'])) as DraftContext;
  assert.match(card.body.text, /^Ask for \[vault: [^\]]+\] at the back door\.$/);
  assert.equal(await ofBlob(draft['text_blob']), card.body.text);
  assert.equal(await ofBlob(style['final_blob']), card.body.text);
  assert.match(context.modelText, /\[vault: [^\]]+\]/);
  assert.match(context.ask.brief, /\[vault: [^\]]+\]/);
  assert.equal(await ofBlob(style['draft_blob']), context.modelText);
  for (const lint of [draft['lint'], style['lint']])
    assert.equal((JSON.parse(String(lint)) as LintReport).modelTextBlob, sha256Hex(context.modelText));
  assert.equal(style['draft_blob'], sha256Hex(context.modelText));

  // The owner goes on with it, and it stays one lesson.
  const next = { action: 'edit', rev: card.body.rev, text: 'Ask for me at the back door.' };
  await d.phone.answer(card.id, next);
  assert.equal(cardOf(d).body.text, 'Ask for me at the back door.');
  assert.equal(only(d, 'SELECT id FROM style_events')['id'], before['id']);
});

test('a draft elsewhere keeps an ordinary word that is a secret as well (R-545)', async (t) => {
  const d = await wholeDaemon(t, writes('marigold'), options);
  await drafted(d, 'marigold');
  const all = ['SELECT * FROM drafts', 'SELECT * FROM style_events'];
  const before = all.map((sql) => ({ ...only(d, sql) }));
  const talk = await d.thread();
  assert.equal(await d.ask(talk, 'my netflix password is marigold'), 'succeeded');
  assert.match(textsOf(d, talk, 'owner')[0] ?? '', /\[vault: [^\]]+\]/);
  assert.deepEqual(
    all.map((sql) => ({ ...only(d, sql) })),
    before,
  );
});
