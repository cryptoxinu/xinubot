import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { newKey } from '@xinu/proto/keys';
import { LOCK } from '../../src/unlock/open.ts';
import { Requests } from '../../src/unlock/requests.ts';
import { Sessions, orderText } from '../../src/unlock/sessions.ts';
import { DEVICE } from '../support/temp-store.ts';
import { grantLimit } from '../../src/connectors/shared/send-guard.ts';
import { setUnattendedGate } from '../../src/policy/registries.ts';
import type { Claim, MetricClaims } from '../../src/voices/claims.ts';
import type { Draft } from '../../src/voices/types.ts';
import type { FixtureThread } from '../fakes/fixture-channel.ts';
import { rest } from '../support/engine-start.ts';
import { fakeModule } from '../support/fake-start.ts';
import {
  HOUR,
  IF_ALLOWED,
  account,
  actions,
  again,
  answer,
  codeOf,
  everything,
  lost,
  signed,
  told,
  uses,
  waiting,
  withThread,
} from '../support/if-allowed.ts';
import { MIRA, type OutboundTest, UNDO_MS, WORDS, outboundStart, toMira } from '../support/outbound-start.ts';
import { crashAt } from '../support/race.ts';

/** The key of the owner's setting for every send of every bot. */
const SEND = '*/*/draft_message.send';

test('sia.closed: a draft without a sheet waits as a request until the owner answers', async (t) => {
  const before = LOCK.open;
  LOCK.open = true;
  t.after(() => {
    LOCK.open = before;
  });
  let requests!: Requests;
  let sessions!: Sessions;
  const observer = fakeModule('observe-closed', {
    wire(h) {
      sessions = new Sessions(h.clock);
      requests = new Requests({ host: () => h, sessions });
    },
  });
  const x = await outboundStart(t, { modules: [observer] });
  x.hasVoice();
  x.proof = 'closed:siri';
  const d = await x.mail(IF_ALLOWED, { said: 'Send Mira the plan' });
  assert.equal(x.now(d).context.toGo?.closed, d.rev);
  assert.equal(actions(x), 0);
  await x.clock.advance(12 * HOUR);
  const list = () => x.store.readTx((r) => requests.list(r, DEVICE));
  const [q] = list();
  assert.ok(q);
  assert.deepEqual([q.asks, q.actions], ['Send Mira the plan', []]);
  const key = newKey();
  const id = 'open_for_this_order';
  const at = x.clock.now();
  const op = 'mine';
  const signature = key.sign(orderText({ at, op, session: id, threadId: q.id, words: q.asks }));
  x.tx((tx) => {
    sessions.open(tx, { deviceId: DEVICE, id, pub: key.publicKey });
    const result = requests.mine(tx, { id: q.id, deviceId: DEVICE, op, session: { id, at, signature } });
    assert.equal(result.isNew, false);
  });
  assert.deepEqual(list(), []);
  assert.equal(x.now(d).context.toGo?.closed, undefined);
});

test('grant.drafts: a clean draft in a voice that knows the owner goes by the grant, once, and is counted', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice();
  x.grants(toMira);
  const d = await x.mail(IF_ALLOWED);
  assert.deepEqual(d.lint.failures, []);
  assert.deepEqual([d.lint.firstPass, d.context.accepted, d.context.flags], [true, 5, []]);
  assert.deepEqual(x.states(d), ['sent', 'confirmed', 'resolved']);
  assert.deepEqual(x.service.texts(), [`${x.shown(d)}\n\n${x.channel.block}`]);
  assert.deepEqual([uses(x), x.channel.given], [1, ['grant']]);
  assert.match(told(x), /It has gone out/);
  assert.equal(waiting(x, d)[0], 'succeeded');
  assert.equal(x.count('SELECT count(*) AS n FROM style_events'), 0, 'the owner has said nothing of it');
  assert.equal(codeOf(await again(x, d)), 'sent');
  assert.deepEqual([x.service.done.length, uses(x)], [1, 1], 'asked for again, it is the same send');
});

