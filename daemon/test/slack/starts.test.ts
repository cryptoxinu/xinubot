import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { changeRow } from '../../src/connections/rows.ts';
import { setAccess } from '../../src/connectors/slack/access.ts';
import { oldestLook } from '../../src/connectors/slack/source.ts';
import type { Automation, Trigger } from '../../src/scheduler/automation.ts';
import { type FoundFiring, type Watch, findSource } from '../../src/scheduler/triggers/port.ts';
import { DANA, KIM, OWNER } from '../support/fake-slack/index.ts';
import { type SlackTest, slackStart } from '../support/slack-start.ts';
import { randomFrom } from '../support/temp-store.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** One automation that waits for Slack, asked as the watcher of the triggers asks it. */
class SlackWatch {
  state: Json | null;
  readonly got: FoundFiring[] = [];
  readonly watch: Watch;
  readonly #x: SlackTest;

  constructor(x: SlackTest, account: string, filter: JsonObject[]) {
    this.#x = x;
    const trigger = { kind: 'message', account, filter } as unknown as Trigger;
    this.watch = {
      ...{ bot: 'primary', slug: 'on-slack', member: 0, trigger, space: 'work' },
      a: { slug: 'on-slack', name: 'On Slack', trigger } as unknown as Automation,
    };
    x.read((r) => this.source.check?.(r, this.watch));
    this.state = x.read((r) => this.source.begin?.(r, this.watch) ?? null);
  }
  get source() {
    return findSource('message:slack') ?? assert.fail('nobody looks at Slack');
  }
  async look(): Promise<string[]> {
    await this.#x.clock.advance(MINUTE);
    const found = await this.#x.soon(this.source.poll(this.watch, this.state, new AbortController().signal));
    this.state = found.state;
    this.got.push(...found.firings);
    return found.firings.map((f) => f.key);
  }
  still = (when: 'start' | 'delivery') =>
    this.#x.read((r) =>
      this.source.recheck?.(
        r,
        this.watch,
        this.got.map((f) => f.key),
        when,
      ),
    );
}
const ANY = [{ field: 'authenticated', op: 'equals', value: 'true' }];
const ready = async (t: TestContext, filter: JsonObject[] = ANY) => {
  const x = await slackStart(t);
  const account = await x.link();
  x.there.say('C0TEAM', DANA, 'Of old', { at: x.clock.now() - DAY });
  x.may(account, 'starts_work', true);
  const w = new SlackWatch(x, account, filter);
  await w.look();
  return { x, account, w };
};
const noticesOf = (x: SlackTest): string[] =>
  x.cards('notice').flatMap((c) => (c.body['code'] === 'slack_gap' ? [JSON.stringify(c.body['text'])] : []));

test('slack.watch: a filter finds the words around a hidden code alone', async (t) => {
  const { x, account, w } = await ready(t, [{ field: 'text', op: 'contains', value: '482913' }]);
  const plain = new SlackWatch(x, account, [{ field: 'text', op: 'contains', value: 'Bring the key' }]);
  await plain.look();
  const said = x.there.say('C0TEAM', DANA, 'Your login code is 482913. Bring the key.');
  assert.deepEqual(await w.look(), []);
  assert.deepEqual(await plain.look(), [`slack:${account}:C0TEAM:${said.ts}`]);
});

