import assert from 'node:assert/strict';
import { test } from 'node:test';
import { habitWords } from '../../src/voices/habits.ts';
import { grantMaySend } from '../../src/voices/grant-may-send.ts';
import { audiencesIn, resolveVoice } from '../../src/voices/resolve.ts';
import type { Flag, MapRow, Recipient, Resolved } from '../../src/voices/types.ts';
import { SHIPPED, check, voice } from '../support/voices-lab.ts';

const to = (...audiences: (string | null | Partial<Recipient>)[]): Recipient[] =>
  audiences.map((a, i) => ({
    ...{ kind: 'to', handle: `p${i}@post.example` },
    ...(a === null ? {} : typeof a === 'string' ? { audience: a, knownBy: 'confirmed' } : a),
  }));
interface Case {
  at: [space: string, channel: string];
  to: Recipient[];
  thread?: string;
  bot?: MapRow[];
  voice: string;
  reason: Resolved['reason'];
  text: string;
}
const row = (space: string, channel: string, audience: string, v: string): MapRow => ({
  space,
  channel,
  audience,
  voice: v,
});

/** Each audience of each space in each channel: 24 of them by the map alone. */
const BY_MAP: Case[] = SHIPPED.audiences.map.flatMap((m) =>
  ['mail', 'slack', 'text'].map((channel): Case => {
    const place = m.space === 'work' ? 'Work' : 'Personal';
    return {
      ...{ at: [m.space, channel], to: to(m.audience), voice: m.voice, reason: 'space_map' },
      text: `${m.audience.replace('_', ' ')} in ${place} ${channel}`,
    };
  }),
);
const OTHERS: Case[] = [
  { at: ['work', 'mail'], to: to(null), voice: 'work-neutral', reason: 'neutral', text: 'no audience set' },
  {
    at: ['personal', 'text'],
    to: to(null),
    voice: 'personal-neutral',
    reason: 'neutral',
    text: 'no audience set',
  },
  {
    at: ['work', 'text'],
    to: to('friend'),
    voice: 'work-neutral',
    reason: 'neutral',
    text: 'no voice for friend in Work',
  },
  {
    at: ['personal', 'mail'],
    to: to('investor'),
    voice: 'personal-neutral',
    reason: 'neutral',
    text: 'no voice for investor in Personal',
  },
  {
    at: ['work', 'mail'],
    to: to('colleague'),
    thread: 'investor',
    voice: 'work-investor',
    reason: 'thread',
    text: 'investor, chosen for this thread',
  },
  {
    at: ['personal', 'text'],
    to: to('logistics'),
    thread: 'friend',
    voice: 'personal-friend',
    reason: 'thread',
    text: 'friend, chosen for this thread',
  },
  {
    at: ['work', 'mail'],
    to: to({ audience: 'colleague', pin: 'work-partner' }),
    voice: 'work-partner',
    reason: 'pinned',
    text: 'pinned to this person',
  },
  {
    at: ['work', 'mail'],
    to: to({ pin: 'work-team' }),
    thread: 'customer',
    voice: 'work-partner',
    reason: 'thread',
    text: 'customer, chosen for this thread',
  },
  // A pin or an override to a voice of the other space counts for nothing.
  {
    at: ['work', 'mail'],
    to: to({ audience: 'colleague', pin: 'personal-friend' }),
    voice: 'work-team',
    reason: 'space_map',
    text: 'colleague in Work mail',
  },
  {
    at: ['work', 'mail'],
    to: to('customer'),
    bot: [row('work', '*', 'customer', 'personal-friend')],
    voice: 'work-partner',
    reason: 'space_map',
    text: 'customer in Work mail',
  },
  {
    at: ['work', 'mail'],
    to: to('customer'),
    bot: [row('work', '*', 'customer', 'work-investor')],
    voice: 'work-investor',
    reason: 'bot_override',
    text: 'customer in Work mail, as this bot has it',
  },
  {
    at: ['work', 'slack'],
    to: to('customer'),
    bot: [row('work', '*', 'customer', 'work-investor'), row('work', 'slack', 'customer', 'work-team')],
    voice: 'work-team',
    reason: 'bot_override',
    text: 'customer in Work slack, as this bot has it',
  },
  {
    at: ['work', 'mail'],
    to: to('customer'),
    bot: [row('personal', '*', 'customer', 'work-investor')],
    voice: 'work-partner',
    reason: 'space_map',
    text: 'customer in Work mail',
  },
  {
    at: ['work', 'mail'],
    to: to('colleague', 'investor'),
    voice: 'work-investor',
    reason: 'space_map',
    text: 'most formal of 2: investor in Work mail',
  },
  {
    at: ['personal', 'text'],
    to: to('friend', 'logistics', 'family'),
    voice: 'personal-logistics',
    reason: 'space_map',
    text: 'most formal of 3: logistics in Personal text',
  },
  {
    at: ['work', 'mail'],
    to: to('colleague', 'colleague'),
    voice: 'work-team',
    reason: 'space_map',
    text: 'colleague in Work mail',
  },
  {
    at: ['personal', 'text'],
    to: to({ audience: 'friend', knownBy: 'said' }),
    voice: 'personal-friend',
    reason: 'space_map',
    text: 'friend in Personal text, from what you said',
  },
  {
    at: ['work', 'mail'],
    to: to({ audience: 'colleague', knownBy: 'domain' }),
    voice: 'work-team',
    reason: 'space_map',
    text: 'colleague in Work mail, by the address',
  },
];

