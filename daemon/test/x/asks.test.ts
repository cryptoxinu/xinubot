import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DraftCard } from '@xinu/proto';
import { allowedAt } from '../../src/browser/press-gate.ts';
import type { ProposedAction } from '../../src/policy/types.ts';
import type { DraftContext } from '../../src/voices/types.ts';
import { automationApp } from '../support/automation-app.ts';
import { WHY, automation } from '../support/automations.ts';
import { turnOn } from '../support/choice.ts';
import { textOf } from '../support/loop-lab.ts';
import { askedOnceRead } from '../support/mail-daemon.ts';
import { mandateApp } from '../support/mandate-app.ts';
import { until } from '../support/model-lab.ts';
import { ownTexts } from '../support/own-texts.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import { says, xDaemon } from '../support/x-daemon.ts';
import { type Shown, type XDesk, drafts, postings, standing, xDesk } from '../support/x-desk.ts';

// A post goes by the same rules as every other message: what the owner has allowed goes, and all else waits on its card.

interface Judged {
  answer: string;
  rules: string[];
}

/** The owner signs this on the phone. */
async function signs({ d }: XDesk, kind: string, key: string, value: string): Promise<void> {
  const {
    pendingId = '',
    diffDigest = '',
    policyVersion = 0,
  } = await askedOnceRead(d.phone, [{ kind, key, value }]);
  const authority = d.phone.own({ kind: 'policy', pendingId, diffDigest, policyVersion });
  await d.phone.change('POST', '/policy/confirm', { authority: { ...authority } });
}
/** They sign that the bot may post from this account. */
async function allows(d: WholeDaemon, account: string): Promise<void> {
  const sheets = mandateApp(d, d.phone);
  const subject = { kind: 'account', account };
  const offer = await sheets.stage({
    ...{ space: 'personal', everyday: true },
    add: [{ tool: 'draft_message', operation: 'send', subject }],
  });
  await sheets.confirm(sheets.sign(offer));
}
/** The voice knows five texts of the owner, as many as anything needs that goes out without their tap. */
const knowsVoice = (d: WholeDaemon): void =>
  d.store.tx((t) => {
    const files = Object.entries(ownTexts()).map(([path, own]) => ({
      path: path.replace('work-partner', 'personal-neutral').replace('mail-new', 'x'),
      text: own.replace('channel: mail\naudience: customer', 'channel: x'),
    }));
    const actor = { kind: 'system', job: 'test' } as const;
    d.host.port('homeRepo').commitIn(t, { verb: 'edit', files, origin: 'owner', actor });
  });
const said = (x: XDesk, s: Shown): string =>
  JSON.stringify([s.state, s.noGrant, s.notSent, s.lint, x.d.lines.slice(-4)]);

/** What the rules said when the phone prepared it. */
async function judged(x: XDesk, s: Shown): Promise<Judged> {
  const { actionId } = await x.prepare(s);
  const [row] = x.d.rows('SELECT decision FROM actions WHERE id = ?', actionId);
  const { answer, rules } = JSON.parse(String(row?.['decision'])) as {
    answer: string;
    rules: { ruleId: string }[];
  };
  return { answer, rules: rules.map((r) => r.ruleId) };
}

/** A press on a page, as the browser states it. */
async function press(x: XDesk, origin: string, is: string): Promise<Judged> {
  const { d } = x;
  await x.talk([]);
  const [run] = d.rows('SELECT id FROM runs ORDER BY rowid DESC LIMIT 1');
  const p: ProposedAction = {
    ...{ runId: String(run?.['id']), stepId: '', tool: 'browser', operation: 'act' },
    ...{ effect: 'external_effect', account: null, machine: 'host', subject: null, risks: [] },
    target: { origin, url: `${origin}/compose/post`, control: 'Post', role: 'button', class: is },
    payload: new TextEncoder().encode('Press the button “Post”'),
  };
  const { answer, rules } = await d.host.port('policy').evaluate(p);
  return { answer, rules: rules.map((r) => r.ruleId) };
}

