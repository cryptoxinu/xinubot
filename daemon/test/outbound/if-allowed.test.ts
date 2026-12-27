import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import { grantLimit } from '../../src/connectors/shared/send-guard.ts';
import { epochOf } from '../../src/engine/rows.ts';
import { registerSendFacts } from '../../src/outbound/facts.ts';
import { setUnattendedGate } from '../../src/policy/registries.ts';
import type { Claim, MetricClaims } from '../../src/voices/claims.ts';
import { type SentOrNot, sendIfAllowed } from '../../src/voices/ports.ts';
import type { Draft, ThreadRef } from '../../src/voices/types.ts';
import type { FixtureThread } from '../fakes/fixture-channel.ts';
import { rest } from '../support/engine-start.ts';
import { fakeModule } from '../support/fake-start.ts';
import { MIRA, type OutboundTest, UNDO_MS, WORDS, outboundStart, toMira } from '../support/outbound-start.ts';
import { crashAt } from '../support/race.ts';
import { putItem, signItem } from '../support/signer.ts';
import { DEVICE } from '../support/temp-store.ts';

const HOUR = 60 * 60_000;
const IF_ALLOWED = {
  ...{ channel: 'mail', brief: 'the plan comes tomorrow', subject: 'plan', intent: 'send_if_allowed' },
  recipients: [{ handle: MIRA, kind: 'to' }],
};
/** The key of the owner's setting for every send of every bot. */
const SEND = '*/*/draft_message.send';
const COVERS = { coversTainted: true, coversDisclosure: true };

const uses = (x: OutboundTest): number => x.count('SELECT ifnull(sum(uses), 0) AS n FROM grants');
const actions = (x: OutboundTest): number => x.count('SELECT count(*) AS n FROM actions');
const waiting = (x: OutboundTest, d: Draft): [string, string | null] => {
  const row = x.store.readTx((r) =>
    r.prepare('SELECT state, needs, wait_ref FROM runs WHERE id = ?').get([d.runId]),
  );
  const { state, needs, wait_ref: ref } = row ?? {};
  if (state === 'needs_owner') assert.equal(ref, d.id);
  return [String(state), typeof needs === 'string' ? needs : null];
};
/** What the bot was told about its call. */
const told = (x: OutboundTest): string =>
  JSON.stringify(x.asked.filter((r) => r.output === undefined).at(-1)?.messages ?? '');
/** Asks for the same once more, for the reason that it gives. */
const again = async (d: Draft): Promise<SentOrNot | undefined> =>
  sendIfAllowed()?.(d.id, { runId: d.runId, stepId: '', signal: new AbortController().signal });
const codeOf = (s: SentOrNot | undefined): string =>
  s === undefined ? 'nothing' : 'sent' in s ? 'sent' : s.notSent.code;

/** The owner has signed this item. */
const signed = (x: OutboundTest, kind: string, key: string, value: Json): void =>
  x.tx((tx) => {
    const item = { kind, key, value, at: x.clock.now() };
    putItem(tx, { ...item, by: DEVICE, signature: signItem(x.signer, { ...item, epoch: epochOf(tx) }) });
  });
const everything = (x: OutboundTest): void => signed(x, 'bot_permission', 'primary.mode', 'run_everything');
const account = (x: OutboundTest, set: string): void =>
  void x.tx((tx) => tx.prepare(`UPDATE accounts SET ${set} WHERE kind = 'mail'`).run());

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
  assert.equal(codeOf(await again(d)), 'sent');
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
  assert.equal(codeOf(await again(d)), code);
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
  assert.equal(codeOf(await again(stays)), 'policy_blocked');
});

/** A daemon that knows who is in a thread, a thread with Mira, and the owner's grant to answer there. */
async function withThread(
  t: Parameters<typeof outboundStart>[0],
): Promise<{ x: OutboundTest; thread: ThreadRef; talk: FixtureThread }> {
  const wire = (): void => registerSendFacts('mail', () => Promise.resolve({ threadPeople: [MIRA] }));
  const x = await outboundStart(t, { modules: [fakeModule('mail-facts', { wire })] });
  x.hasVoice();
  const at = x.clock.now() - HOUR;
  const messages = [{ id: 'm1', from: MIRA, at, text: 'When does the plan come?' }];
  const talk: FixtureThread = { conversation: 'c1', subject: 'plan', people: [], messages };
  const thread = x.channel.thread('mail', 'work', talk);
  x.grants({ ...toMira, replyTo: { threadId: 'c1', messageId: 'm1' } }, COVERS);
  return { x, thread, talk };
}
const answer = (x: OutboundTest, thread: ThreadRef): Promise<Draft> =>
  x.mail({ ...IF_ALLOWED, thread, subject: undefined });

test('sia.thread: an answer goes by the permission for its conversation', async (t) => {
  const { x, thread } = await withThread(t);
  const d = await answer(x, thread);
  assert.deepEqual([d.lint.failures, d.lint.firstPass], [[], true]);
  assert.deepEqual([...x.states(d), uses(x)], ['sent', 'confirmed', 'resolved', 1]);
  assert.deepEqual(x.channel.given, ['grant']);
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
    assert.deepEqual(await again(d), { notSent: { code: 'needs_approval', why } });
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
  x.service.mode = 'lose';
  x.service.canLook = false;
  const call = { isOver: false };
  const asked = x
    .mail(IF_ALLOWED)
    .then(
      () => 'it went on',
      (e: Error) => e.message,
    )
    .finally(() => (call.isOver = true));
  while (x.service.done.length === 0 && !call.isOver) await rest(1);
  // The run waits as long as the service is looked at again.
  for (let i = 0; i < 20 && !call.isOver; i++) await x.wait(5_000);
  assert.match(await asked, /^outcome_unknown/);
  const [d, ...others] = x.drafts();
  assert.ok(d !== undefined && others.length === 0);
  assert.deepEqual([...x.states(d), x.service.done.length], ['sending', 'unconfirmed', 'open', 1]);
  assert.equal(waiting(x, d)[0], 'outcome_unknown');
});

// Where the daemon is killed, whether the service had it by then, and what the draft is after the start.
const KILLED: [point: string, went: number, after: string[], used: number][] = [
  ['before_dispatch_commit', 0, ['open', 'open'], 0],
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