test('slack.trigger_table: a message starts the work once, and an edit, a reaction, a notice or a word of the owner nothing', async (t) => {
  const { x, account, w } = await ready(t);
  assert.equal(w.got.length, 0, 'what was there before is no news');
  const said = x.there.say('C0TEAM', DANA, 'Where is the key?');
  const key = `slack:${account}:C0TEAM:${said.ts}`;
  assert.deepEqual(await w.look(), [key]);
  const [firing] = w.got;
  assert.deepEqual(firing?.labels, {
    ...{ spaces: ['work'], private: true, untrusted: true, privateSources: [`${account}/C0TEAM`] },
  });
  assert.deepEqual((firing.event as JsonObject)['ref'], {
    ...{ channel: 'slack', account, conversation: 'C0TEAM', threadTs: said.ts, ts: said.ts },
  });
  const cases: [what: string, change: () => void, starts: number][] = [
    ['nothing', () => undefined, 0],
    ['edited', () => void Object.assign(said, { text: 'Where is my key?', edited: true }), 0],
    [
      'a reaction',
      () => void x.there.reactions.push({ room: 'C0TEAM', ts: said.ts, name: 'eyes', user: KIM }),
      0,
    ],
    ['somebody joined', () => void x.there.say('C0TEAM', KIM, 'joined', { subtype: 'channel_join' }), 0],
    ['the owner writes', () => void x.there.say('C0TEAM', OWNER, 'On the desk.', { thread: said.ts }), 0],
    ['a reply in the thread', () => void x.there.say('C0TEAM', KIM, 'I have it.', { thread: said.ts }), 1],
    ['a direct message', () => void x.there.say('D0DANA', DANA, 'Thanks'), 1],
    ['a program says it', () => void x.there.say('C0TEAM', 'U0ANN', 'Built.', { subtype: 'bot_message' }), 1],
    ['where the owner is not', () => void x.there.say('C0ELSE', KIM, 'Psst'), 0],
  ];
  for (const [what, change, starts] of cases) {
    change();
    assert.equal((await w.look()).length, starts, what);
  }
  assert.equal(new Set(w.got.map((f) => f.key)).size, w.got.length);
  assert.deepEqual(x.there.writes(), []);
});

test('slack.trigger_table: a filter by who, where and whether the owner is named', async (t) => {
  const named = [
    { field: 'mentions_owner', op: 'equals', value: 'true' },
    { field: 'channel', op: 'equals', value: '#planning' },
    { field: 'from', op: 'equals', value: DANA },
  ];
  const { x, w } = await ready(t, named);
  x.there.say('C0PLAN', DANA, 'For nobody');
  x.there.say('C0PLAN', KIM, 'For <@U0SAM>, of Kim');
  x.there.say('C0TEAM', DANA, 'For <@U0SAM>, elsewhere');
  // Everybody is called, and the owner is not named.
  x.there.say('C0PLAN', DANA, '<!here> lunch');
  x.there.say('C0PLAN', DANA, 'the words @Sam Doe (U0SAM) alone');
  const one = x.there.say('C0PLAN', DANA, 'For <@U0SAM>');
  assert.deepEqual(
    (await w.look()).map((k) => k.split(':').at(-1)),
    [one.ts],
  );
});

test('slack.socket_gap: what came while Slack was away starts the work once it is back, in the order of its time', async (t) => {
  const { x, w } = await ready(t);
  x.there.refuse({ status: 503 }, { times: 1000 });
  const a = x.there.say('C0TEAM', DANA, 'One');
  await assert.rejects(w.look(), /cannot be reached/);
  const b = x.there.say('D0DANA', DANA, 'Two');
  await assert.rejects(w.look(), /cannot be reached/);
  x.there.refusals.length = 0;
  assert.deepEqual(
    (await w.look()).map((k) => k.split(':').at(-1)),
    [a.ts, b.ts],
  );
  assert.deepEqual(await w.look(), []);
});

test('slack.socket_gap: over fifty broken lines every message starts the work once', async (t) => {
  const { x, account, w } = await ready(t);
  const random = randomFrom(22);
  const rooms = ['C0TEAM', 'C0PLAN', 'D0DANA'] as const;
  const said: string[] = [];
  const roots = new Map<string, string>();
  let failed = 0;
  for (let n = 0; n < 50; n += 1) {
    const room = rooms[random(rooms.length)] ?? 'C0TEAM';
    const thread = random(3) === 0 ? roots.get(room) : undefined;
    const { ts } = x.there.say(room, DANA, `Number ${n}`, thread === undefined ? {} : { thread });
    if (thread === undefined) roots.set(room, ts);
    said.push(`slack:${account}:${room}:${ts}`);
    x.there.breaks(random);
    await w.look().catch((e: unknown) => {
      assert.match(String(e), /cannot be reached/);
      failed += 1;
    });
    x.there.mends();
  }
  for (let n = 0; n < 3; n += 1) await w.look();
  assert.ok(failed > 5 && failed < 45, `${failed} looks came to nothing`);
  assert.deepEqual(w.got.map((f) => f.key).toSorted(), said.toSorted());
});