test('x.asks: a routine posts by itself from the account that the owner signed for, and waits on its card before', async (t) => {
  const turns: Turn[] = [];
  let text = '';
  const x = await xDaemon(t, (seen) =>
    /^BRIEF /m.test(textOf(seen))
      ? says(JSON.stringify({ text, missing: [] }))
      : (turns.shift() ?? says('Done.')),
  );
  const { d } = x;
  for (const part of ['scheduler', 'voices', 'outbound'])
    assert.equal(await d.host.need(part), 'ready', d.lines.slice(-8).join(''));
  const account = await x.connect(undefined, { use: 'read_write' });
  knowsVoice(d);
  const app = automationApp(d.phone);
  const cards = (): DraftCard[] =>
    d
      .rows("SELECT body FROM cards WHERE kind = 'draft' ORDER BY rowid")
      .map((c) => JSON.parse(String(c['body'])) as DraftCard);
  const comes = async (slug: string, words: string, rests: () => boolean): Promise<DraftCard | undefined> => {
    text = words;
    turns.push(drafts(account, words, { goes: true }));
    const made = await app.put(
      automation({
        ...{ slug, name: 'The garden', prompt: 'Post what is on in the garden.', why: WHY },
        ...{ tools: ['draft_message'], delivery: { space: 'personal', notify: 'inbox' } },
        ...{ trigger: { kind: 'once', at: d.host.clock.now() + 5000 } },
        budget: { perRunMicro: 500_000, perDayMicro: 2_500_000 },
      }),
    );
    if (!made.free) await app.enable(made.ref);
    await until(`${slug} rests`, rests, 30_000);
    return cards().at(-1);
  };

  // The work waits with its card, as with every message that nothing allows (R-109).
  const waits = (): boolean => cards().at(-1)?.notSent !== undefined;
  const first = await comes('before', 'The garden is open on Sunday.', waits);
  assert.equal(first?.state, 'open', d.lines.slice(-8).join(''));
  assert.match(first.notSent ?? '', /^Xinu Bot did not send this by itself/);
  assert.equal(postings(x.x), 0);

  await allows(d, account);
  const second = await comes('after', 'There is cake by the gate at noon.', () => {
    const its = d.rows("SELECT state FROM occurrences WHERE automation = 'after'");
    return its.length > 0 && its.every((o) => o['state'] !== 'due' && o['state'] !== 'running');
  });
  assert.equal(second?.state, 'sent', JSON.stringify([second?.notSent, d.lines.slice(-8)]));
  assert.equal(postings(x.x), 1);
  const [grant] = d.rows('SELECT id, uses FROM grants');
  assert.equal(grant?.['uses'], 1);
  assert.deepEqual(
    d.rows('SELECT state, authorised_by FROM actions WHERE authorised_by IS NOT NULL').map((a) => ({ ...a })),
    [{ state: 'confirmed', authorised_by: `grant:${String(grant['id'])}` }],
  );
  assert.deepEqual(d.rows("SELECT id FROM cards WHERE kind = 'approval'"), []);
  assert.deepEqual(
    d.rows('SELECT DISTINCT attended FROM runs').map((r) => r['attended']),
    [0],
    'nobody was there',
  );
});

test('x.asks: two different posts of one order both go, and the same one again is asked about', async (t) => {
  const texts = ['The garden is open on Sunday.', 'There is cake by the gate at noon.'] as const;
  const x = await xDaemon(t, (seen) => {
    const brief = /^BRIEF .*$/m.exec(textOf(seen))?.[0];
    const text = texts.find((one) => brief?.includes(one));
    return text === undefined ? undefined : says(JSON.stringify({ text, missing: [] }));
  });
  const { d } = x;
  const account = await x.connect(undefined, { use: 'read_write' });
  assert.equal(await d.host.need('outbound'), 'ready', d.lines.slice(-8).join(''));
  knowsVoice(d);
  await allows(d, account);
  const turns = [texts[0], texts[1], texts[0]].map((text) => drafts(account, text, { goes: true }));
  const { heard } = await x.talk(turns, 'Post both of these.');
  const cards = d
    .rows("SELECT body FROM cards WHERE kind = 'draft' ORDER BY rowid")
    .map((c) => JSON.parse(String(c['body'])) as DraftCard);
  assert.deepEqual(
    cards.map((c) => [c.text, c.state]),
    [
      [texts[0], 'sent'],
      [texts[1], 'sent'],
      [texts[0], 'open'],
    ],
    heard,
  );
  assert.equal(postings(x.x), 2);
});

test('x.asks: a post that nothing allows waits for one Send, and there is no second question', async (t) => {
  const x = await xDesk(t);
  knowsVoice(x.d);
  const s = await x.draft('The garden is open on Sunday.', { goes: true });
  assert.deepEqual([s.state, s.grantMaySend, postings(x.x)], ['open', true, 0], said(x, s));
  await x.tap(s);
  await x.out();
  assert.deepEqual(standing(x), ['The garden is open on Sunday.']);
  assert.deepEqual(x.d.rows("SELECT id FROM cards WHERE kind = 'approval'"), []);
});

