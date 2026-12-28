import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HandoffAnswer, JsonObject } from '@xinu/proto';
import { until } from '../support/model-lab.ts';
import { X_CLIENT, calls } from '../support/x-daemon.ts';
import {
  type Shown,
  type XDesk,
  isPosting,
  onPhone,
  postings,
  refused,
  standing,
  xDesk,
} from '../support/x-desk.ts';

const TEXT = 'A word about gardens & cake?';
const confirmDestination = async (x: XDesk, s: Shown, reviewedPostId: string): Promise<HandoffAnswer> =>
  (await x.d.phone.answer(s.cardId, {
    action: 'handoff',
    rev: s.rev,
    reviewedPostId,
  })) as unknown as HandoffAnswer;
const holds = (x: XDesk): unknown[] =>
  x.d.rows('SELECT "from", state, ended FROM x_holds ORDER BY rowid').map((h) => Object.values(h));
/** The one card of this talk. `heard`: what the bot was told, for when there is none. */
function cardIn(x: XDesk, thread: string, heard: string): Shown {
  const [row] = x.d.rows("SELECT id FROM cards WHERE kind = 'draft' AND thread_id = ?", thread);
  return row === undefined ? assert.fail(`no card: ${heard}`) : x.card({ cardId: String(row['id']) });
}
/** A card for an answer to somebody who has not asked, which X lets no program send. */
async function offered(x: XDesk, text = TEXT): Promise<{ s: Shown; postId: string }> {
  const { id: postId } = x.x.add({ by: x.other, text: 'I like gardens.' });
  const words = `Answer the post ${postId} for me.`;
  const { state, thread, heard } = await x.talk([calls('hand_off', { what: 'reply', postId, text })], words);
  assert.equal(state, 'succeeded', heard);
  return { s: cardIn(x, thread, heard), postId };
}

test('x.hand_off: before the press nothing is open; after it X’s own page holds exactly the text and the post, and only the owner ends it', async (t) => {
  const x = await xDesk(t);
  const { s, postId } = await offered(x);
  assert.deepEqual([s.state, s.byHand, s.text, s.x?.answers?.postId], ['open', 'x', TEXT, postId]);
  const everything = (): string =>
    JSON.stringify([
      x.d.rows('SELECT body FROM cards'),
      x.d.rows('SELECT response FROM client_ops'),
      x.d.rows('SELECT payload FROM events'),
      x.d.lines,
    ]);
  assert.doesNotMatch(everything(), /x\.com\/intent/);
  assert.deepEqual([holds(x), x.d.rows('SELECT id FROM handoffs').length], [[], 0]);

  const asked = x.x.requests.length;
  const given = await x.open(s);
  const url = new URL(given.url ?? '');
  assert.equal(url.origin + url.pathname, 'https://x.com/intent/post');
  assert.deepEqual(Object.fromEntries(url.searchParams), { text: TEXT, in_reply_to: postId });
  assert.deepEqual([given.text, given.participants], [TEXT, []]);
  assert.equal(x.x.requests.length, asked, 'X was asked something');
  assert.doesNotMatch(everything(), /x\.com\/intent/, 'the address is kept somewhere');
  assert.deepEqual([x.card(s).state, x.card(s).x?.posts[0]?.state], ['handed_off', 'waits']);
  assert.deepEqual(holds(x), [['handoff', 'claimed', null]]);

  // Nobody else opens a second one, and nothing like it goes any other way.
  const tablet = x.d.device('phone');
  await tablet.pair(x.d.host.port('pairing').begin().qr);
  await assert.rejects(x.open(x.card(s), tablet), /conflict/);
  const other = await x.draft(TEXT);
  await refused(x.prepare(other, TEXT), 'duplicate_unresolved');

  await x.d.phone.answer(s.cardId, { action: 'not_sent', handoffId: given.id });
  assert.deepEqual([x.card(s).state, holds(x)], ['open', [['handoff', 'ended', 'not_there']]]);
  const again = await x.open(x.card(s));
  await x.d.phone.answer(s.cardId, { action: 'reported_sent', handoffId: again.id });
  assert.deepEqual([x.card(s).state, holds(x)[1]], ['sent', ['handoff', 'ended', 'there']]);
  assert.equal(postings(x.x), 0);
});

