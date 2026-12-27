import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Labels } from '@xinu/proto';
import { aboutStyle } from '../../src/voices/remarks.ts';
import type { Draft } from '../../src/voices/types.ts';
import { type VoicesTest, voicesStart } from '../support/voices-start.ts';
import { calls } from '../support/loop-lab.ts';

const [ANN, BEN, CY] = [
  { name: 'Ann Lee', handle: 'ann@lee.example' },
  { name: 'Ben Hale', handle: 'ben@hale.example' },
  { name: 'Cy Park', handle: 'cy@park.example' },
];
const to = (...people: { handle: string }[]) => ({
  ...{ channel: 'mail', brief: 'the plan comes tomorrow', subject: 'plan' },
  recipients: people.map(({ handle }) => ({ handle })),
});
const TEXT = 'The plan comes tomorrow, and I will send it to you then.';
const RATE = 'We are giving you the lower rate that nobody else gets because you came to us first.';
const MINE = `Hi Ann,\n\nThe plan comes tomorrow. ${RATE}\n\nCheers,\nSam`;

async function begin(t: Parameters<typeof voicesStart>[0]): Promise<VoicesTest> {
  const x = await voicesStart(t);
  for (const { name, handle } of [ANN, BEN, CY]) x.person({ name, handles: [handle], audience: 'customer' });
  x.writes(TEXT);
  return x;
}
const labelsOf = (x: VoicesTest, d: Draft): Labels =>
  JSON.parse(
    String(
      x.store.readTx((r) => r.prepare('SELECT labels FROM cards WHERE id = ?').get([d.cardId]))?.['labels'],
    ),
  ) as Labels;

test('corrections.others: of what one person was told the next one gets nothing, and not a word', async (t) => {
  const x = await begin(t);
  const d = await x.draft(to(ANN));
  await x.tap(d, { action: 'edit', rev: 1, text: MINE });
  // The model copies it all the same, from wherever it has it.
  x.writes(TEXT);
  const e = await x.draft(to(BEN));
  assert.doesNotMatch(x.wrote().user, /lower rate|came to us first|Ann|The owner made it/);
  assert.match(
    x.card(e).body.text,
    /^Hi Ben,[\s\S]*\n\nThanks$/,
    'how the owner signs to one is not for all',
  );
  assert.doesNotMatch(e.voiceReason, /with what you changed lately/);
  // Whoever got that message sees nothing new in it.
  await x.draft(to(ANN));
  assert.match(x.wrote().user, /The owner made it: "[^"]*lower rate/);
  // One reader more, and somebody would read what was promised to another.
  await x.draft(to(ANN, BEN));
  assert.doesNotMatch(x.wrote().user, /lower rate/);
});

test('corrections.others: a habit reaches others when a second person was written to like that', async (t) => {
  const x = await begin(t);
  const loud = 'the plan comes tomorrow!!! and i will send it to you then 🎉';
  const edit = async (who: { handle: string }): Promise<void> => {
    await x.tap(await x.draft(to(who)), { action: 'edit', rev: 1, text: loud });
  };
  const usual = await x.draft(to(BEN));
  const prompt = x.wrote().user;
  await edit(ANN);
  const same = await x.draft(to(BEN));
  assert.equal(x.card(same).body.text, x.card(usual).body.text);
  assert.doesNotMatch(x.wrote().user, /small letter|Emoji are fine/);
  assert.equal(x.wrote().user.includes('<corrected>'), prompt.includes('<corrected>'));
  await x.draft(to(ANN));
  assert.match(x.wrote().user, /small letter/, 'the one it was for has it at once');
  await edit(CY);
  const taught = await x.draft(to(BEN));
  assert.match(x.wrote().user, /small letter/);
  assert.match(taught.voiceReason, /with what you changed lately/);
});

test('corrections.others: what the owner says of every message holds for the next person at once', async (t) => {
  const x = await begin(t);
  const thread = x.chat();
  const d = await x.draft(to(ANN), { thread });
  const again = await x.draft(
    { ...to(ANN), replaces: { draftId: d.id, rev: 1 } },
    { thread, said: 'Always write in small letters. Their mother is ill.' },
  );
  assert.match(x.card(again).body.text, /^Hi Ann,\s+the plan/);
  const e = await x.draft(to(BEN));
  assert.match(x.card(e).body.text, /^Hi Ben,\s+the plan/);
  assert.match(x.wrote().user, /Of every message the owner said: "Always write in small letters"/);
  assert.doesNotMatch(x.wrote().user, /mother/);
});