test('x.asks: the mode that works without asking posts too, by the interface and by the browser', async (t) => {
  const x = await xDesk(t);
  knowsVoice(x.d);
  const asks = await press(x, 'https://x.com', 'write');
  assert.equal(asks.answer, 'ask');
  assert.ok(!asks.rules.some((r) => r.startsWith('floor.')), asks.rules.join());

  await signs(x, 'bot_permission', 'primary.mode', 'run_everything');
  const s = await x.draft('The garden is open on Sunday.', { goes: true });
  assert.equal(s.state, 'sent', said(x, s));
  assert.deepEqual(standing(x), ['The garden is open on Sunday.']);
  const elsewhere = await press(x, 'https://garden.example.com', 'write');
  assert.equal(elsewhere.answer, 'allow');
  assert.deepEqual(await press(x, 'https://x.com', 'write'), elsewhere);

  // One name on X's pages can be on another button tomorrow, so no name there is let through for good.
  for (const origin of ['https://x.com', 'https://mobile.twitter.com', 'https://a.b.x.com.'])
    assert.deepEqual(allowedAt(origin, ['Post']), []);
  for (const host of ['notx.com', 'x.com.example.org', 'nottwitter.com'])
    assert.deepEqual(allowedAt(`https://${host}`, ['Post']), ['Post']);
});

test('x.asks: a series stays on its card whatever is allowed, and one Send lets all of it go', async (t) => {
  const x = await xDesk(t);
  knowsVoice(x.d);
  await allows(x.d, x.account);
  const s = await x.draft('The garden is open on Sunday.\n\n---\n\nThere is cake at noon.', { goes: true });
  assert.deepEqual([s.state, postings(x.x)], ['open', 0], said(x, s));
  assert.match(s.notSent ?? '', /It is a series of posts/);
  await x.tap(s);
  await x.out();
  assert.deepEqual(standing(x), ['The garden is open on Sunday.', 'There is cake at noon.']);
});

test('x.asks: with everything public at "send" full access posts, and an answer to what somebody wrote still asks', async (t) => {
  const x = await xDesk(t);
  knowsVoice(x.d);
  // No list of this build turns on any sending yet. Here it does, so that what the owner chose for each kind counts.
  const list = x.d.host.port('accessManifest');
  const covers = list.covers.bind(list);
  list.covers = (digest, tool, op, reach) =>
    (tool === 'draft_message' && op === 'send') || covers(digest, tool, op, reach);
  assert.ok(!list.sheet().off.some((l) => /^Posting on X/.test(l)));
  await turnOn(x.d);
  const waits = await x.draft('The garden is closed today.', { goes: true });
  assert.deepEqual([waits.state, postings(x.x)], ['open', 0], said(x, waits));
  const { diff } = await askedOnceRead(x.d.phone, [
    { kind: 'thing_setting', key: 'send.public', value: 'send' },
  ]);
  assert.ok(typeof diff === 'string' && !diff.includes('A post on X'), JSON.stringify(diff));
  await signs(x, 'thing_setting', 'send.public', 'send');
  const s = await x.draft('The garden is open on Sunday.', { goes: true });
  assert.equal(s.state, 'sent', said(x, s));

  const question = x.x.add({ by: x.other, text: 'Is there cake?', names: [x.me.id] });
  const reply = await x.draft('There is cake.', { answers: question.id, goes: true });
  assert.equal(reply.state, 'open', said(x, reply));
  const under = await judged(x, reply);
  assert.deepEqual(
    [under.answer, under.rules.includes('tight.untrusted')],
    ['ask', true],
    under.rules.join(),
  );
  assert.equal(postings(x.x), 1);
});

/** What the draft knows of a question who writes, and of messages that nobody could read. */
const whoAsks = ({ d }: XDesk, { draftId }: Shown): unknown[] => {
  const [row] = d.rows('SELECT context FROM drafts WHERE id = ?', draftId);
  const { asksWho, unread } = JSON.parse(String(row?.['context'])) as DraftContext;
  return [asksWho, unread];
};

test('x.who_asks: a post of its own waits for no unread message, and X is asked for nothing', async (t) => {
  const x = await xDesk(t);
  const before = x.x.requests.length;
  const s = await x.draft('The garden is open.');
  assert.deepEqual(whoAsks(x, s), [undefined, undefined]);
  assert.equal(x.x.requests.length, before);
});

test('x.who_asks: who asks under a post whether a program writes is told to the owner on the card', async (t) => {
  const x = await xDesk(t);
  const names = [x.me.id];
  const asks = x.x.add({ by: x.other, text: 'Am I talking to a bot?', names });
  assert.deepEqual(whoAsks(x, await x.draft('Ask away.', { answers: asks.id })), [asks.text, undefined]);
  const other = x.x.add({ by: x.other, text: 'When do you open?', names });
  assert.deepEqual(whoAsks(x, await x.draft('At nine.', { answers: other.id })), [undefined, undefined]);
  const own = x.x.add({ by: x.me, text: 'Am I talking to a bot?' });
  assert.deepEqual(whoAsks(x, await x.draft('No idea.', { answers: own.id })), [undefined, undefined]);
  assert.equal(postings(x.x), 0);
});