test('slack.poll_fallback: with more than can be read the owner is told of which times nothing started', async (t) => {
  const { x, w } = await ready(t);
  // There is a chat in which the owner can read of it.
  x.thread();
  for (let n = 0; n < 1500; n += 1) x.there.say('C0TEAM', DANA, `Number ${n}`);
  const keys = await w.look();
  assert.ok(keys.length > 0 && keys.length < 1500, `${keys.length}`);
  assert.equal(noticesOf(x).length, 1);
  assert.match(noticesOf(x)[0] ?? '', /More was written in Slack than could be looked at.*“team”/);
});

test('slack.poll_fallback: a new reply starts the work once, however much was written after its thread began', async (t) => {
  const { x, w, account } = await ready(t);
  const now = x.clock.now();
  const old = x.there.say('C0TEAM', DANA, 'Who has the key?', { at: now - 6 * DAY });
  // A look reads the newest 200 of them, and goes back to 1,000 others.
  for (let n = 0; n < 2000; n += 1)
    x.there.say('C0TEAM', KIM, `Number ${n}`, { at: now - 5 * DAY + n * MINUTE });
  assert.deepEqual(await w.look(), [], 'none of them is news');
  const said = x.there.say('C0TEAM', DANA, 'Still nobody?', { thread: old.ts });
  const key = `slack:${account}:C0TEAM:${said.ts}`;
  for (let n = 0; n < 6; n += 1) await w.look();
  assert.deepEqual([...new Set(w.got.map((f) => f.key))], [key]);
  // Later there is little enough for one look again, and what was said in the meantime is not lost.
  const { posts } = x.there.rooms.get('C0TEAM') ?? assert.fail();
  const next = x.there.say('C0TEAM', KIM, 'I have it.', { thread: old.ts });
  await w.look();
  posts.splice(0, posts.length, ...posts.filter((p) => !p.text.startsWith('Number')));
  await w.look();
  await w.look();
  assert.deepEqual([...new Set(w.got.map((f) => f.key))], [key, `slack:${account}:C0TEAM:${next.ts}`]);
  assert.deepEqual(noticesOf(x), []);
});

test('slack.poll_fallback: in a thread of more replies than are read at once each new one starts the work', async (t) => {
  const { x, w } = await ready(t);
  const now = x.clock.now();
  const old = x.there.say('C0TEAM', DANA, 'Who has the key?', { at: now - 6 * DAY });
  const reply = (n: number, at?: number) =>
    x.there.say('C0TEAM', KIM, `Reply ${n}`, { thread: old.ts, ...(at === undefined ? {} : { at }) });
  for (let n = 0; n < 1100; n += 1) reply(n, now - 5 * DAY + n * MINUTE);
  assert.deepEqual(await w.look(), []);
  for (let n = 0; n < 1100; n += 1) reply(1100 + n);
  for (let n = 0; n < 4; n += 1) await w.look();
  assert.equal(new Set(w.got.map((f) => f.key)).size, 1100);
  assert.deepEqual(noticesOf(x), []);
});

test('slack.poll_fallback: in a workspace of 90 conversations each one is looked at in turn, direct messages first', async (t) => {
  const x = await slackStart(t);
  for (let n = 0; n < 90; n += 1) x.there.room(`C1${n}`, `room-${n}`, [OWNER, DANA]);
  const account = await x.link();
  x.may(account, 'starts_work', true);
  const w = new SlackWatch(x, account, ANY);
  await w.look();
  for (let n = 0; n < 90; n += 1) x.there.say(`C1${n}`, DANA, `In ${n}`);
  for (let n = 0; n < 6 && w.got.length < 90; n += 1) await w.look();
  assert.equal(new Set(w.got.map((f) => f.key)).size, 90);
});

