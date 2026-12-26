import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { DraftCard, JsonObject } from '@xinu/proto';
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
const DAY = 24 * 60 * 60_000;
/** What the owner asks for before the update and after it, and what the bot makes of that. */
const FIRST = { asks: 'Write Dana that the key is at the desk.', brief: 'the key is at the front desk' };
const SECOND = { asks: 'Write Dana that the door is open.', brief: 'the door is open until six' };
const SENT = { asks: 'Write Kim that the lamp works again.', brief: 'the lamp works again' };
const AGAIN = { asks: 'Write Kim that the lamp is new.', brief: 'the lamp is a new one' };
const WRITTEN = {
  [FIRST.brief]: "The key's at the front desk, so just ask there.",
  [SECOND.brief]: "The door's open until six, so come by.",
  [SENT.brief]: 'The lamp works again, so no need to come.',
  [AGAIN.brief]: 'The lamp is a new one, by the way.',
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

/** Mail: a draft that waits, one that was sent, somebody known from the Sent folder, and how the owner writes to them. */
export const mail: Part = {
  ...{ name: 'mail', letter: 'e' },
  talk: {
    [FIRST.asks]: words(FIRST.brief),
    [SECOND.asks]: words(SECOND.brief),
    [SENT.asks]: words(SENT.brief, KIM),
    [AGAIN.asks]: words(AGAIN.brief, KIM),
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
    for (const [entry, value] of Object.entries({
      address: ADDRESS,
      password: WORD,
      server: 'imap.mail.me.com',
    }))
      await phone.change('POST', `/secrets/connector.${id}`, { entry, value });
    const said = await phone.change('POST', `/accounts/${id}/reauth`, { mode: 'check' });
    assert.equal(said['status'], 'connected', JSON.stringify(said));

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
    await d.waited(10_500);
    await until('the mail to Kim has gone', () => cardOf(w, gone.id).body.state === 'sent');
    assert.deepEqual(
      smtp.taken.map((m) => m.to),
      [[KIM]],
    );
    return { account: id, card: made.id, gone: gone.id };
  },
  async tries(w, found) {
    const { account, card, gone } = found as Record<'account' | 'card' | 'gone', string>;
    const { d } = w;
    await mailbox(w.t, w.web, d.host.clock.now());
    // The draft waits as the owner left it.
    const kept = cardOf(w, card);
    assert.deepEqual(
      [kept.state, kept.body.state, kept.body.text],
      ['open', 'open', OWN],
      'the draft waits no more',
    );
    assert.deepEqual((kept.body.target as unknown as JsonObject)['to'], [DANA]);
    // Dana is still a friend, and the next draft is written as the owner has corrected the last one.
    await w.ask(await w.thread(), SECOND.asks);
    const next = newest(w);
    assert.notEqual(next.id, card, 'nothing new was drafted');
    assert.equal(next.body.voice, 'personal-friend', 'who Dana is was forgotten');
    // The voice could also follow from the last draft. That nobody is asked who this is follows from the owner's word alone.
    assert.equal(next.body.audience, undefined, 'the owner is asked again who Dana is');
    const writer = d.script.seen.findLast((s) => JSON.stringify(s).includes(`BRIEF ${SECOND.brief}`));
    assert.ok(JSON.stringify(writer).includes(OWN), 'how the owner writes to Dana was forgotten');
    // Only now, as a new correction says how they write as well.
    const more = `${OWN}. Sam`;
    await d.phone.answer(card, { action: 'edit', rev: kept.body.rev, text: more });
    assert.equal(cardOf(w, card).body.text, more);
    // What has gone stays gone, and whoever got it is nobody new.
    assert.equal(cardOf(w, gone).body.state, 'sent', 'a mail that has gone is open again');
    await w.ask(await w.thread(), AGAIN.asks);
    const again = newest(w).body;
    assert.deepEqual((again.target as unknown as JsonObject)['to'], [KIM]);
    assert.ok(!again.flags.includes('first_contact'), 'that Kim got a mail from here was forgotten');
    // The same password still opens the mailbox.
    const said = await d.phone.change('POST', `/accounts/${account}/reauth`, { mode: 'check' });
    assert.equal(said['status'], 'connected', 'the mailbox does not open any more');
  },
};