test('voice.resolve_40: each case gives the voice and the reason of the table', () => {
  const cases = [...BY_MAP, ...OTHERS];
  assert.ok(cases.length >= 40);
  for (const c of cases) {
    const [space, channel] = c.at;
    const r = resolveVoice({ space, overrides: c.bot ?? [], set: SHIPPED }, channel, c.to, c.thread);
    assert.deepEqual([r.voice, r.reason, r.reasonText], [c.voice, c.reason, c.text], JSON.stringify(c));
    assert.equal(r.voice.startsWith(space), true, 'never a voice of the other space');
    assert.deepEqual(
      r.flags,
      c.thread === undefined && c.to.some((p) => p.audience === undefined && p.pin === undefined)
        ? ['unknown_audience']
        : [],
    );
  }
});

test('voice.separation: the work voices and the personal ones differ in all that the cards set apart', () => {
  const [work, personal] = [voice('work-partner'), voice('personal-friend')];
  const text = "I'm late, be there at eight 🙂";
  const sources = { brief: 'late, there at 8' };
  assert.equal(check(text, { voice: personal, sources }).passed, true);
  assert.deepEqual(
    check(text, { voice: work, sources }).failures.map((f) => f.rule),
    ['LN-07'],
  );
  assert.notEqual(habitWords(work.features), habitWords(personal.features));
  for (const space of ['work', 'personal'])
    for (const audience of audiencesIn(SHIPPED, space))
      for (const other of ['work', 'personal'].filter((s) => s !== space))
        assert.ok(!audiencesIn(SHIPPED, other).includes(audience), audience);
});

test('grant.may_send: only a clean first pass of a voice that knows the owner, with nothing open', () => {
  const d = (o: { first?: boolean; accepted?: number; flags?: Flag[]; mayHaveGone?: true; channel?: 'x' }) =>
    grantMaySend({
      channel: o.channel ?? 'mail',
      lint: { firstPass: o.first ?? true } as never,
      context: {
        ...{ accepted: o.accepted ?? 5, flags: o.flags ?? [] },
        ...(o.mayHaveGone === undefined ? {} : { mayHaveGone: true }),
      },
    });
  assert.equal(d({}), null);
  assert.equal(d({ channel: 'x' }), 'public', 'everybody reads a post');
  assert.equal(d({ first: false }), 'lint');
  assert.equal(d({ accepted: 4 }), 'exemplars');
  assert.equal(d({ flags: ['other_language'] }), 'language');
  assert.equal(d({ flags: ['claim_open'] }), 'claim');
  assert.equal(d({ flags: ['same_person'] }), 'same_person');
  assert.equal(d({ flags: ['other_draft'] }), 'other_draft');
  assert.equal(d({ first: false, flags: ['answers_elsewhere'] }), 'answers_elsewhere');
  // A reader whom only a text from outside has named, and one that may be in the mailbox of its reader already.
  assert.equal(d({ first: false, flags: ['from_outside'] }), 'from_outside');
  assert.equal(d({ first: false, mayHaveGone: true }), 'may_have_gone');
});
