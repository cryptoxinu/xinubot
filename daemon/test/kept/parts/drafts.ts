import assert from 'node:assert/strict';
import type { DraftCard, JsonObject } from '@xinu/proto';
import { validateHandoffAnswer } from '@xinu/proto/validators';
import type { DaemonModule } from '../../../src/host.ts';
import { FixtureChannel } from '../../fakes/fixture-channel.ts';
import type { Seen, Turn } from '../../support/scripted-provider/script.ts';
import type { Part, World } from '../part.ts';
import { finds, says } from '../talk.ts';

const NORA = { handle: '+12125550101', entity: 'Nora' };
/** What the owner asks for, what the bot passes on, and what the model writes. */
const LATE = {
  asks: "Text my friend Nora that I'm late tonight, there by eight.",
  brief: 'late tonight, there by eight',
  text: "I'm running late tonight, sorry. I'll be there by eight.",
};
const CINEMA = {
  asks: 'Ask my friend Nora about the cinema on Saturday.',
  brief: 'cinema on Saturday, does it suit',
  text: 'cinema on Saturday? does it suit',
};
const OWN = 'late tonight sorry, there by eight';

const wordsOf = (seen: Seen): string =>
  [...seen.head.map((h) => h.body), ...seen.blocks.map((b) => b.text ?? b.body)].join('\n');
/** The model that writes the text itself is asked in another way than a bot. */
export function writes(seen: Seen): Turn | undefined {
  const brief = /^BRIEF .*$/m.exec(wordsOf(seen))?.[0];
  if (brief === undefined || seen.tools.length > 0) return undefined;
  // Another part may have a text written too, and says itself what the model answers.
  const its = [LATE, CINEMA].find((x) => brief.includes(x.brief));
  return its && says(JSON.stringify({ text: its.text, missing: [] }));
}
/** Texts have no channel yet, so a made-up one stands beside the voices. Nothing in it can send. Mail has its own. */
export const withTexts = (m: DaemonModule): DaemonModule => {
  const channel = new FixtureChannel().module(['apple_messages']);
  return { ...m, wire: (h) => void (channel.wire(h), m.wire(h)) };
};

const cardIn = ({ d }: World, thread: string): { id: string; body: DraftCard } => {
  const [row] = d.rows("SELECT id, body FROM cards WHERE kind = 'draft' AND thread_id = ?", thread);
  assert.ok(row !== undefined, 'the draft is not there');
  return { id: String(row['id']), body: JSON.parse(String(row['body'])) as DraftCard };
};
const passesOn = (brief: string): Turn =>
  finds('draft_message', 'draft', { channel: 'text', recipients: [NORA], brief });

/** The draft is as the owner left it, and the next one to that person is written like it. */
async function holds(
  w: World,
  { thread, voice, handoff }: JsonObject,
): Promise<{ id: string; body: DraftCard }> {
  const { id, body } = cardIn(w, thread as string);
  assert.deepEqual([body.text, body.voice], [OWN, voice], 'the draft is not as the owner left it');
  // Older installations kept the draft alone.
  if (handoff !== undefined) {
    assert.ok(typeof handoff === 'string');
    const [copy] = w.d.rows(
      'SELECT state FROM handoffs WHERE id = ? AND draft_id = ?',
      handoff,
      body.draftId,
    );
    assert.equal(copy?.['state'], 'not_sent', 'the owner said this copy did not go');
  }
  const known = w.d.rows(
    'SELECT name, audience FROM entities WHERE audience_confirmed = 1 AND name = ?',
    NORA.entity,
  );
  assert.deepEqual(
    known.map((x) => [x['name'], x['audience']]),
    [[NORA.entity, 'friend']],
    'who somebody is has to be said again',
  );
  const next = await w.thread();
  await w.ask(next, CINEMA.asks);
  assert.match(
    cardIn(w, next).body.voiceReason,
    /as you changed the last one to them/,
    'what the owner has changed teaches nothing any more',
  );
  return { id, body };
}
const stateOf = ({ d }: World, id: string): unknown =>
  d.rows('SELECT state FROM drafts WHERE card_id = ?', id)[0]?.['state'];

/** A text that the owner has changed, to somebody of whom they have said who it is. */
export const drafts: Part = {
  ...{ name: 'drafts', letter: 'c' },
  talk: Object.fromEntries(
    [LATE, CINEMA].map(({ asks, brief }) => [asks, [passesOn(brief), says('It is on the card.')]]),
  ),
  async put(w) {
    const { d } = w;
    d.store.tx((t) => {
      FixtureChannel.connect(t, 'personal', 'Sam', ['apple_messages']);
    });
    const thread = await w.thread();
    await w.ask(thread, LATE.asks);
    const { id, body } = cardIn(w, thread);
    assert.equal(body.text, LATE.text);
    await d.phone.answer(id, { action: 'edit', rev: body.rev, text: OWN });
    await d.phone.answer(id, {
      action: 'audience',
      scope: 'person',
      handle: NORA.handle,
      audience: 'friend',
    });
    const { rev } = cardIn(w, thread).body;
    const copy = await d.phone.answer(id, { action: 'handoff', rev });
    assert.ok(validateHandoffAnswer(copy));
    assert.deepEqual([copy.participants, copy.text], [[NORA.handle], OWN]);
    await d.phone.answer(id, { action: 'not_sent', handoffId: copy.id });
    return { thread, voice: body.voice, handoff: copy.id };
  },
  async tries(w, found) {
    const { id, body } = await holds(w, found);
    await w.d.phone.answer(id, { action: 'discard', rev: body.rev });
    assert.equal(stateOf(w, id), 'discarded', 'the owner cannot put the draft away');
  },
  /** It can be read and no longer sent: it may have gone out since the data was kept. */
  async returns(w, found) {
    const { id, body } = await holds(w, found);
    assert.equal(stateOf(w, id), 'expired', 'the draft could go out a second time');
    await assert.rejects(w.d.phone.answer(id, { action: 'discard', rev: body.rev }), /expired/);
  },
};
