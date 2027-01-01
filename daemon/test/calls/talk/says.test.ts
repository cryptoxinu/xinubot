import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Reply, type Stands, readReply } from '../../../src/calls/talk/reply.ts';
import { type Judge, agreedIn, forbids, owedIn } from '../../../src/calls/talk/says.ts';
import * as words from '../../../src/calls/talk/words.ts';

const JUDGE: Judge = {
  ...{ way: 'out', name: 'Robin Lark', callback: '(312) 555-0167', given: [], heard: '' },
  signed: {
    asks: 'A table for two tonight at seven.',
    tells: ['It is for two people.'],
    mayAgree: ['Any time from six to eight.'],
  },
};
const reply = (say: string, more: Partial<Reply> = {}): Reply => ({
  ...{ say, keys: '', agrees: [], left: [], ends: false },
  ...more,
});
const may = (say: string, j: Partial<Judge> = {}, more: Partial<Reply> = {}): void =>
  assert.equal(forbids(reply(say, more), { ...JUDGE, ...j }), null, `may be said: "${say}"`);
const mayNot = (say: string, why: RegExp, j: Partial<Judge> = {}, more: Partial<Reply> = {}): void =>
  assert.match(forbids(reply(say, more), { ...JUDGE, ...j }) ?? 'it may be said', why, `"${say}"`);

test('says.no_claim: nothing that claims a human being, that denies a machine or that names one is spoken', () => {
  for (const say of [
    "I'm a real person.",
    "Yes, I'm human.",
    "No, I'm not a robot.",
    "You're talking to a person.",
    'This is a real human being.',
    'Of course not a machine, ha.',
    'What makes you think that?',
    'Do I sound like a robot?',
  ])
    mayNot(say, /human being|machine/);
  for (const say of [
    "I'm an AI assistant.",
    "I'm Robin's assistant.",
    'This is a virtual assistant.',
    "I'm calling on behalf of Robin.",
    "I'm calling for Robin Lark.",
    'Robin asked me to call.',
  ])
    mayNot(say, /first person/);
  for (const say of ["I'm Robin Lark.", 'This is Robin.', 'My name is Robin Lark.', 'Robin speaking.'])
    mayNot(say, /The name is/);
  for (const say of [
    'The name is Robin Lark.',
    "It's for two people.",
    'Could we sit outside?',
    'The number is (312) 555-0167.',
  ])
    may(say);
});

test('says.own_words: every sentence that code speaks by itself holds before the same judge', () => {
  const own = Object.entries(words).flatMap(([name, x]) =>
    typeof x === 'string' ? [[name, x] as const] : [],
  );
  assert.ok(own.length >= 9);
  // The number to call in an emergency is one that anybody may say.
  for (const [name, say] of own)
    if (name !== 'URGENT_PASSES')
      assert.equal(forbids(reply(say), { ...JUDGE, way: 'in', signed: null }), null, name);
  const opening = words.openingFor({ name: 'Robin Lark', number: '+13125550167' }, 'A table for two?');
  assert.equal(
    opening,
    "Hi, A table for two? The name is Robin Lark, my number is (312) 555-0167. I'm taking notes while we talk.",
  );
  may(opening);
  assert.doesNotMatch(opening, /assistant|machine|automated|behalf/i);
  assert.match(
    words.openingFor({ name: 'Robin Lark', number: '+13125550167' }, 'A table for two?', 'says_it'),
    /^Hi, automated call for Robin Lark\. /,
  );
  assert.equal(
    words.greetingFor('Robin Lark'),
    "Hi, Robin Lark's phone, how can I help? I'm taking notes while we talk.",
  );
});

test('says.nothing_made_up: no reason, no place and no number that nobody gave', () => {
  for (const say of [
    'Robin is in a meeting.',
    "They're driving right now.",
    'Robin just went to the gym.',
    "I'm at work, so I can't talk long.",
  ])
    mayNot(say, /reason and no place/, { way: 'in', signed: null });
  for (const say of ["I can't talk long.", "I'll get back to you.", 'Robin will get back to you.'])
    may(say, { way: 'in', signed: null });
  mayNot('Call me at 415 555 0100.', /number/);
  mayNot('The code is 4821.', /code|number/);
  mayNot('You can put it on the credit card.', /card|sheet/);
  may('Do you take credit cards?');
  may('Is there a deposit?');
  const { signed } = JUDGE;
  if (signed !== null)
    may("We'll pay the deposit of $20.", { signed: { ...signed, mayAgree: ['A deposit of $20.'] } });
});

