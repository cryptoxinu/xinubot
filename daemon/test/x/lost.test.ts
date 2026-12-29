import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Shown,
  type XDesk,
  allows,
  drafts,
  isPosting,
  knowsVoice,
  postings,
  refused,
  sign,
  standing,
  waitsForDraft,
  xDesk,
} from '../support/x-desk.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { alex } from '../support/fake-auth/profiles.ts';
import type { Trouble } from '../support/fake-x/index.ts';
import { until } from '../support/model-lab.ts';
import { COMPOSE, Website, idFrom } from '../support/x-website.ts';

// The answer of X to a post was lost. The same order in other words does not simply go out as a second post.

const FIRST = 'The garden is open on Sunday.';
const SECOND = 'On Sunday you can visit the garden.';
const ORDER = 'Tell everybody on X that the garden is open.';
const isDoubt = { code: 'duplicate_unresolved' };

const holds = (x: XDesk): unknown[] =>
  x.d
    .rows('SELECT "from", state, ended FROM x_holds ORDER BY rowid')
    .map((h) => [h['from'], h['state'], h['ended']]);
/** How often the newest posts of the account were read. */
const looks = (x: XDesk): number =>
  x.x.requests.filter((r) => r.method === 'GET' && /^\/2\/users\/\d+\/tweets\b/.test(r.path)).length;
const unknown = (x: XDesk): string =>
  String(x.d.rows("SELECT id FROM actions WHERE state = 'unconfirmed'")[0]?.['id']);

/**
 * A run that loses the answer to its own send ends there. Instead the owner sends the first draft while the bot
 * is still at work on the same order. Let the bot write the next one only once X has lost the answer.
 */
async function ordered(
  t: Parameters<typeof xDesk>[0],
  does: Trouble['does'],
  {
    first = FIRST,
    next = 'send',
    before,
  }: { first?: string; next?: 'send' | 'draft' | 'website'; before?: (x: XDesk) => void } = {},
): Promise<{ x: XDesk; heard: string; cards: Shown[] }> {
  const modelClock = new FakeClock();
  const x = await xDesk(t, { modelClock });
  knowsVoice(x.d);
  await allows(x.d, x.account);
  x.texts.push(first, SECOND);
  x.x.troubles.push({ on: isPosting, does });
  const turns = [drafts(x.account, first)];
  if (next !== 'website') {
    const second = drafts(x.account, SECOND, next === 'send' ? { goes: true } : {});
    turns.push({ events: [{ stall_ms: 1000 }, ...second.events] });
  }
  const talk = x.talk(turns, ORDER);
  if (next === 'website') await talk;
  else await until('the model waits before writing the second post', () => modelClock.waiting > 0);
  const card = x.cards()[0] ?? assert.fail('no first draft');
  const { actionId } = await x.tap(card);
  await x.out();
  assert.equal(x.stateOf(actionId), 'unconfirmed');
  before?.(x);
  await modelClock.advance(1000);
  const { heard } = await talk;
  return { x, heard, cards: x.cards() };
}

test('x.lost: the first post stands on X, so the same order in other words is not posted, and the owner reads where it is', async (t) => {
  const { x, heard, cards } = await ordered(t, 'lost');
  const [first, second] = cards;
  assert.ok(first !== undefined && second !== undefined, heard);
  assert.deepEqual([standing(x), postings(x.x)], [[FIRST], 1]);
  assert.deepEqual([first.state, second.state], ['sent', 'open']);
  assert.match(
    second.notSent ?? '',
    /first post of this order is on X already: https:\/\/x\.com\/\w+\/status\/\d+/,
  );
  // The owner sees the link. The model gets no further turn while the draft waits.
  waitsForDraft(x, second);
  assert.match(second.notSent ?? '', /up to \$0\.05 in total/);
  assert.deepEqual([holds(x), looks(x)], [[['action', 'ended', 'posted']], 1]);
  assert.doesNotMatch(second.notSent ?? '', /Ask for another post/);
  const p = await x.prepare(second);
  assert.deepEqual(
    p.earlier.map((one) => one.id),
    [x.d.rows('SELECT ref FROM x_holds')[0]?.['ref']],
  );
  assert.deepEqual([standing(x), looks(x)], [[FIRST], 1]);
});