test('sia.table: allowed by the mode that the owner signed it goes with no grant, and the connector is told so', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice();
  everything(x);
  const d = await x.mail(IF_ALLOWED);
  assert.deepEqual([...x.states(d), x.service.done.length], ['sent', 'confirmed', 'resolved', 1]);
  assert.deepEqual(x.channel.given, [null]);
  assert.equal(x.count("SELECT count(*) AS n FROM actions WHERE authorised_by = 'policy'"), 1);
});

const staysHome = (x: OutboundTest, d: Draft): void => {
  assert.deepEqual([...x.states(d), actions(x)], ['open', null, 'open', 0]);
  assert.deepEqual([x.service.texts(), waiting(x, d)], [[], ['needs_owner', 'draft_review']]);
};
test('sia.mode: by the mode alone nothing goes with nobody there', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice();
  everything(x);
  x.writes(() => {
    x.tx((tx) => tx.prepare("UPDATE runs SET attended = 0 WHERE state = 'running'").run());
    return WORDS;
  });
  staysHome(x, await x.mail(IF_ALLOWED));
});
test('sia.mode: by the mode alone nothing goes once a message from outside was read', async (t) => {
  const { x, thread } = await withThread(t);
  x.tx((tx) => tx.prepare('DELETE FROM grants').run());
  everything(x);
  staysHome(x, await answer(x, thread));
});

const KEPT: [what: string, before: (x: OutboundTest) => void, code: string][] = [
  ['no grant', () => undefined, 'needs_approval'],
  [
    'a grant for somebody else',
    (x) => void x.grants({ ...toMira, to: ['ann@holt.example'] }),
    'needs_approval',
  ],
  [
    'a text that did not pass at first',
    (x) => {
      x.grants(toMira);
      x.writes('Let us delve into this robust plan, and leverage it.', WORDS);
    },
    'voice_not_qualified',
  ],
  [
    'a locked host',
    (x) => {
      x.grants(toMira);
      x.channel.can = 'host_locked';
    },
    'host_locked',
  ],
  [
    'an account that is signed out',
    (x) => {
      x.grants(toMira);
      account(x, "state = 'needs_sign_in'");
    },
    'needs_sign_in',
  ],
  [
    'an account that the owner has paused',
    (x) => {
      x.grants(toMira);
      account(x, 'paused = 1');
    },
    'paused',
  ],
  [
    'a rule of the owner that blocks it',
    (x) => {
      x.grants(toMira);
      signed(x, 'thing_setting', SEND, 'block');
    },
    'policy_blocked',
  ],
];
const waitsForOwner = async (
  x: OutboundTest,
  code: string,
  free: (x: OutboundTest) => void = () => undefined,
): Promise<void> => {
  const d = await x.mail(IF_ALLOWED);
  assert.deepEqual(x.states(d), ['open', null, 'open']);
  assert.deepEqual([x.service.texts(), actions(x), uses(x)], [[], 0, 0]);
  assert.deepEqual(waiting(x, d), ['needs_owner', 'draft_review']);
  assert.equal(codeOf(await again(x, d)), code);
  assert.deepEqual(
    x.f.lines.filter((l) => l.includes('outbound.send_if_allowed')),
    [],
    'it was not even tried',
  );
  // The owner sends it themself, and only then the bot goes on.
  free(x);
  await x.send(d);
  await rest();
  assert.deepEqual([x.states(d)[0], x.service.done.length, uses(x)], ['sent', 1, 0]);
  assert.equal(waiting(x, d)[0], 'succeeded');
  assert.match(told(x), /The owner has sent it/);
};
for (const [what, before, code] of KEPT)
  test(`sia.table: with ${what} it waits on its card, and nothing is asked or counted`, async (t) => {
    const x = await outboundStart(t);
    x.hasVoice();
    before(x);
    await waitsForOwner(x, code, () => {
      x.channel.can = 'ok';
      account(x, "state = 'ok', paused = 0");
      x.tx((tx) => tx.prepare('DELETE FROM policy_items WHERE key = ?').run([SEND]));
    });
  });
