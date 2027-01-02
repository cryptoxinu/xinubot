import assert from 'node:assert/strict';
import { test } from 'node:test';
import { systemClock } from '../../src/clock.ts';
import { xPressGate } from '../../src/connectors/x/browser.ts';
import { Claims, digestOfPost } from '../../src/connectors/x/claims.ts';
import type { FakePost } from '../support/fake-x/index.ts';
import { until } from '../support/model-lab.ts';
import { watched } from '../../src/tools/browser/browser-tool.ts';
import { actOf, control } from '../browser/controls.ts';
import { type XDesk, isPosting, postings, refused, sign, standing, xDesk } from '../support/x-desk.ts';
import { COMPOSE, Website, idFrom } from '../support/x-website.ts';

const holds = (x: XDesk): unknown[] =>
  x.d
    .rows('SELECT "from", state, ended FROM x_holds ORDER BY rowid')
    .map((h) => [h['from'], h['state'], h['ended']]);
const handoffs = (x: XDesk): number => x.d.rows('SELECT id FROM handoffs').length;
const isDoubt = { code: 'duplicate_unresolved' };

interface Doubt {
  x: XDesk;
  site: Website;
  actionId: string;
  text: string;
  question: FakePost;
}
/** An answer went to X, and nobody knows whether it stands. */
async function inDoubt(t: Parameters<typeof xDesk>[0]): Promise<Doubt> {
  const x = await xDesk(t);
  const question = x.x.add({ by: x.other, text: 'Is there cake?', names: [x.me.id] });
  x.x.troubles.push({ on: isPosting, does: 'lost' });
  const s = await x.draft('There is cake.', { answers: question.id });
  const { actionId } = await x.tap(s);
  await x.out();
  assert.equal(x.stateOf(actionId), 'unconfirmed');
  return { x, site: new Website(x), actionId, text: s.text, question };
}

test('x.hold: while nobody knows whether a post stands, nothing like it goes out by the interface, the browser or by hand', async (t) => {
  const { x, site, actionId, text, question } = await inDoubt(t);
  const nothingGoes = async (what: string): Promise<void> => {
    // The same words, and other words for the same post.
    for (const [words, about] of [
      [text, {}],
      ['Yes, and lemonade.', { answers: question.id }],
    ] as const) {
      const s = await x.draft(words, about);
      const e = await refused(x.prepare(s, words), 'duplicate_unresolved');
      assert.match(e.message, /nobody knows whether it stands there/, what);
      await refused(x.open(x.card(s)), 'duplicate_unresolved');
      // Naming it, as "Send anyway" does for a copy that stands, changes nothing.
      const despite = { action: 'handoff', rev: x.card(s).rev, despite: [actionId] };
      await refused(x.d.phone.answer(s.cardId, despite), 'duplicate_unresolved');
      assert.deepEqual([x.card(s).state, x.card(s).handoff], ['open', undefined], what);
    }
    assert.throws(() => site.press(text), isDoubt, what);
    assert.throws(() => site.press(`  ${text.toUpperCase()} `), isDoubt, what);
    const under = `${COMPOSE}?in_reply_to=${question.id}`;
    assert.throws(() => site.press('Other words again.', { url: under }), isDoubt, what);
    assert.deepEqual([postings(x.x), handoffs(x)], [1, 0], what);
  };
  await nothingGoes('at once');

  // The bot forgets the draft, and the claim stays.
  const [d] = x.d.rows('SELECT id FROM drafts WHERE action_id = ?', actionId);
  const purger = x.d.host.port('purger');
  const all = await purger.gather([String(d?.['id'])]);
  x.d.store.tx((tx) => purger.begin(tx, all, false));
  await purger.resume();
  assert.deepEqual(holds(x), [['action', 'unresolved', null]]);
  await nothingGoes('after a purge');

  // Another thing entirely goes as ever.
  await x.post('The garden is open on Sunday.');
  assert.equal(standing(x).at(-1), 'The garden is open on Sunday.');
});

test('x.hold: "it is not there" lets one ordinary post go, and settles the hold and its action together', async (t) => {
  const { x, actionId, text, question } = await inDoubt(t);
  for (const p of x.x.standing(x.me)) p.gone = true;
  const again = await x.draft(text, { answers: question.id });
  await refused(x.prepare(again, text), 'duplicate_unresolved');
  await x.settle(actionId, 'failed');
  assert.deepEqual([holds(x), x.stateOf(actionId)], [[['action', 'ended', 'not_there']], 'failed']);
  await x.tap(x.card(again), text);
  await x.out();
  assert.deepEqual([standing(x), postings(x.x)], [[text], 2]);
  // The one that had been in doubt is on its card again, and says the same: now it is a copy of one that stands.
  const first = x.cards()[0] ?? assert.fail('its card is gone');
  assert.equal(first.state, 'open');
});

test('x.hold: "it is there" makes the draft a sent one, and a copy is the ordinary question after that', async (t) => {
  const { x, actionId, text } = await inDoubt(t);
  await x.settle(actionId, 'confirmed');
  assert.deepEqual([holds(x), x.stateOf(actionId)], [[['action', 'ended', 'there']], 'confirmed']);
  assert.equal(x.cards()[0]?.state, 'sent');
  const again = await x.draft(text);
  const p = await x.prepare(again, text);
  assert.deepEqual(
    p.earlier.map((e) => e.id),
    [actionId],
  );
  await sign(x.d, p);
  await x.out();
  assert.equal(postings(x.x), 2);
});