test('x.lost: "Send" on the card of the second one looks as well, says where the first one is, and a signed yes names it', async (t) => {
  const { x, heard, cards } = await ordered(t, 'lost', { next: 'draft' });
  const [, second] = cards;
  assert.ok(second !== undefined, heard);
  assert.deepEqual([holds(x), looks(x)], [[['action', 'unresolved', null]], 0]);
  await assert.rejects(x.prepare(second), { ...isDoubt, message: /is on X already: https:/ });
  assert.deepEqual([standing(x), looks(x)], [[FIRST], 1]);
  const now = x.card(second);
  assert.match(now.notSent ?? '', /^It was not sent\. The first post of this order is on X already/);
  assert.doesNotMatch(now.notSent ?? '', /Ask for another post/);
  const approved = await x.prepare(now);
  assert.deepEqual(
    approved.earlier.map((one) => one.id),
    [x.d.rows('SELECT ref FROM x_holds')[0]?.['ref']],
  );
  await sign(x.d, approved);
  await x.out();
  assert.deepEqual([standing(x), postings(x.x)], [[FIRST, SECOND], 2]);
});

test('x.lost: X puts an address of its own in the place of a link, and the post is found all the same', async (t) => {
  const first = 'Tea & cake on Sunday: https://garden.example.com/sunday';
  const { x } = await ordered(t, 'lost', {
    first,
    before(x) {
      const post = x.x.posts.find((p) => p.text === first) ?? assert.fail('no post');
      post.text = 'Tea &amp; cake on Sunday: https://t.co/Ab12';
      post.urls = [{ url: 'https://t.co/Ab12', expanded_url: 'https://garden.example.com/sunday' }];
    },
  });
  assert.deepEqual([postings(x.x), holds(x)], [1, [['action', 'ended', 'posted']]]);
});

test('x.lost: another destination with the same caption proves nothing', async (t) => {
  const { x } = await ordered(t, 'before', {
    first: 'Tea on Sunday: https://garden.example.com/Tea',
    before(x) {
      x.x.add({ by: x.me, text: 'Tea on Sunday: https://garden.example.com/tea' });
    },
  });
  assert.deepEqual([looks(x), holds(x)], [1, [['action', 'unresolved', null]]]);
});

test('x.lost: a picture with the same caption proves nothing', async (t) => {
  const { x } = await ordered(t, 'before', {
    before(x) {
      x.x.add({ by: x.me, text: FIRST, media: ['42'] });
    },
  });
  assert.deepEqual([looks(x), holds(x)], [1, [['action', 'unresolved', null]]]);
});

test('x.lost: two orders share one recent account read', async (t) => {
  const x = await xDesk(t);
  const site = new Website(x);
  await x.talk([], ORDER);
  assert.equal(site.after(site.press(FIRST)), 'unknown');
  await site.look(SECOND);
  await x.talk([], 'Tell everyone about tea.');
  assert.equal(site.after(site.press('Tea at noon.')), 'unknown');
  await site.look('Noon tea.');
  assert.deepEqual([holds(x).length, looks(x)], [2, 1]);
  await x.d.waited(61_000);
  await site.look('Noon tea.');
  assert.equal(looks(x), 2);
});

for (const [what, before] of [
  ['X does not show it', () => undefined],
  [
    'X cannot be asked',
    (x: XDesk) => void x.x.troubles.push({ on: (r) => r.method === 'GET', does: { status: 503 }, times: 99 }),
  ],
] as const)
  test(`x.lost: nobody can tell whether the first one stands (${what}), so one card asks, and one yes is enough`, async (t) => {
    const { x, heard, cards } = await ordered(t, 'before', { before });
    const [, second] = cards;
    assert.ok(second !== undefined, heard);
    assert.deepEqual([postings(x.x), second.state], [1, 'open']);
    assert.match(second.notSent ?? '', /earlier copy may have gone/);
    assert.deepEqual(holds(x), [['action', 'unresolved', null]]);
    const lost = unknown(x);
    const p = await x.prepare(second);
    assert.deepEqual(
      p.earlier.map((e) => e.id),
      [lost],
    );
    await sign(x.d, p);
    await x.out();
    assert.deepEqual([standing(x), postings(x.x)], [[SECOND], 2]);
  });