test('slack.oldest_read: with more conversations than one look reads, the time of the one read longest ago is known', async (t) => {
  const x = await slackStart(t);
  for (let n = 0; n < 90; n += 1) x.there.room(`C1${n}`, `room-${n}`, [OWNER, DANA]);
  const account = await x.link();
  x.may(account, 'starts_work', true);
  const w = new SlackWatch(x, account, ANY);
  const oldest = (): number =>
    oldestLook(JSON.stringify(w.state)) ?? assert.fail('nobody can say when anything was read');
  assert.equal(oldestLook(JSON.stringify(w.state)), null, 'nothing was looked at yet');
  const began = x.clock.now();
  await w.look();
  assert.ok(oldest() <= began, 'most of them wait for their turn');
  for (let n = 0; n < 2; n += 1) await w.look();
  const [first, now] = [oldest(), x.clock.now()];
  assert.ok(first > began && now - first <= 3 * MINUTE, `${now - first} ms after three looks`);

  // Quiet ones count as read too, and while Slack does not answer the time stands still.
  await w.look();
  const before = oldest();
  assert.ok(before > first);
  // The first line that breaks stays broken for as long as a reading is tried again.
  x.there.breaks((below) => (below === 3 ? 2 : 0));
  await assert.rejects(w.look());
  assert.equal(oldest(), before);
  x.there.mends();
  // One that is new here was not missed in the hour before.
  await x.clock.advance(60 * MINUTE);
  for (let n = 0; n < 3; n += 1) await w.look();
  x.there.room('C2NEW', 'new', [OWNER, DANA]);
  await w.look();
  assert.ok(x.clock.now() - oldest() <= 5 * MINUTE);
});

test('slack.trigger_table: switched off, closed or deleted before the work, a message starts nothing', async (t) => {
  const { x, account, w } = await ready(t);
  const said = x.there.say('C0TEAM', DANA, 'Where is the key?');
  await w.look();
  assert.equal(w.still('start')?.keys.length, 1);
  const asked = () => {
    const keys = w.got.map((f) => f.key);
    const said = w.source.confirm?.(w.watch, keys, new AbortController().signal);
    return x.soon(said ?? assert.fail('nobody looks at a message once more'));
  };
  assert.equal((await asked()).keys.length, 1);
  const { posts } = x.there.rooms.get('C0TEAM') ?? assert.fail();
  posts.splice(posts.indexOf(said), 1);
  assert.deepEqual((await asked()).keys, []);
  x.tx((tx) => setAccess(tx, x.clock, account, 'C0TEAM', 'none'));
  assert.deepEqual(w.still('start')?.keys, []);
  x.tx((tx) => setAccess(tx, x.clock, account, 'C0TEAM', 'read'));
  x.may(account, 'starts_work', null);
  assert.deepEqual(w.still('start')?.keys, []);
  const before = x.there.asked.length;
  assert.deepEqual(await w.look(), []);
  assert.equal(x.there.asked.length, before, 'while it is off nothing is asked');
  assert.throws(
    () => x.read((r) => w.source.mustBeAllowed?.(r, w.watch)),
    /start no work until you switch that on/,
  );
});

test('slack.list_limit: a trigger names an id outside the list and records the cut on wider watches', async (t) => {
  const x = await slackStart(t);
  for (let n = 0; n < 2001; n += 1) x.there.room(`C8${n}`, `room-${n}`, [OWNER, DANA]);
  const account = await x.link();
  x.may(account, 'starts_work', true);
  const w = new SlackWatch(x, account, [{ field: 'channel', op: 'equals', value: 'C82000' }]);
  await w.look();
  const m = x.there.say('C82000', DANA, 'Over here');
  assert.deepEqual(await w.look(), [`slack:${account}:C82000:${m.ts}`]);
  const wide = new SlackWatch(x, account, ANY);
  await wide.look();
  assert.equal((wide.state as JsonObject)['incomplete'], true);
});

test('slack.joined: joining and reopening do not replay a backlog, a new direct message still fires', async (t) => {
  const { x, account, w } = await ready(t);
  x.there.room('C0LATE', 'new', [OWNER, DANA]);
  x.there.say('C0LATE', DANA, 'Before joining');
  x.there.room('D0KIM', '', [OWNER, KIM]);
  const one = x.there.say('D0KIM', KIM, 'Hello');
  assert.deepEqual(await w.look(), [`slack:${account}:D0KIM:${one.ts}`]);
  x.tx((tx) => setAccess(tx, x.clock, account, 'C0TEAM', 'none'));
  x.there.say('C0TEAM', DANA, 'While closed');
  await x.clock.advance(1000);
  x.tx((tx) => setAccess(tx, x.clock, account, 'C0TEAM', 'read'));
  await x.clock.advance(1000);
  const next = x.there.say('C0TEAM', DANA, 'After reopening');
  assert.deepEqual(await w.look(), [`slack:${account}:C0TEAM:${next.ts}`]);
  assert.deepEqual(await w.look(), []);
});