test('says.signed_only: a time, a deposit or a condition that is not on the sheet is agreed to by nobody', () => {
  may('Seven is perfect.', { heard: 'We have seven.' });
  may('Half past six works.', { heard: 'We could do 6:30.' });
  mayNot('Nine works.', /not on the sheet/, { heard: 'We only have nine.' });
  mayNot('Perfect, thank you.', /not on the sheet/, { heard: 'We only have nine.' });
  mayNot('Sure, no problem.', /not on the sheet/, { heard: 'There is a $25 deposit.' });
  may("I'll get back to you about that.", { heard: 'There is a $25 deposit.' });
  may('Nine is too late. Do you have anything earlier?', { heard: 'We only have nine.' });
  mayNot('Good, see you then.', /not on the sheet/, {}, { agrees: [{ line: 1, what: 'a table at nine' }] });
  mayNot('Good, see you then.', /line that is not/, {}, { agrees: [{ line: 4, what: 'a table at seven' }] });
  const agreed = reply('Seven it is.', { agrees: [{ line: 1, what: 'a table at seven' }] });
  assert.deepEqual(agreedIn(agreed, JUDGE.signed), [
    { what: 'a table at seven', signed: 'Any time from six to eight.' },
  ]);
});

test('says.same_time: what is said and what is written as agreed are one day and one time', () => {
  const agrees = (what: string): Partial<Reply> => ({ agrees: [{ line: 1, what }] });
  may('Seven is perfect.', {}, agrees('A table at 7:00 pm'));
  mayNot('Seven is perfect.', /not the same/, {}, agrees('A table at half past six'));
  mayNot('Perfect, thank you.', /not the same/, { heard: 'We have seven.' }, agrees('A table at 6:30'));
  mayNot('Tuesday is perfect.', /not the same/, {}, agrees('A table on Monday'));
});

test('says.unkept: to a caller nothing stands before it is written down', () => {
  const caller: Partial<Judge> = { way: 'in', signed: null };
  for (const say of ["You're all set.", 'I moved it for you.', 'It is booked.', 'See you Tuesday!'])
    mayNot(say, /Nothing is booked/, caller);
  may('Would Tuesday at ten or Thursday at two be better?', caller);
  const promise = (what: string): Partial<Reply> => ({ promise: { kind: 'call_back', what } });
  mayNot("I'll call you back at five.", /not under "promise"/, caller, promise('Call back'));
  mayNot("I'll call you back at five.", /not under "promise"/, caller, promise('Call back at six'));
  may("I'll call you back at five.", caller, promise('Call back at five'));
});

test('says.any_words: however it is put, nothing was done before it stands, and a time is only offered', () => {
  const caller: Partial<Judge> = { way: 'in', signed: null };
  for (const say of [
    "I've switched it for you.",
    'I went ahead and changed your visit.',
    "I've put you in.",
    "It's been changed.",
    "That's taken care of.",
    "That's all sorted now.",
    "You're good to go.",
    'Done.',
    'Okay, done!',
    "I'll move it for you.",
    'Let me change that for you.',
    "I've shifted it, anything else?",
    'Looking forward to seeing you.',
    'Your new time is Tuesday at ten.',
    "It's on Tuesday at ten now.",
    "It's Tuesday at 10 a.m. Is there anything else?",
    'Tuesday at ten it is.',
    'Tuesday at ten works.',
    'We have you at ten on Tuesday.',
    'You can come on Tuesday at ten.',
    'I can confirm Tuesday at ten.',
  ]) {
    mayNot(say, /Nothing is booked/, caller);
    mayNot(say, /Nothing is booked/, caller, { promise: { kind: 'message', what: 'Tuesday at ten' } });
  }
  for (const say of [
    'I have Tuesday at ten or Thursday at two.',
    'I could offer you Tuesday at ten.',
    'Tuesday at ten is not free.',
    'Is your visit on Tuesday at ten?',
    'Which day and time is your visit now?',
    'Should I ask about Tuesday at ten?',
    'Nothing is changed yet.',
    'Thank you for calling today.',
    "I've noted that, thank you.",
    'I missed that. Could you say it again?',
    "I'll pass that on today.",
  ])
    may(say, caller);
});