test('x.lost: a post of somebody else, an older one and an answer are not the lost one', async (t) => {
  const { x, cards } = await ordered(t, 'before', {
    before(x) {
      x.x.add({ by: x.me, text: FIRST, at: x.d.host.clock.now() - 3_600_000 });
      x.x.add({ by: x.other, text: FIRST, at: x.d.host.clock.now() + 1000 });
      const question = x.x.add({ by: x.other, text: 'When?' });
      x.x.add({ by: x.me, text: FIRST, answers: question.id, at: x.d.host.clock.now() + 1000 });
    },
  });
  assert.deepEqual([looks(x), holds(x)], [1, [['action', 'unresolved', null]]]);
  assert.match(cards[1]?.notSent ?? '', /earlier copy may have gone/);
});

test('x.lost: what was written before the first one went is a post of its own, and goes with no question', async (t) => {
  const x = await xDesk(t);
  x.texts.push(FIRST, SECOND);
  await x.talk(
    [FIRST, SECOND].map((text) => drafts(x.account, text)),
    'Write two posts about the garden.',
  );
  const [first, second] = x.cards();
  assert.ok(first !== undefined && second !== undefined);
  x.x.troubles.push({ on: isPosting, does: 'lost' });
  await x.d.waited(1000);
  await x.tap(first);
  await x.out();
  assert.deepEqual(holds(x), [['action', 'unresolved', null]]);
  const preparing = x.prepare(second);
  await assert.doesNotReject(preparing, /duplicate_unresolved/);
  const p = await preparing;
  assert.deepEqual([p.earlier, looks(x)], [[], 0]);
  await sign(x.d, p);
  await x.out();
  assert.deepEqual(standing(x), [FIRST, SECOND]);
});

test('x.lost: on the website a recovered order stays done until the owner asks anew', async (t) => {
  const { x } = await ordered(t, 'lost', { next: 'website' });
  const site = new Website(x);
  await assert.rejects(site.look(SECOND), /is on X already/);
  assert.deepEqual(holds(x), [['action', 'ended', 'posted']]);
  assert.equal(x.cards()[0]?.state, 'sent');
  assert.throws(() => site.press(SECOND), isDoubt);
  await assert.doesNotReject(site.look(SECOND));
  assert.throws(() => site.press(SECOND), isDoubt);
  assert.throws(() => site.press(FIRST), isDoubt);
  assert.deepEqual([postings(x.x), looks(x), holds(x).length], [1, 1, 1]);
  await x.talk([], 'Post the invitation again in other words.');
  site.press(SECOND);
  assert.deepEqual(holds(x).at(-1), ['browser', 'claimed', null]);
});

test('x.lost: on the website nobody can tell, so the card of the first one asks, and its answer lets the second go', async (t) => {
  const { x } = await ordered(t, 'before', { next: 'website' });
  const site = new Website(x);
  await site.look(SECOND);
  assert.throws(() => site.press(SECOND), isDoubt);
  // An answer to somebody is no second post of it.
  site.press('Come by.', { url: `${COMPOSE}?in_reply_to=4242` });
  await x.settle(unknown(x), 'failed');
  site.press(SECOND);
  assert.deepEqual(holds(x)[0], ['action', 'ended', 'not_there']);
});

test('x.lost: one that was pressed on the website is found on the account too', async (t) => {
  const x = await xDesk(t);
  await x.talk([], ORDER);
  const site = new Website(x);
  assert.equal(site.after(site.press(FIRST)), 'unknown');
  x.x.add({ by: x.me, text: FIRST });
  // The lookup is shared for one minute. A stopped daemon must leave no timer behind, even before that minute ends.
  const clock = new FakeClock();
  const real = x.d.host.clock.setTimer.bind(x.d.host.clock);
  const timers = t.mock.method(x.d.host.clock, 'setTimer', (ms: number, fire: () => void) =>
    ms === 60_000 ? clock.setTimer(ms, fire) : real(ms, fire),
  );
  try {
    await assert.rejects(site.look(SECOND), /is on X already/);
  } finally {
    timers.mock.restore();
  }
  assert.deepEqual(holds(x), [['browser', 'ended', 'posted']]);
  assert.equal(clock.waiting, 1);
  await x.d.stop();
  assert.equal(clock.waiting, 0);
});