test('x.hold: the interface and the browser at the same moment: one of them goes', async (t) => {
  const x = await xDesk(t);
  const site = new Website(x);
  const text = 'The garden is open on Sunday.';
  const s = await x.draft(text);
  const p = await x.tap(s, text);
  // X has the request and has not answered.
  let answer = (): void => undefined;
  x.x.before = (r) => (isPosting(r) ? new Promise((done) => (answer = done)) : Promise.resolve());
  await x.d.waited(10_500);
  await until('X was asked', () => postings(x.x) === 1);
  assert.throws(() => site.press(text), isDoubt);
  assert.deepEqual(holds(x), [['action', 'claimed', null]]);
  answer();
  await x.out();
  assert.deepEqual([x.stateOf(p.actionId), standing(x)], ['confirmed', [text]]);

  // The other way round: the press is under way when the time to undo the send ends.
  x.x.before = () => Promise.resolve();
  const other = 'The garden is closed on Monday.';
  const t2 = await x.draft(other);
  const q = await x.tap(t2, other);
  const press = site.press(other);
  await x.out();
  assert.equal(postings(x.x), 1, 'both went');
  assert.notEqual(x.stateOf(q.actionId), 'confirmed');
  assert.deepEqual(x.card(t2).state, 'open');
  assert.match(x.card(t2).notSent ?? '', /may stand on X already/);
  // The page shows the new post, so it stands, and the claim is over.
  const url = `https://x.com/${x.me.handle}/status/${idFrom(x.d.host.clock.now())}`;
  assert.equal(site.after(press, { outcome: 'navigated', url }), 'done');
  assert.deepEqual(holds(x).at(-1), ['browser', 'ended', 'posted']);
});

test('x.hold: a press in the browser that shows nothing is a doubt; a clear no of X is none', async (t) => {
  const x = await xDesk(t);
  const site = new Website(x);
  const text = 'The garden is open on Sunday.';
  const s = await x.draft(text);
  const press = site.press(text);
  assert.equal(site.after(press), 'unknown');
  await refused(x.prepare(s, text), 'duplicate_unresolved');
  await refused(x.open(x.card(s)), 'duplicate_unresolved');
  assert.throws(() => site.press(text), isDoubt, 'the browser itself, too');
  site.settle(press, 'failed');
  const second = site.press(text);
  assert.equal(site.after(second, { sent: { is: 'refused', status: 403 } }), 'refused');
  assert.deepEqual(holds(x), [
    ['browser', 'ended', 'not_there'],
    ['browser', 'ended', 'refused'],
  ]);
  await x.tap(x.card(s), text);
  await x.out();
  assert.deepEqual([standing(x), postings(x.x)], [[text], 1]);
  // Following somebody or reading puts nothing there.
  const run = String(x.d.rows('SELECT id FROM runs LIMIT 1')[0]?.['id']);
  const at = { runId: run, tab: 'another', url: 'https://x.com/alex', actionId: 'press-follow' };
  site.gate().before({ ...at, isHarmless: false, fields: [] });
  assert.equal(holds(x).length, 3);
});

test('x.hold: a start puts in doubt what was cut off, and nothing that has gone out since', async (t) => {
  const { d } = await xDesk(t);
  const claim = (by: Claims, ref: string, text: string): void => {
    d.store.tx((tx) => {
      by.claim(tx, { from: 'browser', ref }, null, { intentId: ref, textDigest: digestOfPost(tx, text) });
    });
  };
  const [before, now] = [new Claims(systemClock), new Claims(systemClock)];
  claim(before, 'cut-off', 'The garden is open on Sunday.');
  // A phone can be quicker than the start.
  claim(now, 'since', 'There is cake.');
  assert.throws(() => claim(now, 'again', 'There is cake.'), /X has not answered yet/);
  assert.throws(() => claim(now, 'copy', 'The garden is open on Sunday.'), /nobody knows whether it stands/);
  d.store.tx((tx) => {
    now.cutOff(tx);
  });
  const states = d.rows('SELECT ref, state FROM x_holds ORDER BY rowid').map((h) => Object.values(h));
  assert.deepEqual(states, [
    ['cut-off', 'unresolved'],
    ['since', 'claimed'],
  ]);
});

test('x.hold: two checks per typing step, two steps with identical words, one post', async (t) => {
  const x = await xDesk(t);
  const site = new Website(x);
  const s = await x.draft('Again! Again!');
  await x.talk([]);
  const runId = String(x.d.rows('SELECT id FROM runs ORDER BY rowid DESC LIMIT 1')[0]?.['id']);
  const at = { runId, tab: 'one', url: COMPOSE, fields: [], isHarmless: false };
  for (const stepId of ['first', 'second']) {
    const typed = { stepId, text: 'Again! ', replace: false, field: 'Post text' };
    for (let n = 0; n < 2; n += 1) site.gate().before({ ...at, actionId: undefined, typed });
  }
  site.gate().before({ ...at, actionId: 'press' });
  assert.equal(site.after('press'), 'unknown');
  await refused(x.prepare(s), 'duplicate_unresolved');
  assert.equal(postings(x.x), 0);
});