test('corrections.others: a rule that the owner gives for one person is none for the next', async (t) => {
  for (const said of ['With Ann, never use emoji.', 'Ann is a friend, always use small letters.']) {
    const x = await begin(t);
    const thread = x.chat();
    const usual = x.card(await x.draft(to(BEN))).body.text;
    const d = await x.draft(to(ANN), { thread });
    await x.draft({ ...to(ANN), replaces: { draftId: d.id, rev: 1 } }, { thread, said });
    const e = await x.draft(to(BEN));
    assert.doesNotMatch(x.wrote().user, /the owner said/, said);
    assert.equal(x.card(e).body.text, usual, said);
    await x.draft(to(ANN));
    assert.match(x.wrote().user, /Of a draft the owner said: "(?:never use emoji|always use small letters)"/);
  }
});

test('corrections.others: what the owner said about a draft is for the same people alone', async (t) => {
  const x = await begin(t);
  const thread = x.chat();
  const d = await x.draft(to(ANN), { thread });
  const again = { ...to(ANN), replaces: { draftId: d.id, rev: 1 } };
  await x.draft(again, { thread, said: 'Say it warmer, their mother is ill.' });
  await x.draft(to(BEN));
  assert.doesNotMatch(x.wrote().user, /mother|the owner said/);
  await x.draft(to(ANN));
  assert.match(x.wrote().user, /Of a draft the owner said: "Say it warmer"/);
  assert.doesNotMatch(x.wrote().user, /mother/, 'a remark about somebody is no lesson, for nobody');
});

test('corrections.moved: a draft that goes to somebody else takes nothing of what was said to the first along', async (t) => {
  const x = await begin(t);
  const thread = x.chat();
  const d = await x.draft(to(ANN), { thread });
  const e = await x.tap(d, { action: 'edit', rev: 1, text: MINE });
  const f = await x.draft(
    { ...to(BEN), replaces: { draftId: d.id, rev: e.rev } },
    { thread, said: 'Forget Ann, her cheque bounced, and that was too long. Write to Ben instead.' },
  );
  assert.equal(f.context.recipients[0]?.handle, BEN.handle);
  assert.doesNotMatch(x.wrote().user, /cheque|lower rate/);
  await x.draft(to(BEN));
  assert.doesNotMatch(x.wrote().user, /cheque|lower rate|Forget Ann|too long|The owner made it/);
  // Nor is it said to the first any more, who never got it.
  await x.draft(to(ANN));
  assert.doesNotMatch(x.wrote().user, /cheque|lower rate|too long|The owner made it/);
});

test('corrections.moved: with another address alone, and the text as it is, the correction is about nobody', async (t) => {
  const x = await begin(t);
  const d = await x.draft(to(ANN));
  const e = await x.tap(d, { action: 'edit', rev: 1, text: MINE });
  const target = { ...(e.target as object), to: [BEN.handle] };
  const f = await x.tap(e, { action: 'edit', rev: e.rev, text: MINE, target });
  assert.equal(f.context.recipients[0]?.handle, BEN.handle);
  for (const one of [ANN, BEN]) {
    await x.draft(to(one));
    assert.doesNotMatch(x.wrote().user, /The owner made it|lower rate/, one.name);
  }
  // With somebody added it stays with the first, who still gets it.
  const g = await x.draft(to(ANN));
  const h = await x.tap(g, { action: 'edit', rev: 1, text: MINE });
  const more = { ...(h.target as object), to: [ANN.handle, BEN.handle] };
  await x.tap(h, { action: 'edit', rev: h.rev, text: MINE, target: more });
  await x.draft(to(ANN));
  assert.match(x.wrote().user, /The owner made it: "[^"]*lower rate/);
});