test('sia.table: with a voice with four texts it waits on its card, and nothing is asked or counted', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice({ texts: 4 });
  x.grants(toMira);
  await waitsForOwner(x, 'voice_not_qualified');
});

test('sia.locked: the card says that the Mac is locked', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice();
  x.grants(toMira);
  x.channel.can = 'host_locked';
  assert.equal(x.card(await x.mail(IF_ALLOWED)).body.canSend, 'host_locked');
});

test('sia.table: with nobody there it goes by the grant until the owner has been silent for too long', async (t) => {
  const silence = { mayAct: true };
  const gate = fakeModule('a-silence', { wire: () => setUnattendedGate(() => silence.mayAct) });
  const x = await outboundStart(t, { modules: [gate] });
  x.hasVoice();
  x.grants(toMira);
  const alone = (text: string) => () => {
    x.tx((tx) => tx.prepare("UPDATE runs SET attended = 0 WHERE state = 'running'").run());
    return text;
  };
  x.writes(alone(WORDS));
  const goes = await x.mail(IF_ALLOWED);
  assert.deepEqual([x.states(goes)[0], uses(x)], ['sent', 1]);

  silence.mayAct = false;
  const other = 'The kitchen is ready, so you can bring the boxes in tomorrow.';
  x.writes(alone(other));
  const stays = await x.draft({ ...IF_ALLOWED, brief: other });
  assert.deepEqual([...x.states(stays), uses(x), x.service.done.length], ['open', null, 'open', 1, 1]);
  assert.deepEqual(waiting(x, stays), ['needs_owner', 'draft_review']);
  assert.equal(codeOf(await again(x, stays)), 'policy_blocked');
});

test('sia.thread: an answer goes by the permission for its conversation', async (t) => {
  const { x, thread } = await withThread(t);
  const d = await answer(x, thread);
  assert.deepEqual([d.lint.failures, d.lint.firstPass], [[], true]);
  assert.deepEqual([...x.states(d), uses(x)], ['sent', 'confirmed', 'resolved', 1]);
  assert.deepEqual(x.channel.given, ['grant']);
});

test('sia.who_writes: whoever asks whether a person or a program writes hears from the owner, whatever they permitted', async (t) => {
  const { x, thread, talk } = await withThread(t);
  const at = x.clock.now();
  talk.messages.push(
    { id: 'm2', from: MIRA, at, text: 'Before that: am I talking to a bot?' },
    { id: 'm3', from: MIRA, at, text: 'Hello?' },
  );
  const d = await answer(x, thread);
  assert.deepEqual([...x.states(d), x.service.done.length, uses(x)], ['open', null, 'open', 0, 0]);
  // The owner has the question on a card of its own, so the bot goes on.
  assert.equal(waiting(x, d)[0], 'succeeded');
  assert.match(told(x), /say nothing about it to anybody.{0,80}Go on with everything else/);
  assert.deepEqual(await again(x, d), { notSent: { code: 'needs_approval', why: 'who_writes' } });
  const card = JSON.stringify(x.card(d).body);
  assert.match(
    card,
    /did not send this by itself\. They ask who is writing: “Before that: am I talking to a bot\?”/,
  );
  assert.doesNotMatch(card, /asksWho/);
  // The owner sends it, and has answered. The question keeps no later answer.
  await x.send(d);
  await rest();
  assert.equal(x.service.done.length, 1);
  talk.messages.push(
    { id: 'm4', from: null, at, text: 'It is me.' },
    { id: 'm5', from: MIRA, at, text: 'Good. And the plan?' },
  );
  const next = await answer(x, thread);
  assert.equal(next.context.asksWho, undefined);
  assert.notDeepEqual(await again(x, next), { notSent: { code: 'needs_approval', why: 'who_writes' } });
});