test('x.lost: a plain caption cannot confirm a browser upload', async (t) => {
  const x = await xDesk(t);
  await x.talk([], ORDER);
  const site = new Website(x);
  const runId = String(x.d.rows('SELECT id FROM runs ORDER BY rowid DESC LIMIT 1')[0]?.['id']);
  site.gate().before({
    runId,
    tab: 'photo',
    actionId: 'file',
    url: COMPOSE,
    fields: [],
    isHarmless: false,
    kind: 'upload',
  });
  assert.equal(site.after(site.press(FIRST, { tab: 'photo' }), {}, article(x, FIRST)), 'unknown');
  x.x.add({ by: x.me, text: FIRST });
  await assert.doesNotReject(site.look(SECOND));
  assert.deepEqual(holds(x), [['browser', 'unresolved', null]]);
  assert.equal(x.d.rows('SELECT browser_content FROM x_holds')[0]?.['browser_content'], 'media');
});

test('x.lost: the hold remembers a link even when only a caption is returned', async (t) => {
  const x = await xDesk(t);
  await x.talk([], ORDER);
  const site = new Website(x);
  assert.equal(site.after(site.press(`${FIRST} https://garden.example.com/Tea`)), 'unknown');
  x.x.add({ by: x.me, text: FIRST });
  await site.look(SECOND);
  assert.equal(x.d.rows('SELECT browser_content FROM x_holds')[0]?.['browser_content'], 'link');
  assert.deepEqual(holds(x), [['browser', 'unresolved', null]]);
});

test('x.lost: a search without a match tells the total for both accounts once', async (t) => {
  const x = await xDesk(t);
  await x.connect(alex);
  const { thread } = await x.talk([], ORDER);
  const site = new Website(x);
  assert.equal(site.after(site.press(FIRST)), 'unknown');
  await site.look(SECOND);
  await site.look(SECOND);
  assert.equal(looks(x), 2);
  const notices = x.d.rows(
    "SELECT body ->> 'text' AS said FROM cards WHERE kind = 'notice' AND thread_id = ? AND body ->> 'code' = 'x_lookup'",
    thread,
  );
  assert.equal(notices.length, 1);
  assert.match(String(notices[0]?.['said']), /could not confirm.*2 accounts.*up to \$0\.10 in total/);
  assert.deepEqual(holds(x), [['browser', 'unresolved', null]]);
});

/** A press on the page where a post is written, with what stands in the fields around it. */
async function pressing(
  x: XDesk,
): Promise<(id: string, control: string, fields: [string, string][]) => void> {
  await x.talk([], ORDER);
  const runId = String(x.d.rows('SELECT id FROM runs ORDER BY rowid DESC LIMIT 1')[0]?.['id']);
  const gate = new Website(x).gate();
  return (id, control, fields) => {
    const at = { runId, tab: 'one', url: COMPOSE, isHarmless: false, kind: 'click', control } as const;
    const around = { labels: fields.map(([label]) => label), fields: fields.map(([, text]) => text) };
    for (let n = 0; n < 2; n += 1) gate.before({ ...at, ...around, actionId: id });
  };
}
const article = (x: XDesk, text: string, offset = 0): string =>
  [
    `article "${x.me.handle} now ${text}" [ref=e4]`,
    `  link "now" [ref=e5] <https://x.com/${x.me.handle}/status/${idFrom(x.d.host.clock.now() + offset)}>`,
  ].join('\n');