test('x.hand_off: what has changed between the offer and the press opens nothing', async (t) => {
  const x = await xDesk(t);
  const nothing = async (s: Shown, what: string): Promise<void> => {
    const before = [holds(x).length, x.d.rows('SELECT id FROM handoffs').length];
    await refused(x.open(s), 'conflict');
    assert.deepEqual([holds(x).length, x.d.rows('SELECT id FROM handoffs').length], before, what);
    assert.equal(x.card(s).state, 'open', what);
  };
  const { s, postId } = await offered(x);
  await x.d.phone.answer(s.cardId, { action: 'edit', rev: s.rev, text: 'Other words.' });
  await nothing(s, 'the draft');

  // The post was corrected since, and something of this account has read it again.
  const newer = x.x.edit(postId, 'I do not like gardens.');
  await x.draft('And another word.', { answers: newer.id }).catch(() => undefined);
  await nothing(x.card(s), 'the post that it answers');

  const two = await offered(x, 'A second word.');
  // Somebody else is signed in there now.
  x.d.store.tx((tx) =>
    tx
      .prepare(`UPDATE accounts SET config = json_set(config, '$.x.handle', 'somebody') WHERE id = ?`)
      .run([x.account]),
  );
  await nothing(two.s, 'the account');
});

test('x.hand_off: following and liking open X’s page and are no post, also when a post was read before', async (t) => {
  const x = await xDesk(t);
  const { thread, state, heard } = await x.talk(
    [calls('hand_off', { what: 'follow', handle: '@garden_club' })],
    'Let me follow garden_club there.',
  );
  assert.equal(state, 'succeeded');
  const s = cardIn(x, thread, heard);
  assert.equal((await x.open(s)).url, 'https://x.com/intent/follow?screen_name=garden_club');
  assert.deepEqual(holds(x), []);

  // A card is all that comes of it, so what was read before is no reason to ask for one more yes.
  x.x.add({ by: x.other, text: 'The rose club has the best roses.', names: [x.me.id] });
  const led = await x.talk(
    [calls('replies'), calls('hand_off', { what: 'follow', handle: 'rose_club' })],
    'See what people say to me, and let me follow the club that they name.',
  );
  assert.equal(led.state, 'succeeded', led.heard);
  assert.equal(x.cards().length, 2);
  assert.deepEqual(x.d.rows("SELECT id FROM cards WHERE kind = 'approval'"), []);
  assert.deepEqual([holds(x).length, x.d.rows('SELECT id FROM handoffs').length], [0, 1]);
  assert.equal(postings(x.x), 0);
});

test('x.hand_off: it is there with an account that nobody has signed in to yet, and asks X for nothing', async (t) => {
  const x = await xDesk(t);
  const made = (await x.d.phone.change('POST', '/accounts', { service: 'x', space: 'personal' })) as {
    accounts: { id: string }[];
  };
  const id = made.accounts[0]?.id ?? assert.fail('nothing was made');
  await x.d.phone.change('POST', `/secrets/connector.${id}`, { entry: 'client_id', value: X_CLIENT });
  const asked = x.x.requests.length;
  const args: JsonObject = { what: 'reply', postId: '4242', text: TEXT, account: id };
  const { thread, heard } = await x.talk([calls('hand_off', args)], 'Answer 4242 there.');
  const initial = cardIn(x, thread, heard);
  await refused(x.open(initial), 'conflict');
  await refused(confirmDestination(x, initial, '1212'), 'conflict');
  assert.deepEqual(holds(x), []);
  assert.match(initial.x?.says.join(' ') ?? '', /https:\/\/x\.com\/i\/status\/4242/);
  const given = await confirmDestination(x, initial, '4242');
  assert.match(given.url ?? '', /in_reply_to=4242/);
  assert.equal(x.x.requests.length, asked);
});