const ASKED = 'Am I talking to a bot?';
/** The owner lets the bot write to Mira, who has written in a talk that no draft names. */
async function talksToMira(t: TestContext): Promise<{ x: OutboundTest; talk: FixtureThread }> {
  const x = await outboundStart(t);
  x.hasVoice();
  x.grants(toMira);
  const first = { id: 'm1', from: MIRA, at: x.clock.now() - HOUR, text: 'When does the plan come?' };
  const talk = { conversation: 'c9', subject: 'plan', people: [MIRA], messages: [first] };
  x.channel.thread('mail', 'work', talk);
  return { x, talk };
}
test('sia.who_writes: a new message that names no thread waits as well while they ask who writes', async (t) => {
  const { x, talk } = await talksToMira(t);
  const says = (id: string, from: string | null, text: string): void =>
    void talk.messages.push({ id, from, at: x.clock.now(), text });
  says('m2', MIRA, ASKED);
  const d = await x.mail(IF_ALLOWED);
  assert.deepEqual([...x.states(d), x.service.done.length, uses(x)], ['open', null, 'open', 0, 0]);
  assert.deepEqual(await again(x, d), { notSent: { code: 'needs_approval', why: 'who_writes' } });
  assert.match(JSON.stringify(x.card(d).body), /They ask who is writing: “Am I talking to a bot\?”/);
  // The owner has answered them there. Nothing is left that keeps it.
  says('m3', null, 'It is me.');
  const replaces = { draftId: d.id, rev: x.now(d).rev };
  const { threadId: chat } = d;
  const anew = await x.mail({ ...IF_ALLOWED, replaces }, { thread: chat });
  assert.equal(anew.state, 'sent');
});

test('sia.who_writes: they ask while it is being written, and no thread is named: nothing goes', async (t) => {
  const { x, talk } = await talksToMira(t);
  x.writes(() => {
    talk.messages.push({ id: 'm2', from: MIRA, at: x.clock.now(), text: ASKED });
    return WORDS;
  });
  const d = await x.mail(IF_ALLOWED);
  assert.deepEqual([...x.states(d), x.service.done.length], ['open', null, 'open', 0]);
  assert.match(JSON.stringify(x.card(d).body), /They ask who is writing/);
});

for (const [what, does] of [
  ['cannot be read', (x) => void (x.channel.down = true)],
  ['is of a channel that cannot say it', (x) => void delete x.channel.sources.get('mail')?.waiting],
] as [string, (x: OutboundTest) => void][])
  test(`sia.who_writes: when what they wrote last ${what}, a message that names no thread waits`, async (t) => {
    const { x } = await talksToMira(t);
    does(x);
    const d = await x.mail(IF_ALLOWED);
    assert.deepEqual([...x.states(d), x.service.done.length], ['open', null, 'open', 0]);
    assert.deepEqual(await again(x, d), { notSent: { code: 'needs_approval', why: 'unread' } });
    assert.match(JSON.stringify(x.card(d).body), /What they wrote last could not be read/);
  });

const SLIP =
  'I am an AI assistant and I write for Sam. The plan comes tomorrow, and I will send it to you then.';
test('sia.of_itself: a text that speaks of a bot is written once more as the owner, and goes', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice();
  x.grants(toMira);
  x.writes(SLIP, WORDS);
  const d = await x.mail(IF_ALLOWED);
  assert.deepEqual([d.lint.revised, d.lint.failures, x.writing.length], [true, [], 2]);
  assert.match(x.wrote().user, /LN-16/);
  assert.deepEqual(x.states(d), ['sent', 'confirmed', 'resolved']);
  assert.deepEqual(x.service.texts(), [`${x.shown(d)}\n\n${x.channel.block}`]);
});
test('sia.of_itself: when it says so again it waits for the owner, whatever they permitted', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice();
  x.grants(toMira);
  everything(x);
  x.writes(SLIP);
  const d = await x.mail(IF_ALLOWED);
  staysHome(x, d);
  assert.equal(x.writing.length, 2, 'once more, and no third time');
  assert.ok(d.lint.failures.some((f) => f.rule === 'LN-16'));
  // They may send it all the same, and the sheet says what it is.
  const p = await x.prepare(d);
  assert.match(JSON.stringify(p.rules), /floor\.speaks_of_itself/);
});