test('slack.limited: one refusal leaves other work intact, reports the room and keeps its place', async (t) => {
  const { x, account, w } = await ready(t);
  x.thread();
  const missed = x.there.say('C0TEAM', DANA, 'Wait for me');
  const ok = x.there.say('D0DANA', DANA, 'Now');
  x.there.before = (method) => {
    if (method === 'conversations.history' && x.there.asked.at(-1)?.args['channel'] === 'C0TEAM')
      x.there.refuse({ error: 'channel_is_limited_access' });
  };
  assert.deepEqual(await w.look(), [`slack:${account}:D0DANA:${ok.ts}`]);
  assert.deepEqual(await w.look(), []);
  assert.equal(noticesOf(x).length, 1);
  assert.match(noticesOf(x)[0] ?? '', /team/);
  x.there.mends();
  assert.deepEqual(await w.look(), [`slack:${account}:C0TEAM:${missed.ts}`]);
  assert.deepEqual(await w.look(), []);
});

test('slack.names: a busy directory never blocks reading and the next look fills the missing names', async (t) => {
  const { x, account, w } = await ready(t);
  for (let n = 0; n < 150; n += 1) {
    const id = `U9${n}`;
    x.there.add({ id, name: `Person ${n}` });
    x.there.room(`D9${n}`, '', [OWNER, id]);
  }
  const list = async () => x.soon(x.slackPort.connector.channels(x.account(account), '', 200));
  const first = await list();
  assert.equal(first.length, 153);
  assert.ok(first.some((of) => of.name === of.id));
  const m = x.there.say('D0DANA', DANA, 'Hello');
  assert.deepEqual(await w.look(), [`slack:${account}:D0DANA:${m.ts}`]);
  assert.ok((await list()).every((of) => of.name !== of.id));
  assert.equal(x.there.asked.filter((a) => a.method === 'users.info' && a.args['user'] === 'U90').length, 1);
});

test('slack.catch_up: a burst continues from the unread range, without replay or dropping later messages', async (t) => {
  const { x, account, w } = await ready(t);
  const keys = Array.from(
    { length: 1500 },
    (_, n) => `slack:${account}:C0TEAM:${x.there.say('C0TEAM', DANA, `Message ${n}`).ts}`,
  );
  await w.look();
  keys.push(`slack:${account}:C0TEAM:${x.there.say('C0TEAM', DANA, 'Later').ts}`);
  await w.look();
  await w.look();
  assert.deepEqual(w.got.map((f) => f.key).sort(), keys.sort());
});

test('slack.reopen: a look while closed does not discard the first new post after reopening', async (t) => {
  const { x, account, w } = await ready(t);
  x.tx((tx) => setAccess(tx, x.clock, account, 'C0TEAM', 'none'));
  x.there.say('C0TEAM', DANA, 'While closed');
  assert.deepEqual(await w.look(), []);
  x.tx((tx) => setAccess(tx, x.clock, account, 'C0TEAM', 'read'));
  await x.clock.advance(1000);
  const next = x.there.say('C0TEAM', DANA, 'After reopening');
  assert.deepEqual(await w.look(), [`slack:${account}:C0TEAM:${next.ts}`]);
});

test('slack.named_limit: a temporary refusal of a named lookup preserves its unread place', async (t) => {
  const { x, account, w } = await ready(t, [{ field: 'channel', op: 'equals', value: 'C0TEAM' }]);
  x.thread();
  const item = x.there.say('C0TEAM', DANA, 'Notice me');
  x.there.refuse({ error: 'channel_is_limited_access' }, { when: /conversations\.info/ });
  assert.deepEqual(await w.look(), []);
  const notices = noticesOf(x);
  assert.deepEqual(await w.look(), [`slack:${account}:C0TEAM:${item.ts}`]);
  assert.match(notices[0] ?? '', /C0TEAM/);
  assert.deepEqual(await w.look(), []);
});

