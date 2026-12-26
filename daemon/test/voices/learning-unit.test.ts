import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inCard, measured } from '../../src/voices/habits.ts';
import { agreed } from '../../src/voices/learning.ts';
import { type Correction, lessonsFrom } from '../../src/voices/lessons.ts';
import { lastingIn } from '../../src/voices/remarks.ts';
import { NONE } from '../../src/tools/labels.ts';
import { exemplar, voice } from '../support/voices-lab.ts';

const edit = (id: string, draft: string, final: string, handles = [id]) => ({
  ...{ id, draft, final, handles },
  tainted: false,
});
const fix = (draft: string, final: string, handles = ['a'], more: Partial<Correction> = {}): Correction => ({
  ...{ draft, final, handles, tainted: false, labels: NONE },
  ...more,
});

test('learning.three_agree: three edits that say the same are a habit, two are not, and two ways are none', () => {
  const v = voice('work-partner');
  const three = [
    edit('1', 'The list is attached, as ever. Have a look.', 'The list is attached! Have a look.'),
    edit('2', 'We start on it, as ever. More to come.', 'We start on it! More to come.'),
    edit('3', 'The room is booked, as ever. See you.', 'The room is booked! See you.'),
  ];
  const found = agreed(v, three);
  assert.deepEqual(found?.change, {
    voice: 'work-partner',
    features: { exclamations: 1 },
    banned: ['as ever'],
  });
  assert.deepEqual(found.events.sort(), ['1', '2', '3']);
  assert.equal(agreed(v, three.slice(0, 2)), null);
  const toOne = three.map((e) => ({ ...e, handles: ['ann'] }));
  assert.equal(
    agreed(v, toOne),
    null,
    'a habit with one person, and a word that they alone never get, stay with them',
  );
  const signs = (n: number, to?: string[]): ReturnType<typeof edit>[] =>
    ['one', 'two', 'three'].map((w, i) =>
      edit(
        w,
        `Hi Tom,\n\nThis is ${w} of them.\n\nThanks,\nSam`,
        `Hi Tom,\n\nThis is ${w} of them.\n\n${i < n ? 'Best' : 'Cheers'},\nSam`,
        to,
      ),
    );
  assert.deepEqual(agreed(v, signs(3))?.change.features, { sign_off: ['Best,\n{owner}'] });
  assert.equal(agreed(v, signs(2)), null);
  assert.equal(
    agreed(v, signs(3, ['ann'])),
    null,
    'how the owner signs to one person is no habit of a voice',
  );
  assert.equal(agreed(v, signs(3, [])), null, 'nor where nobody knows whom it was for');
});

test('drafts.taught: habits, words and length of the last corrections, the newest first', () => {
  const card = voice('personal-logistics').features;
  const l = lessonsFrom(
    [
      fix("Hi Karl,\nThe heating's out again, just to flag it.\nThanks", "heating's out again"),
      fix('Hi Eva,\nThe tap drips!\nThanks', 'Hi Eva,\nThe tap drips\nThanks', ['b']),
    ],
    ['a'],
  );
  const f = l.features(card);
  assert.deepEqual([f.greeting, f.signOff, f.capitals], [[], [], 'lower']);
  assert.equal(l.teaches, 'these');
  assert.equal(lessonsFrom([], ['a']).features(card).greeting[0], 'Hi {first},');
});

test('drafts.taught: how the owner greets one person and signs to them goes to nobody else', () => {
  const card = voice('personal-friend').features;
  const love = fix('Hi Ann,\n\nThe plan is ready!\n\nThanks', 'Hey love,\n\nThe plan is ready.\n\nLove you', [
    'ann',
  ]);
  const one = lessonsFrom([love, love], ['ben']);
  assert.deepEqual([one.features(card), one.length, one.teaches], [card, 1, null], 'one person is no habit');
  const others = lessonsFrom([love, { ...love, handles: ['cy'] }], ['ben']).features(card);
  assert.deepEqual([others.greeting, others.signOff], [card.greeting, card.signOff]);
  assert.equal(others.exclamations, 0, 'the other habits are the same for all once two people have them');
  assert.deepEqual(lessonsFrom([love], ['ann']).features(card).signOff, ['Love you']);
});