test('x.hand_off: a restart keeps it claimed as a doubt, opens nothing by itself, and the owner still ends it', async (t) => {
  const x = await xDesk(t);
  const { s } = await offered(x);
  const other = await x.draft(TEXT);
  const given = await x.open(s);
  await x.d.phone.snapshot();
  await x.process();
  await refused(x.prepare(other, TEXT), 'duplicate_unresolved');
  await x.d.phone.answer(s.cardId, { action: 'reported_sent', handoffId: given.id });
  const now = await onPhone(x.d, s.cardId, 'that it is over', (c) => c.cardState !== 'open');
  assert.equal(now.state, 'sent');
  assert.deepEqual([standing(x), x.x.requests.filter(isPosting).length], [[], 0]);
});

test('x.hand_off: the owner can close a hand-off after removing the account', async (t) => {
  const x = await xDesk(t);
  const { s } = await offered(x);
  const given = await x.open(s);
  await x.d.phone.change('DELETE', `/accounts/${x.account}`);
  await until(
    'the account is gone',
    () => x.d.rows('SELECT id FROM accounts WHERE id = ?', x.account).length === 0,
  );
  await x.d.phone.answer(s.cardId, { action: 'not_sent', handoffId: given.id });
  assert.deepEqual(holds(x), [['handoff', 'ended', 'not_there']]);
  await x.connect(undefined, { use: 'read_write' });
  await x.post(TEXT);
  assert.deepEqual(standing(x), [TEXT]);
});

test('x.review: a hand-off requested by an old id opens the version on the card', async (t) => {
  const x = await xDesk(t);
  const first = x.x.add({ by: x.other, text: 'Saturday?' });
  const now = x.x.edit(first.id, 'Sunday?');
  const args = { what: 'reply', postId: first.id, text: TEXT };
  const { thread, heard } = await x.talk([calls('hand_off', args)], `Answer ${first.id} for me.`);
  const s = cardIn(x, thread, heard);
  assert.equal(s.x?.answers?.text, now.text);
  assert.equal(s.target.channel === 'x' && s.target.replyTo?.postId, now.id);
  assert.equal(new URL((await x.open(s)).url ?? '').searchParams.get('in_reply_to'), now.id);
});

test('x.review: a known edit refreshes the hand-off card before another press', async (t) => {
  const x = await xDesk(t);
  const { s, postId } = await offered(x);
  const now = x.x.edit(postId, 'What about Sunday?');
  await x.draft('Another answer.', { answers: now.id });
  await refused(x.open(s), 'conflict');
  await until('the new question is on the card', () => x.card(s).rev > s.rev, 3000);
  const reviewed = x.card(s);
  assert.equal(reviewed.x?.answers?.text, now.text);
  await refused(x.open(s), 'conflict');
  assert.equal(new URL((await x.open(reviewed)).url ?? '').searchParams.get('in_reply_to'), now.id);
});

test('x.review: opening a reply with a link by hand carries no posting charge', async (t) => {
  const x = await xDesk(t);
  const { s } = await offered(x, 'See https://garden.org/a');
  assert.equal(s.byHand, 'x');
  assert.equal(s.x?.priceMicro, undefined);
  await x.d.phone.answer(s.cardId, { action: 'edit', rev: s.rev, text: 'See https://garden.org/b' });
  const edited = x.card(s);
  assert.equal(edited.canSend, 'copy_only');
  assert.equal(edited.x?.priceMicro, undefined);
  await x.open(edited);
  assert.equal(postings(x.x), 0);
});

test('x.review: after restart an expired question cannot open an older destination', async (t) => {
  const x = await xDesk(t);
  const { s, postId } = await offered(x);
  const now = x.x.edit(postId, 'What about Sunday?');
  await x.draft('A new answer.', { answers: now.id });
  await x.d.phone.snapshot();
  await x.process();
  await refused(x.open(s), 'conflict');
  const reviewed = await onPhone(x.d, s.cardId, 'the destination to check', (c) => c.rev > s.rev);
  assert.equal(reviewed.target.channel === 'x' && reviewed.target.replyTo?.postId, now.id);
  assert.equal(reviewed.x?.answers, undefined);
  assert.ok(reviewed.x?.says.some((line) => line.includes(`https://x.com/i/status/${now.id}`)));
  await refused(x.open(reviewed), 'conflict');
  await refused(confirmDestination(x, reviewed, postId), 'conflict');
  const page = await confirmDestination(x, reviewed, now.id);
  assert.equal(new URL(page.url ?? '').searchParams.get('in_reply_to'), now.id);
});