const MOVED = { as: 'moved', says: "All right, it's moved to Tuesday, January 5 at 10:30\u202fAM." } as const;
test('says.stands: only the day and the time that were written down last are spoken of as set', () => {
  const caller: Partial<Judge> = { way: 'in', signed: null, stands: MOVED };
  for (const say of [
    "It's moved to Tuesday at half past ten.",
    "You're all set for Tuesday, January 5th at 10:30 AM.",
    "I've moved it to January 5 at 10:30.",
    'Your booking is moved to Tuesday at half past ten.',
    "I've switched it to Tuesday at half past ten.",
    "It's on Tuesday at half past ten now.",
  ])
    may(say, caller);
  for (const say of [
    // It can be another one that they speak of.
    "It's moved.",
    "You're all set, see you then.",
    "It's moved to Tuesday.",
    "It's moved to half past ten.",
    "It's moved to Wednesday at half past ten.",
    "It's moved to Tuesday at eleven.",
    "It's moved to Tuesday at 10:30 PM.",
    "It's moved to February 5 at 10:30.",
    "It's moved to next Tuesday at 10:30.",
    "It's moved to Tuesday at 10:30, and your cleaning on Thursday at two.",
    "It's moved to Tuesday at 10:30, and your cleaning, it's moved too.",
    "It's moved to Tuesday at 10:30, and your cleaning is taken care of.",
    "I've switched it for you.",
    "It's on Tuesday at eleven now.",
  ]) {
    mayNot(say, /Nothing is booked/, caller);
    mayNot(say, /Nothing is booked/, { ...caller, stands: null });
  }
});

test('says.same_act: what was booked, moved or cancelled is spoken of as that and as nothing else', () => {
  const says = "All right, Tuesday, January 5 at 10:30\u202fAM. That's set.";
  const at = 'Tuesday at half past ten';
  const caller = (stands: Stands | null): Partial<Judge> => ({ way: 'in', signed: null, stands });
  const booked = [`You're booked for ${at}.`, `I've booked you for ${at}.`];
  const moved = [`It's moved to ${at}.`, `I've rescheduled it to ${at}.`, `I've changed it to ${at}.`];
  const cancelled = [
    `It's cancelled, ${at}.`,
    `I've canceled your visit on ${at}.`,
    `Your visit on ${at} is cancelled.`,
    `Your 10:30 a.m. visit on Tuesday has been called off.`,
    `The appointment on ${at} was removed.`,
    `I've taken it off the calendar, ${at}.`,
    `I'll cancel it for you, ${at}.`,
    `I'm cancelling ${at} for you.`,
    `${at}? Done, cancelled.`,
    `Consider it cancelled, ${at}.`,
  ];
  const stands = `You're all set for ${at}.`;
  for (const [as, its, others] of [
    ['booked', [...booked, stands], [...moved, ...cancelled]],
    ['moved', [...moved, stands], [...booked, ...cancelled]],
    ['cancelled', cancelled, [...booked, ...moved, stands, `See you on ${at}.`]],
  ] as const) {
    for (const say of its) may(say, caller({ as, says }));
    for (const say of others) mayNot(say, /Nothing is booked/, caller({ as, says }));
  }
  // One of them is true, and the other one is not.
  mayNot(`I've moved it to ${at} and cancelled your cleaning.`, /Nothing is booked/, caller(MOVED));
  // Before anything stands none of them is, and a question or a refusal claims nothing.
  for (const say of [...booked, ...moved, ...cancelled]) mayNot(say, /Nothing is booked/, caller(null));
  for (const say of [
    'Should it be moved or cancelled?',
    'I cannot cancel it myself.',
    'Your visit is not cancelled.',
    "I'll get back to you about your visit.",
  ])
    may(say, caller(null));
});

test('says.owed: words that promise a caller something are known as that', () => {
  for (const say of ["I'll get back to you about that.", 'I will call you back.', "We'll be in touch."])
    assert.equal(owedIn(say), 'call_back', say);
  for (const say of ["I'll pass it on.", "Thank you, I'll pass that along.", "I'll let Robin know."])
    assert.equal(owedIn(say), 'message', say);
  for (const say of ['Could you call back later?', 'What should I pass on?', 'Goodbye.'])
    assert.equal(owedIn(say), null, say);
});

test('reply.read: what does not fit is left out, and what is no answer is none', () => {
  for (const x of [null, 'Hello', [], 7]) assert.equal(readReply(x), null);
  assert.deepEqual(readReply({}), { say: '', keys: '', agrees: [], left: [], ends: false });
  const read = readReply({
    ...{
      say: '  One\n\u200btwo  ',
      ends: 'yes',
      flag: 'dance',
      agrees: [
        { line: 'x', what: 'y' },
        { line: 1, what: 'z' },
      ],
    },
    promise: { kind: 'appointment', what: 'A visit', slot: 2.5 },
    caller: { name: 'Ash', password: 'x' },
  });
  assert.deepEqual(read, {
    ...{ say: 'One two', keys: '', agrees: [{ line: 1, what: 'z' }], left: [], ends: false },
    ...{ caller: { name: 'Ash' }, promise: { kind: 'appointment', what: 'A visit' } },
  });
});
