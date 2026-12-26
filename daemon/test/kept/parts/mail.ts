import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { DraftCard, JsonObject, PrepareAnswer } from '@xinu/proto';
import { sam } from '../../support/fake-auth/profiles.ts';
import { MailBox } from '../../support/fake-mail/box.ts';
import { startImap } from '../../support/fake-mail/imap.ts';
import { startSmtp } from '../../support/fake-mail/smtp.ts';
import type { FixtureWeb } from '../../support/fixture-web.ts';
import { tapSend } from '../../support/mail-daemon.ts';
import { until } from '../../support/model-lab.ts';
import type { Part, World } from '../part.ts';
import { says, uses } from '../talk.ts';

const [ADDRESS, WORD] = ['sam@acorn.example', 'the word for the mail'];
const DANA = 'dana@holt.example';
/** Somebody to whom the owner has sent one mail, from here. */
const KIM = 'kim@holt.example';
/** Somebody for whom a mail has the owner's yes and waits. */
const LEE = 'lee@holt.example';
const DAY = 24 * 60 * 60_000;
/** The time to undo is over. */
const UNDONE_MS = 10_500;
/** What the owner asks for before the update and after it, and what the bot makes of that. */
const FIRST = { asks: 'Write Dana that the key is at the desk.', brief: 'the key is at the front desk' };
const SECOND = { asks: 'Write Dana that the door is open.', brief: 'the door is open until six' };
const SENT = { asks: 'Write Kim that the lamp works again.', brief: 'the lamp works again' };
const AGAIN = { asks: 'Write Kim that the lamp is new.', brief: 'the lamp is a new one' };
const WAITS = {
  ...{ asks: 'Write Lee that the car is back.', brief: 'the car is back in its place' },
  text: "The car's back in its place, so take it any time.",
};
const WRITTEN = {
  [FIRST.brief]: "The key's at the front desk, so just ask there.",
  [SECOND.brief]: "The door's open until six, so come by.",
  [SENT.brief]: 'The lamp works again, so no need to come.',
  [AGAIN.brief]: 'The lamp is a new one, by the way.',
  [WAITS.brief]: WAITS.text,
};
/** The owner's own words in the place of those of the model. */
const OWN = 'key is at the desk, just ask there';

/** The mailbox of the owner, as it lies with their provider before the update and after it. */
async function mailbox(t: TestContext, web: FixtureWeb, now: number): Promise<void> {
  const imap = await startImap(t, web);
  const box = new MailBox({ ...sam, id: 'person-kept', email: ADDRESS });
  imap.users.set(ADDRESS, { password: WORD, box });
  for (const n of [9, 5, 2])
    box.sent({
      id: `sent-${n}`,
      at: now - n * DAY,
      to: [`Dana Holt <${DANA}>`],
      text: `See you in ${n} days.`,
    });
}
/** What the owner enters to connect it. */
async function enters({ d }: World, account: string): Promise<void> {
  const entries = { address: ADDRESS, password: WORD, server: 'imap.mail.me.com' };
  for (const [entry, value] of Object.entries(entries))
    await d.phone.change('POST', `/secrets/connector.${account}`, { entry, value });
  await opens({ d }, account);
}
async function opens({ d }: Pick<World, 'd'>, account: string): Promise<void> {
  const said = await d.phone.change('POST', `/accounts/${account}/reauth`, { mode: 'check' });
  assert.equal(said['status'], 'connected', `the mailbox does not open: ${JSON.stringify(said)}`);
}
interface Drafted {
  id: string;
  state: string;
  body: DraftCard;
}
const newest = ({ d }: World): Drafted => {
  const [row] = d.rows("SELECT id, state, body FROM cards WHERE kind = 'draft' ORDER BY id DESC LIMIT 1");
  assert.ok(row !== undefined, 'no draft is there');
  return {
    ...{ id: String(row['id']), state: String(row['state']) },
    body: JSON.parse(String(row['body'])) as DraftCard,
  };
};
const cardOf = ({ d }: World, id: string): Drafted => {
  const [row] = d.rows('SELECT id, state, body FROM cards WHERE id = ?', id);
  assert.ok(row !== undefined, 'the draft is gone');
  return { id, state: String(row['state']), body: JSON.parse(String(row['body'])) as DraftCard };
};
const words = (brief: string, handle = DANA) => [
  uses('draft_message', {
    ...{ op: 'draft', channel: 'mail', recipients: [{ handle }], brief },
    subject: 'The house',
  }),
  says('It is on the card.'),
];

/** What `put` gives. A part of it was made by the first versions, and what came later may not be there. */
type Found = { account: string; card: string } & Partial<Record<'gone' | 'waits', string>>;