test('x.review: a recovered correction in a gap does not replace a later destination', async (t) => {
  const x = await xDesk(t);
  const first = x.x.add({ by: x.me, text: 'Friday.' });
  const draft = await x.draft('At noon.', { answers: first.id });
  const second = x.x.edit(first.id, 'Saturday.');
  await x.post('Sunday.', { corrects: second.id });
  const third = first.history[2] ?? assert.fail('no correction');
  const last = x.x.edit(third, 'Monday.');
  // The older index has the later remote edit but missed the receipt between them.
  x.d.store.tx((tx) => {
    tx.prepare('UPDATE x_post_versions SET post_id = ? WHERE post_id = ?').run([last.id, third]);
  });
  await x.d.phone.snapshot();
  await x.process();
  await refused(x.open(draft), 'conflict');
  const reviewed = await onPhone(x.d, draft.cardId, 'the last destination', (c) => c.rev > draft.rev);
  assert.equal(reviewed.target.channel === 'x' && reviewed.target.replyTo?.postId, last.id);
  await refused(confirmDestination(x, reviewed, third), 'conflict');
  const page = await confirmDestination(x, reviewed, last.id);
  assert.equal(new URL(page.url ?? '').searchParams.get('in_reply_to'), last.id);
});

test('x.review: the first restart keeps a later destination beyond two split correction receipts', async (t) => {
  const x = await xDesk(t);
  const first = x.x.add({ by: x.me, text: 'Friday.' });
  const draft = await x.draft('At noon.', { answers: first.id });
  const one = await x.post('Saturday.', { corrects: first.id });
  const second = first.history[1] ?? assert.fail('no correction');
  const two = await x.post('Sunday.', { corrects: second });
  const third = first.history[2] ?? assert.fail('no second correction');
  const last = x.x.edit(third, 'Monday.');
  const purger = x.d.host.port('purger');
  const all = await purger.gather([one.draftId, two.draftId]);
  x.d.store.tx((tx) => purger.begin(tx, all, false));
  await purger.resume();
  // Only the receipts connect the outer pair to the two middle versions.
  x.d.store.tx((tx) => {
    const split = tx.prepare('UPDATE x_post_versions SET original_id = ?, revision = ? WHERE post_id = ?');
    split.run([second, 0, second]);
    split.run([second, 1, third]);
    const add =
      'INSERT INTO x_post_versions (post_id, original_id, revision, created_at) VALUES (?, ?, 1, 0)';
    tx.prepare(add).run([last.id, first.id]);
  });
  await x.d.phone.snapshot();
  await x.process();
  await refused(x.open(draft), 'conflict');
  const reviewed = await onPhone(x.d, draft.cardId, 'the newest destination', (c) => c.rev > draft.rev);
  assert.equal(reviewed.target.channel === 'x' && reviewed.target.replyTo?.postId, last.id);
  await refused(confirmDestination(x, reviewed, third), 'conflict');
  const page = await confirmDestination(x, reviewed, last.id);
  assert.equal(new URL(page.url ?? '').searchParams.get('in_reply_to'), last.id);
});

test('x.review: the first restart keeps the original before two recovered corrections', async (t) => {
  await reviewCorrections(await xDesk(t), 'missing');
});

test('x.review: a partial draft keeps the newest correction as the confirmed destination', async (t) => {
  await reviewCorrections(await xDesk(t), 'partial');
});

test('x.review: a persisted chain ahead of its original still opens the newest post', async (t) => {
  await reviewCorrections(await xDesk(t), 'persisted');
});