test('x.thread: a thread written on the website goes with one press, and each of its posts is claimed', async (t) => {
  const x = await xDesk(t);
  const press = await pressing(x);
  const site = new Website(x);
  const thread: [string, string][] = [
    ['Post text', FIRST],
    ['Post text', 'There is cake by the gate.'],
  ];
  assert.doesNotThrow(
    () => press('thread', 'Post all', thread),
    /ambiguous_target|Show just the post editor/,
  );
  assert.deepEqual(holds(x), [
    ['browser', 'claimed', null],
    ['browser', 'claimed', null],
  ]);
  // The page goes to the first one alone, so nobody knows of the other.
  assert.equal(
    site.after(
      'thread',
      { url: `https://x.com/${x.me.handle}/status/${idFrom(x.d.host.clock.now())}` },
      article(x, FIRST),
    ),
    'unknown',
  );
  assert.deepEqual(holds(x), [
    ['browser', 'ended', 'posted'],
    ['browser', 'unresolved', null],
  ]);
  await refused(x.prepare(await x.draft('There is cake by the gate.')), 'duplicate_unresolved');
  site.settle('thread', 'failed');
  assert.deepEqual(holds(x)[1], ['browser', 'ended', 'not_there']);

  // X says beside the page that it was sent, and names the first post.
  const again = await pressing(x);
  again('again', 'Post all', [
    ['Post text', 'The gate opens at nine.'],
    ['Post text', 'It closes at five.'],
  ]);
  const link = `https://x.com/${x.me.handle}/status/${idFrom(x.d.host.clock.now())}`;
  const said = `alert "Your posts were sent." [ref=e8]\n  link "View" [ref=e9] <${link}>`;
  assert.equal(site.after('again', { url: 'https://x.com/home' }, said), 'unknown');
  assert.deepEqual(holds(x).slice(2), [
    ['browser', 'ended', 'posted'],
    ['browser', 'unresolved', null],
  ]);
});

test('x.thread: an empty editor still holds the position of a picture without a caption', async (t) => {
  const x = await xDesk(t);
  const press = await pressing(x);
  const site = new Website(x);
  press('pictures', 'Post all', [
    ['Post text', FIRST],
    ['Post text', ''],
    ['Post text', SECOND],
  ]);
  const url = `https://x.com/${x.me.handle}/status/${idFrom(x.d.host.clock.now())}`;
  assert.equal(site.after('pictures', { url }), 'unknown');
  assert.deepEqual(holds(x), [
    ['browser', 'ended', 'posted'],
    ['browser', 'unresolved', null],
    ['browser', 'unresolved', null],
  ]);
  const middle = x.d.rows("SELECT text_digest, browser_content FROM x_holds WHERE ref = 'pictures:post:1'");
  assert.deepEqual(
    middle.map((r) => [r['text_digest'], r['browser_content']]),
    [['unknown', 'media']],
  );
  assert.throws(() => site.press('Reworded invitation.'), isDoubt);
});

test('x.thread: a picture alone after the caption keeps a single new address from confirming the press', async (t) => {
  const x = await xDesk(t);
  const press = await pressing(x);
  press('both', 'Post all', [
    ['Post text', FIRST],
    ['Post text', ''],
  ]);
  const url = `https://x.com/${x.me.handle}/status/${idFrom(x.d.host.clock.now())}`;
  assert.equal(new Website(x).after('both', { url }), 'unknown');
  assert.deepEqual(holds(x)[1], ['browser', 'unresolved', null]);
});

test('x.thread: one new address proves only the first position', async (t) => {
  const x = await xDesk(t);
  const press = await pressing(x);
  const site = new Website(x);
  press('both', 'Post all', [
    ['Post text', FIRST],
    ['Post text', SECOND],
  ]);
  const url = `https://x.com/${x.me.handle}/status/${idFrom(x.d.host.clock.now())}`;
  assert.equal(site.after('both', { url }, article(x, SECOND)), 'unknown');
  assert.deepEqual(holds(x), [
    ['browser', 'ended', 'posted'],
    ['browser', 'unresolved', null],
  ]);
  x.x.add({ by: x.me, text: SECOND });
  await site.look('Another garden.');
  assert.deepEqual(holds(x)[1], ['browser', 'unresolved', null]);
});