test('x.hold: search and a change of page leave nothing for Follow to post', async (t) => {
  const x = await xDesk(t);
  const gate = new Website(x).gate();
  await x.talk([]);
  const runId = String(x.d.rows('SELECT id FROM runs ORDER BY rowid DESC LIMIT 1')[0]?.['id']);
  const url = 'https://x.com/home';
  const at = { runId, tab: 'one', url, fields: [], isHarmless: false };
  const search = { stepId: 'search', field: 'Search', search: true, text: 'roses', replace: false };
  gate.before({ ...at, actionId: undefined, typed: search });
  gate.before({ ...at, actionId: 'follow' });
  assert.deepEqual(holds(x), []);
  const typed = { stepId: 'write', field: 'Post text', text: 'Sunday.', replace: false };
  gate.before({ ...at, actionId: undefined, typed });
  gate.before({ ...at, url: 'https://x.com/garden', actionId: 'another-follow' });
  assert.deepEqual(holds(x), []);
});

test('x.hold: only the editor of a post is one: a message, a profile and a setting go like on any other site', async (t) => {
  const x = await xDesk(t);
  const gate = new Website(x).gate();
  await x.talk([]);
  const runId = String(x.d.rows('SELECT id FROM runs ORDER BY rowid DESC LIMIT 1')[0]?.['id']);
  const presses = (path: string, field: string, control: string, fields: string[]): string => {
    const actionId = `${path} ${control}`;
    const at = { runId, tab: 'one', url: `https://x.com${path}`, isHarmless: false };
    const typed = { stepId: actionId, field, text: 'The garden is open.', replace: false };
    gate.before({ ...at, fields: [], actionId: undefined, typed });
    gate.before({ ...at, fields, actionId, control });
    return actionId;
  };
  const text = 'The garden is open.';
  const others = [
    presses('/settings/profile', 'Name', 'Save', ['The Garden', text]),
    presses('/messages/77-78', 'Start a new message', 'Send', [text]),
    presses('/i/chat/77', 'Unencrypted message', 'Send', [text]),
    presses('/compose/articles/edit/7', 'Title', 'Publish', ['The garden', text]),
    presses('/i/lists/create', 'Name', 'Next', ['Gardens', text]),
    presses('/home', 'Start a new message', 'Send', [text]),
    presses('/home', 'Post text', 'Follow @garden', [text]),
  ];
  assert.deepEqual(holds(x), []);
  assert.ok(others.every((id) => !gate.waits(id)));
  // Each of these may put it before everybody.
  for (const [path, control] of [
    ['/home', 'Post'],
    ['/alex/status/4242', 'Reply'],
    ['/garden', 'Post'],
  ] as const) {
    const id = presses(path, 'Post text', control, [text]);
    assert.ok(gate.waits(id), path);
    x.d.store.tx((tx) => {
      gate.follow(tx, id, 'dispatched', 'failed');
    });
  }
  assert.equal(holds(x).length, 3);
});

test('x.hold: the page stays on its list of posts, and the new one of the owner there says that it stands', async (t) => {
  const x = await xDesk(t);
  const site = new Website(x);
  const text = 'The garden is open on Sunday.';
  const list = (handle: string): string =>
    [
      `article "${handle} now ${text}" [ref=e4]`,
      `  link "now" [ref=e5] <https://x.com/${handle}/status/${idFrom(x.d.host.clock.now())}>`,
    ].join('\n');
  const url = 'https://x.com/home';
  await x.draft('Something else.');
  const theirs = site.press(text);
  assert.equal(site.after(theirs, { url }, list(x.other.handle)), 'unknown', 'somebody else wrote that');
  site.settle(theirs, 'failed');
  const own = site.press(text);
  assert.equal(site.after(own, { url }, list(x.me.handle)), 'done');
  assert.deepEqual(holds(x).at(-1), ['browser', 'ended', 'posted']);
});

for (const first of ['picture', 'text'] as const)
  test(`x.hold: a picture, a poll, a time and one more post are not the post itself, with the ${first} first`, async (t) => {
    const x = await xDesk(t);
    const site = new Website(x);
    await x.talk([]);
    const runId = String(x.d.rows('SELECT id FROM runs ORDER BY rowid DESC LIMIT 1')[0]?.['id']);
    /** As the browser hands it over, for the class and the facts that such a control has there. */
    const does = (kind: string, name: string, facts: Parameters<typeof control>[1] = {}): string => {
      const now = { class: 'write', facts: control(name, facts), raw: null } as const;
      const key = `${kind} ${name}`;
      site.gate().before(watched({ id: 'one' }, actOf(kind), now, COMPOSE, { runId, key, stepId: key }));
      return key;
    };
    const text = 'The garden is open on Sunday.';
    const writes = (): void => {
      const typed = { stepId: 'text', field: 'Post text', text, replace: false };
      const at = { runId, tab: 'one', url: COMPOSE, fields: [], isHarmless: false };
      site.gate().before({ ...at, actionId: undefined, typed });
    };
    if (first === 'text') writes();
    const others = [
      does('click', '', { opensFileChooser: true }),
      does('upload', ''),
      ...['Add photos or video', 'Add poll', 'Schedule post', 'Add post'].map((name) => does('click', name)),
    ];
    assert.deepEqual([holds(x), others.filter((id) => site.gate().waits(id))], [[], []]);
    if (first === 'picture') writes();
    const press = does('click', 'Post');
    assert.equal(site.after(press), 'unknown');
    assert.deepEqual(holds(x), [['browser', 'unresolved', null]]);
    assert.throws(() => site.press(text), isDoubt, 'it is known by its text');
  });