for (const named of [true, false]) {
  test(`slack.incomplete: a ${named ? 'named' : 'workspace'} watch keeps its unread position`, async (t) => {
    const filter = named ? [{ field: 'channel', op: 'equals', value: 'C0TEAM' }] : ANY;
    const { x, account, w } = await ready(t, filter);
    x.thread();
    const place = () => (w.state as { places: JsonObject }).places['C0TEAM'];
    const before = place();
    assert.equal(typeof before, 'string');
    const item = x.there.say('C0TEAM', DANA, 'Notice me');
    const answer = (valid: boolean) => {
      const channel = valid ? { id: 'C0TEAM', is_member: true } : { id: 'C0TEAM' };
      const channels = [valid ? channel : { name: 'team' }, { id: 'C0PLAN' }, { id: 'D0DANA', is_im: true }];
      const method = named ? 'conversations.info' : 'users.conversations';
      x.web.set(`slack.com/api/${method}`, {
        type: 'application/json',
        body: JSON.stringify({ ok: true, ...(named ? { channel } : { channels }) }),
      });
    };
    answer(false);
    assert.deepEqual(await w.look(), []);
    assert.equal(place(), before);
    answer(true);
    assert.deepEqual(await w.look(), [`slack:${account}:C0TEAM:${item.ts}`]);
    assert.deepEqual(await w.look(), []);
  });
}

test('slack.slices: older replies on both sides of a burst boundary survive pending looks', async (t) => {
  const { x, account, w } = await ready(t);
  const now = x.clock.now();
  const root = x.there.say('C0TEAM', DANA, 'Question', { at: now - 3 * DAY });
  for (let n = 0; n < 700; n += 1) x.there.say('C0TEAM', OWNER, 'Old', { at: now - 2 * DAY + n });
  const reply = () => x.there.say('C0TEAM', KIM, 'Answer', { thread: root.ts }).ts;
  const expected = [reply()];
  for (let n = 0; n < 1500; n += 1) x.there.say('C0TEAM', OWNER, 'Update');
  expected.push(reply());
  await w.look();
  expected.push(reply());
  for (let n = 0; n < 5; n += 1) await w.look();
  assert.deepEqual(
    w.got.map((f) => f.key).sort(),
    expected.map((ts) => `slack:${account}:C0TEAM:${ts}`),
  );
});

async function reopenedWatch(t: TestContext) {
  const { x, w, account } = await ready(t);
  x.tx((tx) => setAccess(tx, x.clock, account, 'C0TEAM', 'none'));
  x.tx((tx) => setAccess(tx, x.clock, account, 'C0TEAM', 'write'));
  await x.clock.advance(1000);
  const settings = () => {
    const { conversations, reopened } = x.account(account).config;
    return { conversations, reopened };
  };
  return { x, w, account, settings };
}

test('slack.defer: only the temporarily refused key waits for confirmation', async (t) => {
  const { x, w, settings } = await reopenedWatch(t);
  const before = settings();
  x.there.say('C0TEAM', DANA, 'First');
  x.there.say('D0DANA', DANA, 'Second');
  const keys = await w.look();
  assert.equal(keys.length, 2);
  const confirm = () =>
    x.soon(w.source.confirm?.(w.watch, keys, new AbortController().signal) ?? assert.fail());
  for (const when of [/conversations\.info/, /conversations\.replies/]) {
    x.there.refuse({ error: 'channel_is_limited_access' }, { when });
    const got = await confirm();
    assert.deepEqual(got.keys, keys.slice(1));
    assert.deepEqual(got.later, keys.slice(0, 1));
    assert.deepEqual(settings(), before);
    assert.deepEqual((await confirm()).keys, keys);
  }
});

