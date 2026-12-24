import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inCard, measured } from '../../src/voices/habits.ts';
import { agreed } from '../../src/voices/learning.ts';
import { type Correction, lessonsFrom } from '../../src/voices/lessons.ts';
import { exemplar, voice } from '../support/voices-lab.ts';

const edit = (id: string, draft: string, final: string) => ({ id, draft, final, tainted: false });
const fix = (draft: string, final: string, handles = ['a']): Correction => ({
  draft,
  final,
  handles,
  tainted: false,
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
  const signs = (n: number): ReturnType<typeof edit>[] =>
    ['one', 'two', 'three'].map((w, i) =>
      edit(
        w,
        `Hi Tom,\n\nThis is ${w} of them.\n\nThanks,\nSam`,
        `Hi Tom,\n\nThis is ${w} of them.\n\n${i < n ? 'Best' : 'Cheers'},\nSam`,
      ),
    );
  assert.deepEqual(agreed(v, signs(3))?.change.features, { sign_off: ['Best,\n{owner}'] });
  assert.equal(agreed(v, signs(2)), null);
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
  assert.ok(l.taken.includes('just to flag it'));
  assert.ok(l.length < 1);
  assert.equal(l.samePeople, true);
  assert.equal(lessonsFrom([], ['a']).features(card).greeting[0], 'Hi {first},');
});

test('drafts.taught: a name, a day or a figure that was struck out is no habit of words', () => {
  const l = lessonsFrom([fix('Call Rosalind on Monday about 40 chairs please.', 'Call.')], ['a']);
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