test('x.hold: each button that sends is claimed, one without a name and a key in the editor too', async (t) => {
  const x = await xDesk(t);
  const gate = new Website(x).gate();
  await x.talk([]);
  const runId = String(x.d.rows('SELECT id FROM runs ORDER BY rowid DESC LIMIT 1')[0]?.['id']);
  for (const [kind, name] of [
    ...['Post', 'Post all', 'Reply', 'Tweet', ''].map((n) => ['click', n] as const),
    ['key', 'Post text'],
  ] as const) {
    const actionId = `${kind} ${name}`;
    const at = { runId, tab: 'one', url: COMPOSE, fields: [actionId], isHarmless: false };
    gate.before({ ...at, actionId, kind, control: name });
    assert.ok(gate.waits(actionId), actionId);
    assert.equal(new Website(x).after(actionId, { sent: { is: 'refused', status: 403 } }), 'refused');
  }
  assert.equal(holds(x).length, 6);
});

test('x.hold: the draft names a live press of the same order in other words before asking for a yes', async (t) => {
  const x = await xDesk(t);
  const draft = await x.draft('The garden opens on Sunday.');
  const site = new Website(x);
  x.d.later(1000);
  const press = site.press('Come to the garden on Sunday.');
  const approval = await x.prepare(draft);
  assert.deepEqual(
    approval.earlier.map((copy) => copy.id),
    [press],
  );
  assert.equal(postings(x.x), 0);
});

test('x.hold: two bots with one order claim once, even across accounts and after a restart', async (t) => {
  const { d } = await xDesk(t);
  const claim = (book: Claims, ref: string, text: string): void =>
    d.store.tx((tx) => {
      book.claim(tx, { from: 'action', ref }, ref, { intentId: 'order', textDigest: digestOfPost(tx, text) });
    });
  const first = new Claims(systemClock);
  claim(first, 'one', 'The garden opens on Sunday.');
  const second = new Claims(systemClock);
  assert.throws(() => claim(second, 'two', 'On Sunday come to the garden.'), isDoubt);
  second.recover(d.store);
  assert.throws(() => claim(second, 'again', 'Come by on Sunday.'), isDoubt);
  d.store.tx((tx) => {
    second.end(tx, { from: 'action', ref: 'one' }, 'posted', '9876');
  });
  assert.throws(() => claim(new Claims(systemClock), 'later', 'Visit us on Sunday.'), isDoubt);
  assert.equal(d.rows('SELECT id FROM x_holds').length, 1);
});

test('x.hold: two posts of one order are two, and the same one never goes twice', async (t) => {
  const { d } = await xDesk(t);
  const book = new Claims(systemClock);
  const claim = (ref: string, intentId: string, text: string): void =>
    d.store.tx((tx) => {
      const like = { intentId, textDigest: digestOfPost(tx, text) };
      book.claim(tx, { from: 'action', ref }, null, like);
    });
  claim('one', 'order', 'The garden is open on Sunday.');
  d.store.tx((tx) => {
    book.doubt(tx, { from: 'action', ref: 'one' });
  });
  claim('two', 'order:post:1', 'There is cake by the gate.');
  for (const intentId of ['order', 'another'])
    assert.throws(() => claim(`again ${intentId}`, intentId, 'The garden is  OPEN on Sunday.'), isDoubt);
});

test('x.hold: a prefilled intent or unreadable compose page still claims the press', async (t) => {
  const x = await xDesk(t);
  const site = new Website(x);
  const s = await x.draft('Open Sunday.');
  const runId = String(x.d.rows('SELECT id FROM runs ORDER BY rowid DESC LIMIT 1')[0]?.['id']);
  const at = { runId, tab: 'one', fields: [], isHarmless: false };
  const url = 'https://pro.x.com/intent/tweet?text=Open+Sunday.';
  site.gate().before({ ...at, url, actionId: 'intent' });
  assert.equal(site.after('intent'), 'unknown');
  await refused(x.prepare(s), 'duplicate_unresolved');
  site.settle('intent', 'failed');
  site.gate().before({ ...at, url: COMPOSE, actionId: 'empty' });
  assert.equal(site.after('empty'), 'unknown');
  await refused(x.prepare(s), 'duplicate_unresolved');
  // It may be any post of its own order, and it holds back no other one.
  const other = await x.draft('There is cake.');
  await x.prepare(other);
  site.press('There is tea.');
});

test('x.review: a different answer to another version waits for the first outcome', async (t) => {
  const { x, site, question, actionId } = await inDoubt(t);
  const changed = x.x.edit(question.id, 'Is there cake on Sunday?');
  const s = await x.draft('Yes, Sunday too.', { answers: changed.id });
  await refused(x.prepare(s), 'duplicate_unresolved');
  await refused(x.open(x.card(s)), 'duplicate_unresolved');
  const url = `${COMPOSE}?in_reply_to=${changed.id}`;
  assert.throws(() => site.press('Every Sunday.', { url }), isDoubt);
  x.d.later(6 * 60_000);
  const other = x.x.add({ by: x.other, text: 'How much?', names: [x.me.id] });
  await x.draft('Free.', { answers: other.id });
  await refused(x.open(x.card(s)), 'duplicate_unresolved');
  assert.equal(postings(x.x), 1);
  await x.settle(actionId, 'failed');
  await x.prepare(x.card(s));
});