/** The owner had said yes to it and then paused the account for a moment: it waits for one more tap, and goes once. */
async function goesNow(w: World, waits: string): Promise<void> {
  const { d } = w;
  const { state, body } = cardOf(w, waits);
  assert.deepEqual(
    [state, body.state, body.held],
    ['open', 'prepared', true],
    'a mail with a yes waits no more',
  );
  const to = (body.target as unknown as JsonObject)['to'];
  assert.deepEqual(to, [LEE]);
  // A greeting stands around it, as nobody has said who Lee is.
  assert.ok(body.text.includes(WAITS.text), body.text);
  assert.equal(await d.host.need('outbound'), 'ready');
  const smtp = await startSmtp(w.t, w.web);
  smtp.users.set(ADDRESS, WORD);
  await d.phone.answer(waits, { action: 'send_now', actionId: body.actionId ?? '' });
  await until('the mail to Lee has gone', () => cardOf(w, waits).body.state === 'sent');
  assert.deepEqual(
    smtp.taken.map((m) => m.to),
    [[LEE]],
  );
}

/**
 * A draft of an older release, whose target names no sender. The first tap brings the card up to date, and the
 * second sends what then stands on it.
 */
export async function sendsOldDraft(
  w: World,
  { account, card }: Pick<Found, 'account' | 'card'>,
): Promise<void> {
  const { d } = w;
  const now = () => cardOf(w, card).body;
  const from = (): unknown => (now().target as unknown as JsonObject)['from'];
  assert.equal(from(), undefined, 'this draft is not an old one');
  const smtp = await startSmtp(w.t, w.web);
  smtp.users.set(ADDRESS, WORD);
  assert.equal(await d.host.need('outbound'), 'ready');
  await w.sign({ kind: 'thing_setting', key: `mail:${account}:sends`, value: true });
  await assert.rejects(tapSend(d, now()), /conflict/);
  assert.deepEqual([from(), smtp.taken], [{ address: ADDRESS }, []]);
  await tapSend(d, now());
  await d.waited(UNDONE_MS);
  await until('the old draft has gone', () => now().state === 'sent');
  assert.deepEqual(
    smtp.taken.map((m) => m.to),
    [[DANA]],
  );
}

/** The draft is as the owner left it, Dana is still a friend, and the next one is written as they corrected the last. */
async function holds(w: World, card: string): Promise<void> {
  const { d } = w;
  const { body } = cardOf(w, card);
  assert.equal(body.text, OWN, 'the draft is not as the owner left it');
  assert.deepEqual((body.target as unknown as JsonObject)['to'], [DANA]);
  await w.ask(await w.thread(), SECOND.asks);
  const next = newest(w);
  assert.notEqual(next.id, card, 'nothing new was drafted');
  assert.equal(next.body.voice, 'personal-friend', 'who Dana is was forgotten');
  // The voice could also follow from the last draft. That nobody is asked who this is follows from the owner's word alone.
  assert.equal(next.body.audience, undefined, 'the owner is asked again who Dana is');
  const writer = d.script.seen.findLast((s) => JSON.stringify(s).includes(`BRIEF ${SECOND.brief}`));
  assert.ok(JSON.stringify(writer).includes(OWN), 'how the owner writes to Dana was forgotten');
}

/** What has gone stays gone, and whoever got it is nobody new. */
async function isSent(w: World, gone: string): Promise<void> {
  assert.equal(cardOf(w, gone).body.state, 'sent', 'a mail that has gone is open again');
  await w.ask(await w.thread(), AGAIN.asks);
  const again = newest(w).body;
  assert.deepEqual((again.target as unknown as JsonObject)['to'], [KIM]);
  assert.ok(!again.flags.includes('first_contact'), 'that Kim got a mail from here was forgotten');
}

/** The yes was given for the data that was left, and the mail may have gone since: it goes by nobody's old word. */
async function isOver(w: World, waits: string): Promise<void> {
  const { state, body } = cardOf(w, waits);
  assert.equal(state, 'expired', 'a mail with an old yes still waits');
  const taps = w.d.phone.answer(waits, { action: 'send_now', actionId: body.actionId ?? '' });
  await assert.rejects(taps, /expired/);
}

/** Both went out in the later build, and the older data cannot know it. So the same words to the same person ask again. */
async function asksAgain(w: World, old: string, asks: string): Promise<void> {
  await w.ask(await w.thread(), asks);
  const { draftId, rev, target } = newest(w).body;
  const { text } = cardOf(w, old).body;
  const said = (await w.d.phone.change('POST', `/drafts/${draftId}/prepare`, {
    ...{ rev, text, target: target as unknown as JsonObject },
  })) as unknown as PrepareAnswer;
  assert.match(JSON.stringify(said.rules), /dup\.unresolved/, 'it would go a second time without a word');
  assert.ok(said.earlier.length > 0, 'what may have gone before is not named');
}