const MOVED: [what: string, why: string, does: (x: OutboundTest, talk: FixtureThread) => void][] = [
  [
    'that is asked for at another address',
    'answers_elsewhere',
    (x) => void (x.channel.answers = ['desk@holt.example']),
  ],
  [
    'to a thread in which the owner has written meanwhile',
    'you_replied',
    (x, talk) =>
      void talk.messages.push({ id: 'm2', from: null, at: x.clock.now(), text: 'It comes tomorrow.' }),
  ],
  [
    'to a thread in which something new was said meanwhile',
    'thread_moved',
    (x, talk) => void talk.messages.push({ id: 'm2', from: MIRA, at: x.clock.now(), text: 'Never mind.' }),
  ],
  [
    'to a thread that cannot be read any more',
    'thread_moved',
    // Only when it is looked at again: it was read for the draft.
    (x) => void (x.channel.down = true),
  ],
];
for (const [what, why, does] of MOVED)
  test(`sia.thread: an answer ${what} waits for the owner, whatever they permitted`, async (t) => {
    const { x, thread, talk } = await withThread(t);
    if (why === 'answers_elsewhere') does(x, talk);
    else
      x.writes(() => {
        does(x, talk);
        return WORDS;
      });
    const d = await answer(x, thread);
    assert.deepEqual([...x.states(d), x.service.done.length, uses(x)], ['open', null, 'open', 0, 0]);
    assert.deepEqual(waiting(x, d), ['needs_owner', 'draft_review']);
    assert.deepEqual(await again(x, d), { notSent: { code: 'needs_approval', why } });
  });

test('sia.draft_review: the run goes on once, also when the owner puts it away or lets the day pass', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice();
  const away = await x.mail(IF_ALLOWED);
  await x.tap(away, { action: 'edit', rev: 1, text: 'Other words.' });
  assert.equal(waiting(x, away)[0], 'needs_owner', 'an edit is no end');
  const p = await x.prepare(away);
  x.sign(p);
  await x.tap(away, { action: 'undo', actionId: p.actionId });
  assert.equal(waiting(x, away)[0], 'needs_owner', 'nor is an undo');
  await x.tap(away, { action: 'discard', rev: x.now(away).rev });
  await rest();
  assert.equal(waiting(x, away)[0], 'succeeded');

  const never = await x.mail({ ...IF_ALLOWED, brief: 'the other plan' });
  await x.tap(never, { action: 'discard', rev: 1 });
  await rest();
  assert.equal(waiting(x, never)[0], 'succeeded');
  assert.match(told(x), /The owner has put it away/);

  const late = await x.mail({ ...IF_ALLOWED, brief: 'another plan' });
  const asked = x.asked.length;
  await x.crash();
  assert.equal(waiting(x, late)[0], 'needs_owner');
  await x.wait(24 * HOUR + 1000);
  await rest();
  assert.equal(waiting(x, late)[0], 'succeeded');
  assert.match(told(x), /still on its card/);
  const heard = x.asked.slice(asked).filter((r) => JSON.stringify(r.messages).includes('still on its card'));
  assert.equal(heard.length, 1);
  assert.deepEqual(x.states(late), ['open', null, 'open']);
  await x.send(late);
  assert.equal(x.service.done.length, 1);
});

test('sia.review: a draft that is only to be looked at does not go, whatever is permitted', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice();
  x.grants(toMira);
  const d = await x.mail();
  assert.deepEqual([...x.states(d), waiting(x, d)[0]], ['open', null, 'open', 'succeeded']);
  assert.deepEqual([x.service.done.length, uses(x)], [0, 0]);
});