test('x.review: a changed editor beside another field cannot reuse earlier typing', async (t) => {
  const x = await xDesk(t);
  const s = await x.draft('Sunday afternoon.');
  await x.talk([]);
  const site = new Website(x);
  const runId = String(x.d.rows('SELECT id FROM runs ORDER BY rowid DESC LIMIT 1')[0]?.['id']);
  const at = { runId, tab: 'one', url: COMPOSE, isHarmless: false };
  const typed = { stepId: 'one', field: 'Post text', text: 'Saturday.', replace: true };
  site.gate().before({ ...at, fields: [], actionId: undefined, typed });
  assert.throws(() => site.gate().before({ ...at, fields: ['Other field', s.text], actionId: 'post' }), {
    code: 'ambiguous_target',
  });
  assert.deepEqual(holds(x), []);
  site.gate().before({ ...at, fields: [s.text], actionId: 'reviewed' });
  assert.equal(site.after('reviewed'), 'unknown');
  await refused(x.prepare(s), 'duplicate_unresolved');
});

test('x.review: after eviction a browser reply still waits for the older version', async (t) => {
  const { x, site, question } = await inDoubt(t);
  const changed = x.x.edit(question.id, 'On Sunday too?');
  await x.draft('Yes.', { answers: changed.id });
  x.d.later(6 * 60_000);
  const other = x.x.add({ by: x.other, text: 'Tea?' });
  await x.draft('Of course.', { answers: other.id });
  const url = `${COMPOSE}?in_reply_to=${changed.id}`;
  assert.throws(() => site.press('Every week.', { url }), isDoubt);
  assert.equal(holds(x).length, 1);
});

test('x.review: a fresh browser gate recognizes the earlier id of a held browser reply', async (t) => {
  const x = await xDesk(t);
  const first = x.x.add({ by: x.other, text: 'When?' });
  const now = x.x.edit(first.id, 'What day?');
  await x.draft('Friday.', { answers: now.id });
  const site = new Website(x);
  const press = site.press('Saturday.', { url: `${COMPOSE}?in_reply_to=${now.id}` });
  assert.equal(site.after(press), 'unknown');
  await x.talk([]);
  const runId = String(x.d.rows('SELECT id FROM runs ORDER BY rowid DESC LIMIT 1')[0]?.['id']);
  const gate = xPressGate({
    store: () => x.d.store,
    claims: new Claims(systemClock),
    clock: systemClock,
    ...{ lost: { look: () => Promise.resolve() }, accounts: () => [] },
    mustLook: () => assert.fail('no restore'),
  });
  const at = { runId, tab: 'new', fields: ['Sunday.'], isHarmless: false, actionId: 'another' };
  assert.throws(() => gate.before({ ...at, url: `https://x.com/a/status/${first.id}` }), isDoubt);
  assert.equal(holds(x).length, 1);
});

test('x.review: a confirmed answer counts across an edit, including for a fresh claims book', async (t) => {
  const x = await xDesk(t);
  const first = x.x.add({ by: x.other, text: 'When?', names: [x.me.id] });
  await x.post('Friday.', { answers: first.id });
  const now = x.x.edit(first.id, 'What day?');
  const next = await x.draft('Saturday.', { answers: now.id });
  const book = new Claims(systemClock);
  assert.equal(
    x.d.store.readTx((r) => book.hasAnswered(r, now.id)),
    true,
  );
  await refused(x.prepare(next), 'unsupported');
  assert.equal(x.card(next).canSend, 'copy_only');
  assert.equal(postings(x.x), 1);
});

test('x.review: a browser hold covers the original destination after purge and restart', async (t) => {
  const x = await xDesk(t);
  const first = x.x.add({ by: x.other, text: 'When?' });
  const draft = await x.draft('Friday.', { answers: first.id });
  const now = x.x.edit(first.id, 'Which morning?');
  const newer = await x.draft('Saturday.', { answers: now.id });
  const site = new Website(x);
  const press = site.press('Sunday.', { url: `${COMPOSE}?in_reply_to=${now.id}` });
  assert.equal(site.after(press), 'unknown');
  const purger = x.d.host.port('purger');
  const all = await purger.gather([newer.draftId]);
  x.d.store.tx((tx) => purger.begin(tx, all, false));
  await purger.resume();
  await x.d.phone.snapshot();
  await x.process();
  const e = await refused(x.open(draft), 'duplicate_unresolved');
  assert.match(e.message, /on X’s website/);
  assert.equal(postings(x.x), 0);
});