test('x.thread: repeated words keep both positions and need two addresses', async (t) => {
  const x = await xDesk(t);
  const press = await pressing(x);
  const site = new Website(x);
  const twice: [string, string][] = [
    ['Post text', FIRST],
    ['Post text', FIRST],
  ];
  assert.doesNotThrow(() => press('two', 'Post all', twice));
  assert.equal(holds(x).length, 2);
  assert.equal(site.after('two', {}, article(x, FIRST)), 'unknown');
  assert.deepEqual(holds(x), [
    ['browser', 'unresolved', null],
    ['browser', 'unresolved', null],
  ]);
  assert.throws(() => site.press(FIRST), isDoubt);
  site.settle('two', 'failed');
  press('again', 'Post all', twice);
  assert.equal(site.after('again', {}, [article(x, FIRST, 1), article(x, FIRST, 2)].join('\n')), 'unknown');
  assert.deepEqual(holds(x).slice(2), [
    ['browser', 'unresolved', null],
    ['browser', 'unresolved', null],
  ]);
});

test('x.thread: only a reply by the same author to the preceding post completes a thread', async (t) => {
  const x = await xDesk(t);
  await x.connect(alex);
  const press = await pressing(x);
  const site = new Website(x);
  press('chain', 'Post all', [
    ['Post text', FIRST],
    ['Post text', SECOND],
  ]);
  const id = idFrom(x.d.host.clock.now());
  const url = `https://x.com/${x.me.handle}/status/${id}`;
  assert.equal(site.after('chain', { url }), 'unknown');
  x.x.add({ by: x.me, text: FIRST }, id);
  x.x.add({ by: x.other, text: SECOND, answers: id });
  x.x.add({ by: x.me, text: SECOND, answers: '1234' });
  await assert.doesNotReject(site.look('One more.'));
  assert.deepEqual(holds(x)[1], ['browser', 'unresolved', null]);
  x.d.later(61_000);
  const last = x.x.add({ by: x.me, text: SECOND, answers: id });
  await assert.rejects(site.look('One more.'), /up to \$0\.10 in total/);
  assert.equal(x.d.rows("SELECT post_id FROM x_holds WHERE ref = 'chain:post:1'")[0]?.['post_id'], last.id);
  assert.deepEqual(holds(x)[1], ['browser', 'ended', 'posted']);
});

test('x.thread: "Post" beside two editors is no thread, and the choices of a poll are no post', async (t) => {
  const x = await xDesk(t);
  const press = await pressing(x);
  const two: [string, string][] = [
    ['Post text', FIRST],
    ['Post text', SECOND],
  ];
  assert.throws(
    () => {
      press('two', 'Post', two);
    },
    { code: 'ambiguous_target' },
  );
  assert.deepEqual(holds(x), []);
  press('poll', 'Post', [
    ['Post text', FIRST],
    ['Choice 1', 'Saturday'],
    ['Choice 2', 'Sunday'],
  ]);
  assert.equal(new Website(x).after('poll'), 'unknown');
  await refused(x.prepare(await x.draft(FIRST)), 'duplicate_unresolved');
});

test('x.poll: the same words in an ordinary post do not settle a poll on the page or in a lookup', async (t) => {
  const x = await xDesk(t);
  const press = await pressing(x);
  const site = new Website(x);
  const fields: [string, string][] = [
    ['Post text', FIRST],
    ['Choice 1', 'Saturday'],
    ['Choice 2', 'Sunday'],
  ];
  assert.doesNotThrow(() => press('vote', 'Post', fields));
  assert.equal(site.after('vote', {}, article(x, FIRST)), 'unknown');
  x.x.add({ by: x.me, text: FIRST });
  await assert.doesNotReject(site.look(SECOND), /is on X already/);
  assert.deepEqual(holds(x), [['browser', 'unresolved', null]]);
  assert.throws(() => site.press(SECOND), isDoubt);
});

test('x.poll: changing the choices between checks changes the post', async (t) => {
  const x = await xDesk(t);
  const press = await pressing(x);
  const vote = (a: string, b: string): void =>
    press('vote', 'Post', [
      ['Post text', FIRST],
      ['Choice 1', a],
      ['Choice 2', b],
    ]);
  vote('Saturday', 'Sunday');
  assert.throws(() => vote('Sunday', 'Saturday'), { code: 'conflict' });
  assert.throws(() => vote('SATURDAY', 'Sunday'), { code: 'conflict' });
  assert.match(String(x.d.rows('SELECT poll_digest FROM x_holds')[0]?.['poll_digest']), /^[a-f0-9]{64}$/);
  assert.equal(holds(x).length, 1);
});