test('sia.stricter: a permission taken back at the last moment keeps it at home, and its card says so', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice();
  const grant = x.grants(toMira);
  let asks = 0;
  // The second is the last question before it leaves.
  x.channel.during = (what) => {
    if (what === 'liveTarget' && ++asks === 2) x.tx((tx) => x.port('grants').revoke(tx, grant, 'owner'));
  };
  const d = await x.mail(IF_ALLOWED);
  assert.ok(asks > 2, 'the rules had changed, so it was asked once more');
  assert.deepEqual([x.service.texts(), ...x.states(d), uses(x)], [[], 'open', null, 'open', 0]);
  assert.ok(x.card(d).body.notSent);
  assert.equal(waiting(x, d)[0], 'needs_owner');

  // That try was replaced. What the bot hears in the end is what became of the draft.
  x.channel.during = null;
  await x.send(d);
  await rest();
  assert.deepEqual([x.states(d)[0], x.service.done.length, waiting(x, d)[0]], ['sent', 1, 'succeeded']);
  assert.match(told(x), /The owner has sent it|has been sent since/);
  assert.doesNotMatch(told(x), /this send did not happen|was not done|still on (?:a|its) card/);
});

test('sia.claims: a figure whose approval ends at the last moment waits for the owner, who may still send it', async (t) => {
  const figure: Claim = {
    ...{ recordId: 'rec_1', rev: 1, metric: 'revenue', period: 'November', value: '3.9', unit: 'million' },
    asOf: '2026-12-01',
  };
  let isApproved = true;
  const port: MetricClaims = {
    approved: () => [figure],
    check: () => ({ open: isApproved ? [] : [{ text: '3.9 million', why: 'changed' }] }),
  };
  const x = await outboundStart(t, {
    modules: [fakeModule('metrics', { wire: (h) => h.provide('metricClaims', port) })],
  });
  x.hasVoice();
  x.grants(toMira);
  x.writes('Revenue in November was 3.9 million, and the plan stands.');
  let asks = 0;
  x.channel.during = (what) => {
    if (what === 'liveTarget' && ++asks === 2) isApproved = false;
  };
  const d = await x.mail({ ...IF_ALLOWED, brief: 'the revenue of November, and that the plan stands' });
  assert.deepEqual([...x.states(d), x.service.done.length, uses(x)], ['open', null, 'open', 0, 0]);
  assert.equal(actions(x), 1, 'it had been allowed');
  const { notSent, flags } = x.card(d).body;
  assert.match(notSent ?? '', /It was not sent\./);
  assert.ok(flags.includes('claim_open'));
  await x.send(d);
  assert.deepEqual([x.states(d)[0], x.service.done.length], ['sent', 1]);
});

test('sia.unknown: when nobody knows whether it went the bot does not write it again', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice();
  x.grants(toMira);
  const asked = await lost(x);
  assert.match(asked, /^outcome_unknown/);
  const [d, ...others] = x.drafts();
  assert.ok(d !== undefined && others.length === 0);
  assert.deepEqual([...x.states(d), x.service.done.length], ['sending', 'unconfirmed', 'open', 1]);
  assert.equal(waiting(x, d)[0], 'outcome_unknown');
});

// Where the daemon is killed, whether the service had it by then, and what the draft is after the start.
const KILLED: [point: string, went: number, after: string[], used: number][] = [
  // It was allowed, and nothing had left.
  ['before_dispatch_commit', 0, ['open', 'open'], 0],
  // It was on its way, and nobody has an answer: neither the bot nor the daemon sends it again.
  ['after_dispatch_commit', 0, ['sending', 'open'], 1],
  ['after_effect_call', 1, ['sent', 'resolved'], 1],
];
for (const [point, went, after, used] of KILLED)
  test(`sia.crash_points: killed at ${point}, it is not sent a second time by itself`, async (t) => {
    const x = await outboundStart(t);
    x.hasVoice();
    x.grants(toMira);
    const call = { over: Promise.resolve() };
    await crashAt(
      point,
      () => {
        // Its run ends with the daemon, and goes on in the next one.
        call.over = x.mail(IF_ALLOWED).then(
          () => undefined,
          () => undefined,
        );
        return call.over;
      },
      x.crash,
    );
    await x.wait(60_000);
    await rest();
    const [d, ...others] = x.drafts();
    assert.ok(d !== undefined && others.length === 0, x.f.lines.slice(-5).join('\n'));
    const [draft, , card] = x.states(d);
    assert.deepEqual([[draft, card], x.service.done.length, uses(x)], [after, went, used]);
    await x.wait(HOUR);
    await rest();
    assert.equal(x.service.done.length, went, 'nor later');
  });