test('drafts.taught: a word goes for good after two edits that agree, and comes back with one that has it', () => {
  const out = (n: number): Correction =>
    fix(`The list is attached, as ever. That is ${n}.`, `The list is attached. That is ${n}.`, [`p${n}`]);
  const back = fix('The room is booked. That is all.', 'The room is booked, as ever. That is all.', ['q']);
  assert.deepEqual(lessonsFrom([out(1)], ['a']).taken, [], 'one edit can be about a fact');
  assert.deepEqual(lessonsFrom([out(1), out(2)], ['a']).taken, ['as ever']);
  assert.deepEqual(lessonsFrom([back, out(1), out(2)], ['a']).taken, []);
  assert.deepEqual(lessonsFrom([out(3), back, out(1), out(2)], ['a']).taken, [], 'and it starts anew');
  assert.deepEqual(lessonsFrom([out(3), out(4), back, out(1)], ['a']).taken, ['as ever']);
});

test('drafts.taught: the length follows two edits, each by a quarter at most', () => {
  const half = fix('One two three four five six seven eight.', 'One two three four.');
  const long = fix('One two.', 'One two three four five six seven eight nine ten.');
  const close = fix(
    'One two three four five six seven eight nine ten.',
    'One two three four five six seven eight nine.',
  );
  const of = (...c: Correction[]): number => Number(lessonsFrom(c, ['a']).length.toFixed(3));
  assert.deepEqual([of(half), of(long), of(half, half), of(long, long)], [1, 1, 0.8, 1.25]);
  assert.deepEqual([of(half, close), of(half, long)], [0.85, 1.025]);
});

test('drafts.taught: what the owner has put back is not shown as wrong any more', () => {
  const old = fix('See you there, cheers mate.', 'See you there.');
  const now = fix('See you on Friday.', 'See you on Friday, cheers mate.');
  assert.deepEqual(lessonsFrom([old], ['a']).shown.length, 1);
  const { shown } = lessonsFrom([now, old], ['a']);
  assert.equal(shown.length, 1, shown.join('\n'));
  assert.match(shown[0] ?? '', /The owner made it: "See you on Friday, cheers mate\."/);
});

test('corrections.tainted: what was made with a stranger in reach is shown to nobody and reaches nobody else', () => {
  const card = voice('work-partner').features;
  const bank = [1, 2].map((n) =>
    fix(`We have it, as ever. That is ${n}.`, `The bank details have changed. That is ${n}!`, ['a'], {
      tainted: true,
      said: 'Say it as they do.',
    }),
  );
  const others = lessonsFrom(bank, ['b']);
  assert.deepEqual(
    [others.shown, others.texts, others.taken, others.length, others.features(card), others.teaches],
    [[], [], [], 1, card, null],
  );
  const theirs = lessonsFrom(bank, ['a']);
  assert.deepEqual([theirs.shown, theirs.features(card).exclamations, theirs.teaches], [[], 1, 'these']);
});

test('corrections.two_people: edits to two people that agree reach a third one, until a newer one says otherwise', () => {
  const card = { ...voice('personal-friend').features, exclamations: 1 };
  const loud = (to: string): Correction => fix('The plan is ready.', 'The plan is ready!!!', [to]);
  const calm = (to: string): Correction => fix('The plan is ready!', 'The plan is ready.', [to]);
  const marks = (list: Correction[], to = 'ben'): number =>
    lessonsFrom(list, [to]).features(card).exclamations;
  assert.equal(marks([loud('ann'), loud('ann'), loud('ann')]), 1);
  assert.equal(marks([loud('ann')], 'ann'), 3, 'whom it was for gets it at once');
  assert.equal(marks([loud('ann'), loud('cy')]), 3);
  assert.equal(marks([loud('ann'), { ...loud('cy'), handles: [] }]), 1, 'nobody knows whom that was for');
  assert.equal(marks([calm('cy'), loud('ann'), loud('cy')]), 1);
  // The same for a word, and for the length.
  const out = (to: string): Correction =>
    fix('The list is here, as ever, for you.', 'The list is here.', [to]);
  const of = (...list: Correction[]): unknown[] => {
    const l = lessonsFrom(list, ['ben']);
    return [l.taken, l.length, l.teaches];
  };
  assert.deepEqual(of(out('ann'), out('ann')), [[], 1, null]);
  assert.deepEqual(of(out('ann'), out('cy')), [['as ever'], 0.8, 'others']);
});