async function reviewCorrections(x: XDesk, index: 'missing' | 'partial' | 'persisted'): Promise<void> {
  const first = x.x.add({ by: x.me, text: 'Friday.' });
  const draft = await x.draft('At noon.', { answers: first.id });
  const second = x.x.edit(first.id, 'Saturday.');
  const one = await x.post('Sunday.', { corrects: second.id });
  const third = first.history[2] ?? assert.fail('no correction');
  const reply = index === 'missing' ? undefined : await x.draft('At dawn.', { answers: third });
  const two = await x.post('Monday.', { corrects: third });
  const last = first.history[3] ?? assert.fail('no second correction');
  const purger = x.d.host.port('purger');
  const all = await purger.gather([one.draftId, two.draftId]);
  x.d.store.tx((tx) => purger.begin(tx, all, false));
  await purger.resume();
  // An earlier recovery could put Friday last with both correction receipts already adjacent.
  x.d.store.tx((tx) => {
    if (reply !== undefined) {
      const keep = "UPDATE drafts SET context = json_remove(context, '$.shown.versions[0]') WHERE id = ?";
      tx.prepare(keep).run([reply.draftId]);
    }
    if (index === 'persisted') {
      const move = 'UPDATE x_post_versions SET original_id = ?, revision = (revision + 3) % 4';
      tx.prepare(move).run([second.id]);
    } else {
      tx.prepare('DELETE FROM x_post_versions WHERE post_id = ?').run([second.id]);
      tx.prepare('UPDATE x_post_versions SET revision = revision - 1 WHERE revision > 1').run([]);
    }
  });
  if (reply !== undefined) {
    const question = "SELECT context -> '$.shown.versions' AS ids FROM drafts WHERE id = ?";
    const [row] = x.d.rows(question, reply.draftId);
    assert.deepEqual(JSON.parse(String(row?.['ids'])), [second.id, third]);
  }
  const rows = x.d.rows('SELECT post_id FROM x_post_versions ORDER BY revision');
  assert.deepEqual(
    rows.map((row) => row['post_id']),
    index === 'persisted' ? [second.id, third, last, first.id] : [first.id, third, last],
  );
  await checkDestination(x, draft, first.id, third, last);
}

test('x.review: overlapping migrated drafts keep the last edit beyond an adjacent receipt', async (t) => {
  const x = await xDesk(t);
  const first = x.x.add({ by: x.me, text: 'Friday.' });
  const draft = await x.draft('At noon.', { answers: first.id });
  const second = x.x.edit(first.id, 'Saturday.');
  await x.post('Sunday.', { corrects: second.id });
  const third = first.history[2] ?? assert.fail('no correction');
  const last = x.x.edit(third, 'Monday.');
  const short = await x.draft('At dawn.', { answers: last.id });
  const full = await x.draft('At dusk.', { answers: last.id });
  x.d.store.tx((tx) => {
    const trim = "UPDATE drafts SET context = json_set(context, '$.shown.versions', json(?)) WHERE id = ?";
    tx.prepare(trim).run([JSON.stringify([first.id, last.id]), short.draftId]);
    tx.prepare('DELETE FROM x_post_versions').run([]);
    // Migration 0188 sees the shorter history first, so the last edit keeps revision 1.
    const insert = tx.prepare(
      `INSERT OR IGNORE INTO x_post_versions (post_id, original_id, revision, created_at)
       SELECT v.value, d.context ->> '$.shown.versions[0]', v.key, d.created_at
       FROM drafts d, json_each(d.context, '$.shown.versions') v WHERE d.id = ?`,
    );
    for (const d of [short, full]) insert.run([d.draftId]);
  });
  const rows = x.d.rows('SELECT post_id, revision FROM x_post_versions ORDER BY rowid');
  assert.deepEqual(
    rows.map((row) => [row['post_id'], row['revision']]),
    [
      [first.id, 0],
      [last.id, 1],
      [second.id, 1],
      [third, 2],
    ],
  );
  await checkDestination(x, draft, first.id, third, last.id);
});

async function checkDestination(
  x: XDesk,
  draft: Shown,
  first: string,
  third: string,
  last: string,
): Promise<void> {
  await x.d.phone.snapshot();
  await x.process();
  await refused(x.open(draft), 'conflict');
  const reviewed = await onPhone(x.d, draft.cardId, 'the newest destination', (c) => c.rev > draft.rev);
  assert.equal(reviewed.target.channel === 'x' && reviewed.target.replyTo?.postId, last);
  await refused(confirmDestination(x, reviewed, first), 'conflict');
  await refused(confirmDestination(x, reviewed, third), 'conflict');
  const page = await confirmDestination(x, reviewed, last);
  assert.equal(new URL(page.url ?? '').searchParams.get('in_reply_to'), last);
}