test('x.schedule: the last press of a post that goes out later is claimed, and X says that it has it', async (t) => {
  const x = await xDesk(t);
  const press = await pressing(x);
  const site = new Website(x);
  press('time', 'Schedule post', [['Post text', FIRST]]);
  assert.deepEqual(holds(x), []);
  press('later', 'Schedule', [['Post text', FIRST]]);
  assert.deepEqual(holds(x), [['browser', 'claimed', null]]);
  const said = 'status [ref=e8]\n  text "Your post will be sent on Mon, Jan 4, 2027 at 9:00 AM"';
  assert.equal(site.after('later', {}, said), 'done');
  const another = await pressing(x);
  another('other', 'Schedule', [['Post text', SECOND]]);
  assert.equal(site.after('other'), 'unknown');
  assert.deepEqual(holds(x), [
    ['browser', 'ended', 'posted'],
    ['browser', 'unresolved', null],
  ]);
  assert.throws(() => another('again', 'Post', [['Post text', 'There is cake.']]), isDoubt);
  site.settle('other', 'failed');
  // The message about a later post says nothing of one that goes now.
  another('now', 'Post', [['Post text', 'There is cake.']]);
  assert.equal(site.after('now', {}, said), 'unknown');
});

const ASKS = 'Am I talking to a bot?';
const questions = (x: XDesk): { id: string; prompt: string }[] =>
  x.d
    .rows("SELECT id, body ->> 'prompt' AS prompt FROM cards WHERE kind = 'question' AND state = 'open'")
    .map((c) => ({ id: String(c['id']), prompt: String(c['prompt']) }));
const answers = async (x: XDesk, id: string, text: string): Promise<void> => {
  await x.d.phone.change('POST', `/cards/${id}/answer`, { answer: { text } });
};

test('x.who_asks: the owner gets the question under a post on a card, and what they type is posted there', async (t) => {
  const x = await xDesk(t);
  const names = [x.me.id];
  const post = x.x.add({ by: x.other, text: ASKS, names });
  const s = await x.draft('Ask away.', { answers: post.id });
  const [asked, ...more] = questions(x);
  assert.ok(asked !== undefined, 'nobody asks the owner');
  assert.deepEqual(more, []);
  assert.match(
    asked.prompt,
    new RegExp(`posted as your answer to @${x.other.handle} as written, and everybody`),
  );
  // Another post with the same words is another question.
  const other = x.x.add({ by: x.other, text: ASKS, names });
  await x.draft('Go on.', { answers: other.id });
  assert.equal(questions(x).length, 2);

  const words = 'Ha, no. It is me, Sam!';
  await answers(x, asked.id, words);
  const own = (): string =>
    String(x.d.rows("SELECT state FROM actions WHERE authorised_by GLOB 'answer:*'")[0]?.['state']);
  await until('it waits for the time to undo', () => own() === 'approved');
  assert.equal(postings(x.x), 0);
  await x.out();
  const [mine] = x.x.standing(x.me);
  assert.deepEqual(
    [mine?.text, mine?.answers, postings(x.x)],
    [words, post.id, 1],
    x.d.lines.slice(-8).join(''),
  );
  assert.equal(x.card(s).state, 'open', 'the words of the bot stay on their card');
  // It is answered for good: X itself never says so.
  await x.d.waited(20 * 60_000);
  await x.draft('Once more.', { answers: post.id });
  assert.equal(questions(x).length, 1);
});

test('x.who_asks: "Take over" under a post leaves the talk with that person to the owner', async (t) => {
  const x = await xDesk(t);
  const names = [x.me.id];
  await x.draft('Ask away.', { answers: x.x.add({ by: x.other, text: ASKS, names }).id });
  const [asked] = questions(x);
  await answers(x, asked?.id ?? '', 'Take over');
  knowsVoice(x.d);
  await allows(x.d, x.account);
  const next = x.x.add({ by: x.other, text: 'When do you open?', names });
  const s = await x.draft('At nine.', { answers: next.id, goes: true });
  assert.match(s.notSent ?? '', /You have taken this conversation over/);
  assert.deepEqual([postings(x.x), questions(x)], [0, []]);
});
