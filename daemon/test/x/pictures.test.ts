import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, PrepareAnswer } from '@xinu/proto';
import { ownPrices, says, xDaemon } from '../support/x-daemon.ts';
import { textOf } from '../support/loop-lab.ts';
import { isPosting, postings, sign, type Shown, UNDO_MS } from '../support/x-desk.ts';
import { until } from '../support/model-lab.ts';

const description = 'Two roses beside the garden gate.';
const text = 'A spring morning.';
const labels = { spaces: ['personal'], private: true, privateSources: ['files'], untrusted: false };

async function picture(t: Parameters<typeof xDaemon>[0], origin: 'agent' | 'owner' | 'untrusted') {
  let file: JsonObject = {};
  let asked = false;
  const x = await xDaemon(t, (seen) => {
    if (/^BRIEF /m.test(textOf(seen))) return says(JSON.stringify({ text, missing: [] }));
    if (asked) return says('Done.');
    asked = true;
    const args = { op: 'draft', channel: 'x', brief: text, recipients: [], attachments: [file] };
    return { events: [{ tool_call: { name: 'draft_message', args } }, { stop: 'tool_calls' }] };
  });
  const { d } = x;
  await x.connect(undefined, { use: 'read_write' });
  await ownPrices(x, { x_media: 40_000, x_media_note: 50_000, x_post_create: 15_000 });
  const threadId = await d.thread();
  file = d.store.tx((tx) => {
    const data = Buffer.from('synthetic picture');
    const { sha256 } = d.host.port('blobs').putIn(tx, data, { labels, mediaType: 'image/png', origin });
    const name = 'roses.png';
    tx.putCard({ threadId, createdBy: 'bot', labels, kind: 'file', body: { blob: sha256, name } });
    return { name, sha256, description, madeWithAi: origin !== 'agent' };
  });
  await d.ask(threadId, 'Draft a post with my picture.');
  const [row] = d.rows("SELECT body FROM cards WHERE kind = 'draft' AND thread_id = ?", threadId);
  assert.ok(row, d.lines.slice(-5).join(''));
  const card = JSON.parse(String(row['body'])) as Shown;
  const send = async (): Promise<void> => {
    const { draftId, rev, target } = card;
    const p = await d.phone.change('POST', `/drafts/${draftId}/prepare`, {
      rev,
      text,
      target: target as unknown as JsonObject,
    });
    await sign(d, p as unknown as PrepareAnswer);
    await d.waited(UNDO_MS);
    await until(
      'the post ended',
      () => d.rows("SELECT id FROM actions WHERE state IN ('approved', 'dispatched')").length === 0,
    );
  };
  return { x, card, send };
}

test('x.picture: the upload has only the picture and its category', async (t) => {
  const { x, send } = await picture(t, 'owner');
  await send();
  const upload = x.x.requests.find((r) => r.path === '/2/media/upload');
  assert.deepEqual(upload?.body, {
    media: Buffer.from('synthetic picture').toString('base64'),
    media_category: 'tweet_image',
  });
  assert.equal(postings(x.x), 1);
  assert.equal(x.x.requests.find(isPosting)?.body['made_with_ai'], undefined);
});

test('x.picture: origin and description are shown, signed and sent, with each price', async (t) => {
  const { x, card, send } = await picture(t, 'agent');
  assert.match(card.x?.says.join(' ') ?? '', /made with AI/i);
  assert.ok(card.x?.says.join(' ').includes(description));
  assert.equal(card.x?.priceMicro, 105_000);
  await send();
  const [post] = x.x.standing();
  assert.equal(post?.madeWithAi, true);
  const note = x.x.requests.find((r) => r.path === '/2/media/metadata');
  assert.deepEqual(note?.body, { id: post?.media[0], metadata: { alt_text: { text: description } } });
  assert.deepEqual(
    x.booked().map((b) => b.micro),
    [40_000, 50_000, 15_000],
  );
});

test('x.picture: one that somebody sent the owner goes along too, and is not called made with AI', async (t) => {
  const { x, card, send } = await picture(t, 'untrusted');
  assert.doesNotMatch(card.x?.says.join(' ') ?? '', /made with AI/i);
  await send();
  const [post] = x.x.standing();
  assert.deepEqual([post?.text, post?.media.length, post?.madeWithAi], [text, 1, false]);
});