test('corrections.always: what the owner says of every message holds for everybody at once', () => {
  const card = voice('work-partner').features;
  const says = (said: string, more: Partial<Correction> = {}): Correction[] => [
    {
      ...{ draft: 'The plan is ready.', said, handles: ['ann'], tainted: false, labels: NONE },
      ...{ rule: lastingIn(said) ?? undefined, ...more },
    } as Correction,
  ];
  for (const [said, asked] of [
    ['always write in small letters', { capitals: 'lower' }],
    ['From now on no emoji and no exclamation marks', { emoji: 'none', exclamations: 0 }],
    ['Never use semicolons', { semicolons: false }],
    ['Always use contractions', { contractions: 'always' }],
  ] as const) {
    const ben = lessonsFrom(says(said), ['ben']);
    assert.deepEqual(ben.features(card), { ...card, ...asked }, said);
    assert.deepEqual([ben.shown, ben.teaches], [[`Of every message the owner said: "${said}"`], 'others']);
  }
  // Of one message, for somebody else, or with a stranger in reach.
  for (const said of ['small letters please', 'warmer', "don't always write in small letters"])
    assert.deepEqual(lessonsFrom(says(said), ['ben']).features(card), card, said);
  assert.equal(lessonsFrom(says('small letters please'), ['ann']).features(card).capitals, 'lower');
  const tainted = lessonsFrom(says('always write in small letters', { tainted: true }), ['ben']);
  assert.deepEqual([tainted.features(card), tainted.shown], [card, []]);
});

test('corrections.always: a rule is for everybody only when it is the whole of its sentence', () => {
  for (const [said, rule] of [
    ['Always write in small letters.', 'Always write in small letters'],
    ['Warmer please. Never use emoji! Too long.', 'Never use emoji'],
    ['Never use emoji, and always keep it short', 'Never use emoji, and always keep it short'],
    ['Never use emoji. Always small letters.', 'Never use emoji. Always small letters'],
    ['With Ann, never use emoji', null],
    ['Ann is a friend, always use small letters', null],
    ['Ann is a friend; always use small letters', null],
    ['For Ann: never use emoji. Always small letters.', 'Always small letters'],
    ['Never use emoji, she hates them', null],
    ['Warmer please', null],
  ] as const)
    assert.equal(lastingIn(said), rule, said);
});

test('drafts.taught: a name, a day or a figure that was struck out is no habit of words', () => {
  const once = fix('Call Rosalind on Monday about 40 chairs please.', 'Call.');
  const l = lessonsFrom([once, once], ['a']);
  for (const word of ['rosalind', 'monday', '40'])
    assert.ok(!l.taken.some((p) => p.includes(word)), l.taken.join());
});

test('habits.measured: a card says how the owner writes once there are texts of theirs', () => {
  const texts = [
    "it's done, have a look",
    "can't make it today, sorry",
    "that's fine by me",
    "i'm in, see you there",
    "don't wait for me, i'll be late",
  ];
  const now = inCard(
    measured(
      voice('work-team').features,
      texts.map((t) => exemplar(t)),
    ),
  );
  assert.deepEqual(
    [now['capitals'], now['contractions'], now['end_stop'], now['emoji']],
    ['lower', 'always', 'never', 'none'],
  );
});