for (const method of ['conversations.info', 'conversations.replies']) {
  for (const stop of ['cancel', 'pause', 'sign-in', 'switch off']) {
    test(`slack.confirm_late: an answer of ${method} after ${stop} counts for nothing`, async (t) => {
      const { x, w, account, settings } = await reopenedWatch(t);
      x.there.say('C0TEAM', DANA, 'Question');
      const keys = await w.look();
      assert.equal(keys.length, 1);
      const before = settings();
      const controller = new AbortController();
      const room = x.there.rooms.get('C0TEAM') ?? assert.fail();
      if (method === 'conversations.info') room.members = [DANA];
      else x.there.refuse({ error: 'not_in_channel' }, { when: /conversations\.replies/ });
      x.there.before = (asked) => {
        if (asked !== method) return;
        if (stop === 'cancel') controller.abort();
        if (stop === 'pause') x.tx((tx) => changeRow(tx, x.clock, account, { paused: true }));
        if (stop === 'sign-in') x.tx((tx) => changeRow(tx, x.clock, account, { binding: 22 }));
        if (stop === 'switch off') x.may(account, 'starts_work', null);
      };
      const check = w.source.confirm?.(w.watch, keys, controller.signal) ?? assert.fail();
      await assert.rejects(x.soon(check));
      // That the owner has left the room holds, whether or not anything waits for its messages now.
      if (stop !== 'switch off') assert.deepEqual(settings(), before);
    });
  }
}

test('slack.confirm_membership: only an unresolved message waits after the watch advances', async (t) => {
  const { x, w, account } = await ready(t);
  const post = (id: string) => `slack:${account}:${id}:${x.there.say(id, DANA, 'Question').ts}`;
  const pending = post('C0TEAM');
  const left = post('C0PLAN');
  const here = post('D0DANA');
  const keys = await w.look();
  assert.deepEqual(keys, [pending, left, here]);
  assert.deepEqual(await w.look(), []);
  let resolved = false;
  x.web.set('slack.com/api/conversations.info', (_, r) => {
    const id = new URL(r.path, 'https://slack.com').searchParams.get('channel');
    const channel = id === 'C0TEAM' && !resolved ? { id } : { id, is_member: id !== 'C0PLAN' };
    return { type: 'application/json', body: JSON.stringify({ ok: true, channel }) };
  });
  const confirm = (wanted: readonly string[]) =>
    x.soon(w.source.confirm?.(w.watch, wanted, new AbortController().signal) ?? assert.fail());
  const first = await confirm(keys);
  assert.deepEqual(first.keys, [here]);
  assert.deepEqual(first.later, [pending]);
  resolved = true;
  assert.deepEqual((await confirm(first.later)).keys, [pending]);
  assert.deepEqual(await w.look(), []);
});

test('slack.first_open: the first readable look begins at reopening', async (t) => {
  const x = await slackStart(t);
  const account = await x.link();
  x.may(account, 'starts_work', true);
  x.tx((tx) => setAccess(tx, x.clock, account, 'C0TEAM', 'none'));
  const w = new SlackWatch(x, account, ANY);
  await w.look();
  x.there.say('C0TEAM', DANA, 'Before');
  await x.clock.advance(1000);
  x.tx((tx) => setAccess(tx, x.clock, account, 'C0TEAM', 'read'));
  await x.clock.advance(1000);
  const m = x.there.say('C0TEAM', DANA, 'After');
  assert.deepEqual(await w.look(), [`slack:${account}:C0TEAM:${m.ts}`]);
});

test('slack.active_roots: a watch checkpoints replies before the minute runs out', async (t) => {
  const { x, account, w } = await ready(t, [{ field: 'channel', op: 'equals', value: 'C0TEAM' }]);
  const expected = Array.from({ length: 51 }, () => {
    const root = x.there.say('C0TEAM', OWNER, 'Question');
    const reply = x.there.say('C0TEAM', KIM, 'Answer', { thread: root.ts });
    return `slack:${account}:C0TEAM:${reply.ts}`;
  });
  await w.look();
  assert.ok(w.got.length > 0 && w.got.length <= 50);
  const post = x.there.say('C0TEAM', DANA, 'Another message');
  expected.push(`slack:${account}:C0TEAM:${post.ts}`);
  await w.look();
  await w.look();
  assert.deepEqual(w.got.map((f) => f.key).sort(), expected.sort());
  assert.equal(x.there.asked.filter((a) => a.method === 'conversations.replies').length, 51);
});