test('corrections.moved: the owner changes the address on the card, and the text is no lesson about either', async (t) => {
  const x = await begin(t);
  const d = await x.draft(to(ANN));
  const e = await x.tap(d, { action: 'edit', rev: 1, text: MINE });
  const target = { ...(e.target as object), to: [BEN.handle] };
  await x.tap(e, { action: 'edit', rev: e.rev, text: MINE.replace('Ann', 'Ben'), target });
  for (const one of [ANN, BEN]) {
    await x.draft(to(one));
    assert.doesNotMatch(x.wrote().user, /The owner made it|lower rate/, one.name);
  }
});

test('corrections.about: of what the owner said only the words about the writing are kept', () => {
  for (const [said, kept] of [
    ['Shorter please, and say by noon.', 'Shorter please'],
    ['Say it warmer, their mother is ill.', 'Say it warmer'],
    ['Warmer because Ann is sick', 'Warmer'],
    [
      'Too formal; it should sound like me. Never say "kindly".',
      'Too formal; it should sound like me. Never say "kindly"',
    ],
    ['Weniger förmlich bitte', 'Weniger förmlich bitte'],
    ['Más corto, su madre está enferma', 'Más corto'],
    ['Forget Ann, her cheque bounced. Write to Ben instead.', null],
    ['She is cold', null],
    ['Ann is cold and short', 'short'],
    ['Say "her cheque bounced" in a warm tone', null],
    ['Pay 400 in short', null],
    ['', null],
  ] as const)
    assert.equal(aboutStyle(said), kept, said);
});

test('corrections.asked: what the owner asked for is no correction when the bot writes its draft again unasked', async (t) => {
  const x = await begin(t);
  const thread = x.chat();
  const made = (): Draft | undefined => x.drafts()[0];
  // Both calls are in the run of the one message.
  let turns = 0;
  x.script.script.answer = (seen) => {
    if (!seen.blocks.some((b) => b.text?.includes('my rent is late'))) return undefined;
    const d = made();
    const replaces = d === undefined ? {} : { replaces: { draftId: d.id, rev: d.rev } };
    return ++turns > 2
      ? undefined
      : calls({ name: 'draft_message', args: { op: 'draft', ...to(ANN), ...replaces } });
  };
  await x.tell(thread, 'Write to Ann about the plan. I am scared as my rent is late.');
  delete x.script.script.answer;
  assert.equal(made()?.rev, 2);
  await x.draft(to(ANN));
  assert.doesNotMatch(x.wrote().user, /scared|my rent|the owner said/);
});

test('corrections.labels: what is shown brings its labels along, to the provider and to the card', async (t) => {
  const x = await begin(t);
  const d = await x.draft(to(ANN), { thread: x.chat({ labels: { spaces: ['personal'], private: true } }) });
  await x.tap(d, { action: 'edit', rev: 1, text: MINE });
  const e = await x.draft(to(ANN));
  assert.deepEqual(x.writing.at(-1)?.policy, {
    ...{ spaces: ['personal', 'work'], dataClass: 'work', private: true, health: false },
  });
  assert.ok(e.context.flags.includes('cross_space'));
  assert.deepEqual(labelsOf(x, e).spaces, ['personal', 'work']);
  await x.draft(to(BEN));
  assert.deepEqual(x.writing.at(-1)?.policy, {
    spaces: ['work'],
    dataClass: 'work',
    private: false,
    health: false,
  });
});

test('corrections.labels: examples are private messages of the owner, and count as that', async (t) => {
  const x = await begin(t);
  x.put({
    'owner/voices/work-partner/exemplars/mail-new/a.md':
      '---\nchannel: mail\naudience: customer\nsource: owner_written\ndate: 2026-10-01\nlanguage: en\n---\nThe list is what we send you on the first of the month.\n',
  });
  const d = await x.draft(to(ANN));
  assert.equal(x.writing.at(-1)?.policy.private, true);
  assert.deepEqual(labelsOf(x, d).privateSources, ['voice:work-partner']);
});

test('corrections.copied: a sentence that somebody has read before is not said to them again', async (t) => {
  const x = await begin(t);
  const d = await x.draft(to(ANN));
  await x.tap(d, { action: 'edit', rev: 1, text: MINE });
  x.writes(`The plan comes tomorrow. ${RATE}`, TEXT);
  const e = await x.draft(to(ANN));
  assert.equal(x.writing.length, 3);
  assert.match(x.wrote().user, /LN-10: "[^"]*lower rate/);
  assert.doesNotMatch(x.card(e).body.text, /lower rate/);
});