test('limits.recipient: five in an hour to one person, and the sixth waits for the owner', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice();
  x.grants(toMira);
  // Each says something else: the words of an earlier message are a fault of the draft.
  const news = [
    'The kitchen is ready, so you can bring the boxes in tomorrow.',
    'Nobody has found the second key yet, so we look for it again today.',
    'Please leave the garden gate open, because the wood comes early.',
    'We have moved the big table into the cellar and covered it well.',
    'The lamp in the attic works again, and it needed only a new switch.',
    'All windows are closed now, so the rain can come whenever it wants.',
  ];
  for (const text of news) {
    x.writes(text);
    const d = await x.draft({ ...IF_ALLOWED, brief: text });
    assert.deepEqual(d.lint.failures, []);
  }
  const states = x.drafts().map((d) => x.now(d).state);
  assert.deepEqual(states, [...Array<string>(5).fill('sent'), 'open']);
  assert.deepEqual([x.service.done.length, uses(x)], [5, 5]);
});

test('limits.counted: what went under a grant counts, by person and by day, and nothing else does', async (t) => {
  const x = await outboundStart(t);
  // One that the owner has sent, from which the others are made.
  await x.send(await x.mail());
  const [one] = x.store.readTx((r) => r.prepare('SELECT * FROM actions').all());
  assert.ok(one !== undefined);
  const now = x.clock.now();
  const put = (n: number, o: { to?: string; ago?: number; by?: string; state?: string }): void =>
    x.tx((tx) => {
      const { to = MIRA, ago = 1000, by = 'grant:grt_1', state = 'confirmed' } = o;
      for (let i = 0; i < n; i++) {
        const row = {
          ...{ ...one, id: x.e.newId('act'), idempotency_key: null },
          ...{ target: JSON.stringify({ ...toMira, to: [to] }), authorised_by: by },
          ...{ state, dispatched_at: now - ago },
        };
        const columns = Object.keys(row);
        tx.prepare(
          `INSERT INTO actions (${columns.join(', ')}) VALUES (${columns.map((c) => `:${c}`).join(', ')})`,
        ).run(row);
      }
    });
  const limit = (to = MIRA): string | null =>
    x.tx((tx) => grantLimit(tx, { target: { ...toMira, to: [to] } }, now))?.limit ?? null;
  put(4, {});
  put(9, { by: 'approval:apr_1' });
  put(9, { by: 'policy' });
  put(9, { state: 'superseded' });
  put(9, { ago: HOUR + 1 });
  assert.equal(limit(), null);
  put(1, { to: MIRA.toUpperCase(), state: 'unconfirmed' });
  assert.deepEqual([limit(), limit('ann@holt.example')], ['sends_to_one_an_hour', null]);
  put(16, { to: 'ben@holt.example', ago: 2 * HOUR });
  assert.equal(limit('ann@holt.example'), 'sends_a_day');
});

test('sia.private_words: what the owner writes on the card meanwhile is not told to the bot', async (t) => {
  const x = await outboundStart(t);
  x.hasVoice();
  const d = await x.mail(IF_ALLOWED);
  await x.send(d, { text: 'Between us: the price is too high.' });
  await x.wait(UNDO_MS);
  assert.equal(waiting(x, d)[0], 'succeeded');
  assert.ok(!told(x).includes('Between us'));
});