test('x.correction: a sent correction immediately inherits replies and holds from every earlier id', async (t) => {
  const x = await xDesk(t);
  const first = x.x.add({ by: x.me, text: 'Friday.' });
  await x.post('At noon.', { answers: first.id });
  const site = new Website(x);
  const press = site.press('Or later.', { url: `${COMPOSE}?in_reply_to=${first.id}` });
  assert.equal(site.after(press), 'unknown');
  const second = x.x.edit(first.id, 'Saturday.');
  const correction = await x.post('Sunday.', { corrects: second.id });
  assert.equal(correction.state, 'sent');
  const latest = first.history.at(-1) ?? assert.fail('no correction');
  assert.notEqual(latest, second.id);
  // No lookup of the new id. A different intent and wording can only be stopped by the destination.
  await x.talk([]);
  assert.throws(() => site.press('At dusk.', { url: `${COMPOSE}?in_reply_to=${latest}` }), isDoubt);
  const book = new Claims(systemClock);
  for (const id of first.history) {
    const history = x.d.store.readTx((r) => book.versionsOf(r, id));
    const answered = x.d.store.readTx((r) => book.hasAnswered(r, id));
    assert.deepEqual(history, first.history);
    assert.equal(answered, true);
  }
});

for (const legacy of [false, true])
  test(`x.correction: a hold on the new id guards the old id after purge and restart (legacy=${legacy})`, async (t) => {
    const x = await xDesk(t);
    const first = x.x.add({ by: x.me, text: 'Friday.' });
    const draft = await x.draft('At noon.', { answers: first.id });
    const correction = await x.post('Saturday.', { corrects: first.id });
    const second = first.history[1] ?? assert.fail('no correction');
    const next = await x.post('Sunday.', { corrects: second });
    const latest = first.history[2] ?? assert.fail('no second correction');
    const site = new Website(x);
    const press = site.press('At dawn.', { url: `${COMPOSE}?in_reply_to=${latest}` });
    assert.equal(site.after(press), 'unknown');
    if (!legacy) await refused(x.open(draft), 'duplicate_unresolved');
    const purger = x.d.host.port('purger');
    const all = await purger.gather([correction.draftId, next.draftId]);
    x.d.store.tx((tx) => purger.begin(tx, all, false));
    await purger.resume();
    // Previously the only surviving record of a correction was its completed action hold.
    if (legacy) x.d.store.tx((tx) => tx.prepare('DELETE FROM x_post_versions').run([]));
    await x.d.phone.snapshot();
    await x.process();
    const e = await refused(x.open(draft), 'duplicate_unresolved');
    assert.match(e.message, /on X’s website/);
    assert.equal(postings(x.x), 2);
  });

test('x.correction: a remote history joins an earlier edit to a recovered correction', async (t) => {
  const x = await xDesk(t);
  const first = x.x.add({ by: x.me, text: 'Friday.' });
  const second = x.x.edit(first.id, 'Saturday.');
  const correction = await x.post('Sunday.', { corrects: second.id });
  const latest = first.history[2] ?? assert.fail('no correction');
  const site = new Website(x);
  const press = site.press('At dawn.', { url: `${COMPOSE}?in_reply_to=${latest}` });
  assert.equal(site.after(press), 'unknown');
  const purger = x.d.host.port('purger');
  const all = await purger.gather([correction.draftId]);
  x.d.store.tx((tx) => purger.begin(tx, all, false));
  await purger.resume();
  x.d.store.tx((tx) => tx.prepare('DELETE FROM x_post_versions').run([]));
  const book = new Claims(systemClock);
  book.recover(x.d.store);
  const history = (id: string): string[] => x.d.store.readTx((r) => book.versionsOf(r, id));
  assert.deepEqual(history(latest), [second.id, latest]);

  // Reading through the daemon now reveals the first, external edit too.
  await x.d.phone.snapshot();
  await x.draft('At noon.', { answers: latest });
  assert.throws(() => site.press('At dusk.', { url: `${COMPOSE}?in_reply_to=${first.id}` }), isDoubt);
  for (const id of first.history) assert.deepEqual(history(id), first.history);
  assert.equal(postings(x.x), 1);
});

test('x.correction: overlapping and incomplete reads keep every known version in order', async (t) => {
  const x = await xDesk(t);
  const book = new Claims(systemClock);
  const ids = ['101', '102', '103', '104', '105'];
  const remember = (...history: string[]): void => x.d.store.tx((tx) => book.remember(tx, [history]));
  remember('102', '103');
  remember('104', '105');
  remember('101', '102', '104');
  remember('101', '102');
  remember('102', '104', '105');
  for (const id of ids) {
    const history = x.d.store.readTx((r) => book.versionsOf(r, id));
    assert.deepEqual(history, ids);
  }
});

test('x.correction: a completed correction joins two partial histories even before startup', async (t) => {
  const x = await xDesk(t);
  const first = x.x.add({ by: x.me, text: 'Friday.' });
  const second = x.x.edit(first.id, 'Saturday.');
  await x.post('Sunday.', { corrects: second.id });
  const third = first.history[2] ?? assert.fail('no correction');
  const last = x.x.edit(third, 'Monday.');
  const book = new Claims(systemClock);
  x.d.store.tx((tx) => {
    tx.prepare('DELETE FROM x_post_versions').run([]);
    book.remember(tx, [
      [first.id, second.id],
      [third, last.id],
    ]);
  });
  const history = (id: string): string[] => x.d.store.readTx((r) => book.versionsOf(r, id));
  assert.deepEqual(history(first.id), first.history);
  book.recover(x.d.store);
  for (const id of first.history) assert.deepEqual(history(id), first.history);
});