/** Mail: a draft that waits, one that was sent, one that has its yes and waits, somebody known from the Sent folder, and how the owner writes to them. */
export const mail: Part = {
  ...{ name: 'mail', letter: 'e' },
  talk: {
    [FIRST.asks]: words(FIRST.brief),
    [SECOND.asks]: words(SECOND.brief),
    [SENT.asks]: words(SENT.brief, KIM),
    [AGAIN.asks]: words(AGAIN.brief, KIM),
    [WAITS.asks]: words(WAITS.brief, LEE),
    // The writer of drafts asks by itself, with what the bot wants said.
    ...Object.fromEntries(
      Object.entries(WRITTEN).map(([brief, text]) => [
        `BRIEF ${brief}`,
        [says(JSON.stringify({ text, missing: [] }))],
      ]),
    ),
  },
  async put(w) {
    const { d } = w;
    const { phone } = d;
    await mailbox(w.t, w.web, d.host.clock.now());
    const { accounts } = await phone.change('POST', '/accounts', { service: 'imap_mail', space: 'personal' });
    const { id } = (accounts as unknown as { id: string }[])[0] ?? assert.fail('nothing was made');
    await enters(w, id);
    await w.sign({ kind: 'thing_setting', key: `mail:${id}:sends`, value: true });

    // Whom the owner writes to most, and one tap that says who that is.
    await phone.change('POST', '/imports', { kind: 'people', input: { space: 'personal' } });
    const offers = () =>
      d.rows("SELECT id, change FROM proposals WHERE kind = 'audience' AND state = 'open'");
    await until('Dana is found', () => offers().some((p) => String(p['change']).includes(DANA)));
    const offer = String(offers()[0]?.['id']);
    await phone.change('POST', `/proposals/${offer}/resolve`, {
      decision: 'accept',
      editedText: 'friend',
    });

    await w.ask(await w.thread(), FIRST.asks);
    const made = newest(w);
    await phone.answer(made.id, { action: 'edit', rev: made.body.rev, text: OWN });

    const smtp = await startSmtp(w.t, w.web);
    smtp.users.set(ADDRESS, WORD);
    assert.equal(await d.host.need('outbound'), 'ready');
    await w.ask(await w.thread(), SENT.asks);
    const gone = newest(w);
    await tapSend(d, gone.body);
    await d.waited(UNDONE_MS);
    await until('the mail to Kim has gone', () => cardOf(w, gone.id).body.state === 'sent');
    assert.deepEqual(
      smtp.taken.map((m) => m.to),
      [[KIM]],
    );

    await w.ask(await w.thread(), WAITS.asks);
    const waits = newest(w);
    await tapSend(d, waits.body);
    await phone.change('POST', `/accounts/${id}/pause`);
    await w.sign({ kind: 'thing_setting', key: `connection.${id}.paused`, value: false });
    await d.waited(UNDONE_MS);
    await until('the mail to Lee waits', () => cardOf(w, waits.id).body.held === true);
    assert.equal(smtp.taken.length, 1);
    return { account: id, card: made.id, gone: gone.id, waits: waits.id };
  },
  async tries(w, found) {
    const { account, card, gone, waits } = found as Found;
    const { d } = w;
    await mailbox(w.t, w.web, d.host.clock.now());
    const kept = cardOf(w, card);
    assert.deepEqual([kept.state, kept.body.state], ['open', 'open'], 'the draft waits no more');
    await holds(w, card);
    // Only now, as a new correction says how they write as well.
    const more = `${OWN}. Sam`;
    await d.phone.answer(card, { action: 'edit', rev: kept.body.rev, text: more });
    assert.equal(cardOf(w, card).body.text, more);
    if (gone !== undefined) await isSent(w, gone);
    if (waits !== undefined) await goesNow(w, waits);
    // The same password still opens the mailbox.
    await opens(w, account);
  },
  /** What has the yes of the owner goes out in the later build, and so does the draft. The older data has both as waiting. */
  async between(w, found) {
    const { account, card, waits } = found as Found;
    const { d } = w;
    await mailbox(w.t, w.web, d.host.clock.now());
    await opens(w, account);
    if (waits === undefined) return {};
    await goesNow(w, waits);
    await tapSend(d, cardOf(w, card).body);
    await d.waited(UNDONE_MS);
    await until('the mail to Dana has gone', () => cardOf(w, card).body.state === 'sent');
    return { went: [waits, card] };
  },
  /** The password was in the Keychain of the Mac that is gone. The draft may have gone out since the data was kept. */
  async returns(w, found, way) {
    const { account, card, gone, waits } = found as Found;
    const { d } = w;
    await mailbox(w.t, w.web, d.host.clock.now());
    if (way === 'set') await enters(w, account);
    await holds(w, card);
    const { rev } = cardOf(w, card).body;
    await assert.rejects(d.phone.answer(card, { action: 'edit', rev, text: 'Come by.' }), /expired/);
    if (gone !== undefined) await isSent(w, gone);
    if (waits !== undefined) await isOver(w, waits);
    await opens(w, account);
    if (waits === undefined || (found['between'] as JsonObject | undefined)?.['went'] === undefined) return;
    await w.sign({ kind: 'thing_setting', key: `mail:${account}:sends`, value: true });
    await asksAgain(w, waits, WAITS.asks);
    await asksAgain(w, card, FIRST.asks);
  },
};