test('slack.rejoin: a named watch forgets the old opening when membership ends', async (t) => {
  const { x, account, w } = await ready(t, [{ field: 'channel', op: 'equals', value: 'C0TEAM' }]);
  x.tx((tx) => setAccess(tx, x.clock, account, 'C0TEAM', 'none'));
  x.tx((tx) => setAccess(tx, x.clock, account, 'C0TEAM', 'read'));
  await w.look();
  const room = x.there.rooms.get('C0TEAM') ?? assert.fail();
  room.members = [DANA];
  await w.look();
  x.there.say('C0TEAM', DANA, 'While away');
  room.members.push(OWNER);
  assert.deepEqual(await w.look(), []);
  const next = x.there.say('C0TEAM', DANA, 'Welcome back');
  assert.deepEqual(await w.look(), [`slack:${account}:C0TEAM:${next.ts}`]);
});

test('slack.rejoin: after a way back a channel starts from then on, and a direct message that was closed goes on where it was', async (t) => {
  const { x, account, w } = await ready(t);
  const read = x.there.say('D0DANA', DANA, 'Read before');
  assert.deepEqual(await w.look(), [`slack:${account}:D0DANA:${read.ts}`]);
  const rooms = ['C0TEAM', 'D0DANA'].map((id) => x.there.rooms.get(id) ?? assert.fail());
  for (const room of rooms) room.members = [DANA];
  assert.deepEqual(await w.look(), []);
  x.there.say('C0TEAM', DANA, 'While away');
  // What is written in a closed direct message opens it again.
  const opens = x.there.say('D0DANA', DANA, 'Are you there?');
  for (const room of rooms) room.members.push(OWNER);
  assert.deepEqual(await w.look(), [`slack:${account}:D0DANA:${opens.ts}`]);
  const next = x.there.say('C0TEAM', DANA, 'Welcome back');
  assert.deepEqual(await w.look(), [`slack:${account}:C0TEAM:${next.ts}`]);
});

test('slack.rejoin_refused: a refusal after departure cannot restore a named watch position', async (t) => {
  const { x, account, w } = await ready(t, [{ field: 'channel', op: 'equals', value: 'C0TEAM' }]);
  const room = x.there.rooms.get('C0TEAM') ?? assert.fail();
  room.members = [DANA];
  assert.deepEqual(await w.look(), []);
  x.there.say('C0TEAM', DANA, 'While away');
  x.there.refuse({ error: 'channel_is_limited_access' }, { when: /conversations\.info/ });
  assert.deepEqual(await w.look(), []);
  x.there.say('C0TEAM', DANA, 'Still away');
  room.members.push(OWNER);
  assert.deepEqual(await w.look(), []);
  const next = x.there.say('C0TEAM', DANA, 'Welcome back');
  assert.deepEqual(await w.look(), [`slack:${account}:C0TEAM:${next.ts}`]);
});

async function competing(t: TestContext, count: number): Promise<void> {
  const { x, account, w } = await ready(t);
  const threads = (id: string, size: number) =>
    Array.from({ length: size }, () => {
      const root = x.there.say(id, OWNER, 'Question');
      const reply = x.there.say(id, DANA, 'Answer', { thread: root.ts });
      return `slack:${account}:${id}:${reply.ts}`;
    });
  const look = async () => {
    const before = x.there.asked.length;
    const keys = await w.look();
    const calls = x.there.asked.slice(before);
    for (const method of ['conversations.history', 'conversations.replies'])
      assert.ok(calls.filter((a) => a.method === method).length <= 50, method);
    return keys;
  };
  const team = threads('C0TEAM', count);
  assert.equal((await look()).length, 50);
  const expected = [...team];
  for (let n = 0; n < 3; n += 1) {
    expected.push(...threads('D0DANA', 50));
    const posts = ['C0TEAM', 'D0DANA'].map(
      (id) => `slack:${account}:${id}:${x.there.say(id, DANA, 'Update').ts}`,
    );
    expected.push(...posts);
    const keys = await look();
    for (const post of posts) assert.ok(keys.includes(post));
  }
  const seen = new Set(w.got.map((f) => f.key));
  assert.ok(
    team.every((key) => seen.has(key)),
    'the interrupted reply must not wait for the DM to go quiet',
  );
  for (let n = 0; n < 3; n += 1) await look();
  assert.deepEqual(w.got.map((f) => f.key).sort(), expected.sort());
}

test('slack.competing_roots: a busy DM leaves a turn for interrupted replies and new posts', (t) =>
  competing(t, 51));

test('slack.competing_roots: a full minute of pending replies leaves both rooms their posts', (t) =>
  competing(t, 101));