for (const startup of ['before', 'after'])
  test(`x.correction: a retained question reunites a split history ${startup} startup`, async (t) => {
    const x = await xDesk(t);
    const first = x.x.add({ by: x.me, text: 'Friday.' });
    const draft = await x.draft('At noon.', { answers: first.id });
    const second = x.x.edit(first.id, 'Saturday.');
    await x.post('Sunday.', { corrects: second.id });
    const latest = first.history[2] ?? assert.fail('no correction');
    const full = await x.draft('At dawn.', { answers: latest });
    const site = new Website(x);
    const press = site.press('At dusk.', { url: `${COMPOSE}?in_reply_to=${latest}` });
    assert.equal(site.after(press), 'unknown');
    // A full history survived in the draft, but the two ends of the receipt already share a group.
    const question = "SELECT context -> '$.shown.versions' AS ids FROM drafts WHERE id = ?";
    const [row] = x.d.rows(question, full.draftId);
    assert.deepEqual(JSON.parse(String(row?.['ids'])), first.history);
    x.d.store.tx((tx) => {
      const split = 'UPDATE x_post_versions SET original_id = ?, revision = ? WHERE post_id = ?';
      tx.prepare(split).run([second.id, 0, second.id]);
      tx.prepare(split).run([second.id, 1, latest]);
    });
    if (startup === 'before') {
      const book = new Claims(systemClock);
      for (const id of first.history) {
        assert.deepEqual(
          x.d.store.readTx((r) => book.versionsOf(r, id)),
          first.history,
        );
      }
      return;
    }
    await x.d.phone.snapshot();
    await x.process();
    await refused(x.open(draft), 'duplicate_unresolved');
  });

for (const live of [false, true]) {
  test(`x.correction: a split chain stays together across holds and restarts (live=${live})`, async (t) => {
    const x = await xDesk(t);
    const book = new Claims(systemClock);
    const ids = ['101', '102', '103', '104', '105'];
    if (live) book.recover(x.d.store);
    x.d.store.tx((tx) => {
      book.remember(tx, [
        ['101', '105'],
        ['102', '103', '104'],
      ]);
      const receipt = (edits: string, postId: string): void => {
        const ref = { from: 'action', ref: postId } as const;
        book.claim(tx, ref, x.account, { intentId: postId, textDigest: postId, edits });
        if (live) book.corrected(tx, edits, postId);
        book.end(tx, ref, 'posted', postId);
      };
      receipt('103', '104');
      receipt('102', '103');
      receipt('101', '102');
      const press = { from: 'browser', ref: 'press' } as const;
      book.claim(tx, press, null, { intentId: 'press', textDigest: 'tea', answers: '103' });
      book.doubt(tx, press);
    });
    checkRestarts(x, book, ids);
  });

  test(`x.correction: a known prefix stays before a restored chain (live=${live})`, async (t) => {
    await checkPrefix(await xDesk(t), live, false);
  });

  test(`x.correction: a partial draft keeps the indexed prefix and hold (live=${live})`, async (t) => {
    await checkPrefix(await xDesk(t), live, true);
  });

  test(`x.correction: a receipt joins interleaved prefixes and tails (live=${live})`, async (t) => {
    const x = await xDesk(t);
    const book = new Claims(systemClock);
    if (live) book.recover(x.d.store);
    x.d.store.tx((tx) => {
      book.remember(tx, [
        ['101', '103', '106'],
        ['102', '104', '105'],
      ]);
      const ref = { from: 'action', ref: 'edit' } as const;
      book.claim(tx, ref, x.account, { intentId: 'edit', textDigest: 'tea', edits: '103' });
      if (live) book.corrected(tx, '103', '104');
      book.end(tx, ref, 'posted', '104');
      const press = { from: 'browser', ref: 'press' } as const;
      book.claim(tx, press, null, { intentId: 'press', textDigest: 'coffee', answers: '102' });
      book.doubt(tx, press);
    });
    checkRestarts(x, book, ['101', '102', '103', '104', '105', '106']);
  });
}

async function checkPrefix(x: XDesk, live: boolean, partial: boolean): Promise<void> {
  const book = new Claims(systemClock);
  const draft = partial ? await x.draft('At noon.') : undefined;
  x.d.store.tx((tx) => book.remember(tx, [['101', '103', '104']]));
  if (draft !== undefined) retain(x, draft.draftId, ['102', '103']);
  if (live) book.recover(x.d.store);
  x.d.store.tx((tx) => {
    for (const [edits, postId] of [
      ['102', '103'],
      ['103', '104'],
    ] as const) {
      const ref = { from: 'action', ref: postId } as const;
      book.claim(tx, ref, x.account, { intentId: postId, textDigest: postId, edits });
      if (live) book.corrected(tx, edits, postId);
      book.end(tx, ref, 'posted', postId);
    }
    const press = { from: 'browser', ref: 'press' } as const;
    book.claim(tx, press, null, { intentId: 'press', textDigest: 'tea', answers: '102' });
    book.doubt(tx, press);
  });
  checkRestarts(x, book, ['101', '102', '103', '104']);
}

function retain(x: XDesk, draftId: string, versions: string[]): void {
  const save = "UPDATE drafts SET context = json_set(context, '$.shown', json(?)) WHERE id = ?";
  x.d.store.tx((tx) => tx.prepare(save).run([JSON.stringify({ versions }), draftId]));
}

for (const migrated of [false, true]) {
  test(`x.correction: one misordered group keeps its hold on restart (migrated=${migrated})`, async (t) => {
    const x = await xDesk(t);
    const book = new Claims(systemClock);
    const ids = [
      '9999999999999999999',
      '10000000000000000000',
      '10000000000000000001',
      '10000000000000000002',
    ] as const;
    const [a, b, c, d] = ids;
    retain(x, (await x.draft('At noon.')).draftId, migrated ? [a, d] : [b, c]);
    if (migrated) retain(x, (await x.draft('At dawn.')).draftId, [...ids]);
    x.d.store.tx((tx) => {
      const insert = tx.prepare(
        'INSERT INTO x_post_versions (post_id, original_id, revision, created_at) VALUES (?, ?, ?, 0)',
      );
      const order = migrated ? [a, d, b, c] : [b, c, d, a];
      for (const [i, id] of order.entries()) {
        insert.run([id, migrated ? a : b, migrated && i > 1 ? i - 1 : i]);
      }
      const receipt = (edits: string, postId: string): void => {
        const ref = { from: 'action', ref: postId } as const;
        book.claim(tx, ref, x.account, { intentId: postId, textDigest: postId, edits });
        book.end(tx, ref, 'posted', postId);
      };
      receipt(b, c);
      if (!migrated) receipt(c, d);
      const press = { from: 'browser', ref: 'press' } as const;
      book.claim(tx, press, null, { intentId: 'press', textDigest: 'tea', answers: b });
      book.doubt(tx, press);
    });
    checkRestarts(x, book, [...ids]);
  });
}

test('x.correction: recovery looks up just the affected histories and their receipts by index', async (t) => {
  const x = await xDesk(t);
  const book = new Claims(systemClock);
  retain(x, (await x.draft('At noon.')).draftId, ['101', '104']);
  x.d.store.tx((tx) => {
    book.remember(tx, [
      ['101', '104', '102', '103'],
      ['202', '203', '201'],
      ['301', '302'],
    ]);
    for (const [edits, postId] of [
      ['202', '203'],
      ['301', '302'],
    ] as const) {
      const ref = { from: 'action', ref: postId } as const;
      book.claim(tx, ref, x.account, { intentId: postId, textDigest: postId, edits });
      book.end(tx, ref, 'posted', postId);
    }
  });
  const plans = (): string[][] =>
    x.d.store.readTx((r) => {
      const queries: string[][] = [];
      const seen = {
        prepare(sql: string) {
          const plan = r.prepare(`EXPLAIN QUERY PLAN ${sql}`).all();
          queries.push(plan.map((row) => String(row['detail'])));
          return r.prepare(sql);
        },
      };
      assert.deepEqual(new Claims(systemClock).versionsOf(seen, '101'), ['101', '102', '103', '104']);
      return queries;
    });
  const first = plans();
  for (const plan of first.slice(0, 2)) {
    assert.ok(
      plan.some((line) => line.includes('USING INDEX x_post_history')),
      plan.join('\n'),
    );
    const scans = plan.filter((line) => /^SCAN (a|b|x_post_versions)\b/.test(line));
    assert.deepEqual(scans, []);
  }
  const receipts = (queries: string[][]): number =>
    queries.flat().filter((line) => line.includes('SEARCH x_holds USING INDEX x_holds_by_post')).length;
  assert.equal(receipts(first), 2, first.flat().join('\n'));
  book.recover(x.d.store);
  assert.equal(receipts(plans()), 0);
});

test('x.correction: partial drafts interleave with indexed edits up to the history limit', async (t) => {
  const x = await xDesk(t);
  const book = new Claims(systemClock);
  const ids = [
    '98',
    '99',
    '100',
    '10000000000000000001',
    '10000000000000000002',
    '10000000000000000003',
  ] as const;
  const [a, b, c, d, e, f] = ids;
  x.d.store.tx((tx) => book.remember(tx, [[a, c, e]]));
  retain(x, (await x.draft('At noon.')).draftId, [b, c, d, f]);
  retain(x, (await x.draft('At dawn.')).draftId, [...ids, '777']);
  retain(x, (await x.draft('At dusk.')).draftId, [a, '888', '123456789012345678901']);
  const check = (): void =>
    x.d.store.readTx((r) => {
      for (const id of ids) assert.deepEqual(book.versionsOf(r, id), ids);
      for (const id of ['777', '888']) assert.deepEqual(book.versionsOf(r, id), [id]);
    });
  check();
  book.recover(x.d.store);
  check();
});

function checkRestarts(x: XDesk, book: Claims, ids: string[]): void {
  const check = (claims: Claims): void =>
    x.d.store.readTx((r) => {
      for (const id of ids) {
        assert.deepEqual(claims.versionsOf(r, id), ids);
        const like = { intentId: 'reply', textDigest: 'cake', answers: id };
        assert.throws(() => claims.mustBeFree(r, like, null), isDoubt);
      }
    });
  check(book);
  for (let i = 0; i < 2; i++) {
    const restarted = new Claims(systemClock);
    restarted.recover(x.d.store);
    check(restarted);
  }
}
