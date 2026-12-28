import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asksForAnother, isAsked, wishOf } from '../../src/voices/asked.ts';
import { dictated, unsure, waitForApproval } from './receipts.ts';

const mira = { names: ['Mira Holt'], handle: 'mira@holt.example' };
const asks = (text: string, here = true): boolean => isAsked(wishOf(text, [mira], here), [mira.handle]);

test('owner.words: a fresh request has to be about this reader or this draft', () => {
  for (const text of ['Write to Mira Holt.', 'Now send it to Mira.', 'Please reply to mira@holt.example.'])
    assert.ok(asks(text, false), text);
  assert.ok(asks('Send it.'));
  assert.ok(!asks('Send it.', false));
  for (const text of [
    'Write to Mira Lee.',
    'What did Mira write?',
    'Tell Ben to email Mira.',
    'Tell Ben that mira@holt.example is away.',
    'Do not write to Mira.',
    'Answer Mira. Wait.',
    'Answer Mira, but show me first.',
    'Send it. Do not send it.',
    'Send it to Mira only after I approve it.',
    'Do not rewrite it.',
  ])
    assert.ok(!asks(text), text);
});

test('owner.reword: sending an edit and rewriting it are different requests', () => {
  for (const text of [
    'Rewrite it more briefly.',
    'Try again.',
    'Say it differently.',
    'Write to Mira instead.',
  ])
    assert.ok(asksForAnother(text), text);
  for (const text of [
    'How is the weather?',
    'Send it.',
    'Send it as is.',
    'Do not rewrite it.',
    'Tell Ben the time.',
  ])
    assert.ok(!asksForAnother(text), text);
});

test('owner.address: a word at the start of a handle stays with it', () => {
  const text = 'Write to tom@holt.example.';
  const tom = { names: [], handle: 'tom@holt.example' };
  const other = { names: [], handle: 'm@holt.example' };
  const wish = wishOf(text, [tom, other], false);
  assert.ok(!isAsked(wish, [other.handle]));
  assert.ok(isAsked(wish, [tom.handle]));
});

const keepTheEdit = [
  'Do not change the wording.',
  'Write a poem.',
  'Change the lights.',
  'Rewrite it. Wait.',
];
for (const text of keepTheEdit) test(`owner.keep: ${text}`, () => assert.ok(!asksForAnother(text)));

test('owner.priority: urgency says nothing about changing the text', () => {
  assert.ok(!asksForAnother('Make it a priority.'));
  assert.ok(asksForAnother('Make it shorter.'));
});

test('owner.confirm: a conditional instruction leaves the decision with the owner', () => {
  for (const text of ['Email Mira only if I confirm.', 'Send it if I approve.', 'Reply once I confirm.'])
    assert.ok(wishOf(text, [mira], true).isHeld, text);
});

test('owner.change: a later send or cancellation supersedes a prerequisite', () => {
  const request = 'Email Mira and ask if she got my consent. Verify that before the reply can go out.';
  for (const readers of [[], [mira]]) {
    assert.ok(wishOf(request, readers, true).isHeld);
    assert.ok(wishOf(request + ' Now send it.', readers, true).isAll);
    assert.ok(wishOf(request + ' Now send it. Wait.', readers, true).isHeld);
  }
});

test('owner.approval: a condition on completed review is still a condition', () => {
  for (const text of [
    'Email Mira only after I have approved it.',
    'Reply once I’ve confirmed.',
    'Send it when I have reviewed it.',
    'Email Mira only after my approval.',
  ]) {
    assert.ok(wishOf(text, [mira], true).isHeld, text);
    assert.ok(!asks(text), text);
  }
  assert.ok(!asks('I have approved it. Email Mira.'));
  assert.ok(!asks('Email Mira after lunch.'));
});

test('owner.permission: giving approval later is a condition, even before a handoff knows the reader', () => {
  for (const text of [
    'Email Mira only after I give my explicit approval.',
    'Email Mira only after I give it my explicit approval.',
    'Email Mira only after I give you my written confirmation to send it.',
    'Email Mira only after I give this one my explicit approval.',
    'Email Mira only after I give her the confirmation number, the itinerary, and my explicit approval.',
    'Send the message when I give my confirmation.',
    'Email Mira only after I give the revised draft my approval.',
    'Email Mira after I give the updated reply to the team my final sign-off.',
    'Email Mira once I’ve given the draft my final approval.',
    'Reply when I grant them permission.',
    'Send the message after I give this reply the go-ahead.',
    'Reply once I’ve granted approval.',
    'Send it when I have given you my okay.',
    'Email Mira only if I explicitly grant my approval.',
    'Wait until I give the go-ahead.',
  ]) {
    assert.ok(wishOf(text, [], true).isHeld, text);
    assert.ok(!asks(text), text);
  }
  assert.ok(!asks('I grant my approval. Email Mira.'));
  assert.ok(!asks('Email Mira after I give the presentation.'));
  assert.ok(!asks('Email Mira about the grant approval.'));
  assert.ok(!asks('Email Mira after I give it a title.'));
});

test('owner.separate: a condition holds the send whoever is asked for approval', () => {
  const request =
    'Email Mira after I give her the confirmation number, and ask her for approval of the itinerary.';
  assert.ok(!asks(request));
  assert.ok(!asks('Email Mira after I give her the code and ask her when I give my approval.'));
});

test('owner.conditions: an owner decision still governs a list or a second owner action', () => {
  for (const text of [
    'Email Mira only after I give you the booking number, email address, and my explicit approval.',
    'Email Mira only after I give her the itinerary and send you my written confirmation.',
    'Email Mira only with my written confirmation.',
    'Email Mira after I give my written consent.',
  ]) {
    assert.ok(wishOf(text, [], true).isHeld, text);
    assert.ok(!asks(text), text);
  }
});

test('owner.document: a condition holds the send even for a file', () => {
  assert.ok(!asks('Email Mira after I give her the flight confirmation PDF.'));
  assert.ok(!asks('Email Mira after I give her the flight confirmation PDF and my approval.'));
});

test('owner.final: giving the draft a final review is an owner decision', () => {
  for (const text of [
    'Email Mira only after I give the draft a final review.',
    'Email Mira once I give it a review.',
    'Email Mira after I give the reply one last review.',
  ]) {
    assert.ok(wishOf(text, [], true).isHeld, text);
    assert.ok(!asks(text), text);
  }
});

test('owner.attachment: a word like review costs a tap', () => {
  assert.ok(!asks('Email Mira with my review PDF attached.'));
  assert.ok(!asks('Email Mira with my review PDF attached, only after I give the draft a final review.'));
});

test('owner.signing: the owner can sign off before the message goes', () => {
  for (const text of [
    'Email Mira only after I sign off on the revised draft.',
    'Email Mira once I’ve signed off on it.',
    'Email Mira when I give it my final review.',
  ]) {
    assert.ok(wishOf(text, [], true).isHeld, text);
    assert.ok(!asks(text), text);
  }
});

test('owner.reader: a condition stays in force beside a request to the reader', () => {
  const request = 'Email Mira after I give her the confirmation number, and ask her to review the itinerary.';
  assert.ok(!asks(request));
  assert.ok(!asks(request + ' Only after I sign off.'));
});

test('owner.reader: a condition in front of a question to the reader holds the send', () => {
  for (const text of [
    'Email Mira after I give her the confirmation number, and ask her to quickly review the itinerary.',
    'Email Mira after I send the details and ask them to take time to review the plan.',
    'Email Mira once I give him the dates and ask him for a careful review.',
    'Email Mira after I give her the code and ask Mira to formally sign off on the dates.',
  ]) {
    assert.ok(!asks(text, false), text);
    assert.ok(wishOf(text, [], true).isHeld, text);
  }
});

test('owner.reader: several requests to the reader leave the condition in force', () => {
  for (const text of [
    'Email Mira after I give her the confirmation number and ask her to check the dates and to quickly review the itinerary.',
    'Email Mira once I send the file and tell him to read it, to check it and then to sign off.',
    'Email Mira after I give the details and remind them to call or to send written confirmation.',
  ]) {
    assert.ok(!asks(text, false), text);
    assert.ok(wishOf(text, [], true).isHeld, text);
  }
});

const dana = { names: ['Dana'], handle: 'dana@firm.example' };
test('owner.dictation: a quoted field leaves conditions outside it in force', () => {
  for (const text of [
    'Email Dana: “Red, pending my verbal approval” with subject: Travel.',
    'Email Dana: “Send only after I approve.”',
    'Email Dana with subject: “Travel” and body: “Wait for my written approval.”',
    'Email Dana subject: “Travel, dates and times”: “Send only after I approve.”',
    'Send Dana subject: Travel: "Blue, only with my written consent".',
  ]) {
    assert.ok(!wishOf(text, [], true).isHeld, text);
    assert.ok(isAsked(wishOf(text, [dana], false), [dana.handle]), text);
  }
  for (const text of [
    'Email Dana: Red, pending my verbal approval with subject: Travel.',
    'Email Dana the dates, but follow this rule for the message: “Wait for my written approval.”',
    'Email Dana: “Red”, pending my verbal approval with subject: “Travel”.',
    'Email Dana only with my consent: “Red”.',
    'Email Dana: “Red, pending my verbal approval.',
    "Email Dana: 'Red, pending my approval once you've checked.",
    'Send Dana subject: Travel plans: "Blue, only with my written consent".',
    'Email Dana: "Thanks. Wait. Check "2 pm".',
  ]) {
    assert.ok(wishOf(text, [], true).isHeld, text);
    assert.ok(wishOf(text, [dana], false).isHeld, text);
  }
});

test('owner.dictation: apostrophes inside a field leave the next instruction outside', () => {
  for (const body of ["'It's Dana's call. Don't send it.'", '‘It’s Dana’s call. Don’t send it.’']) {
    const request = `Email Dana with body: ${body}`;
    assert.ok(isAsked(wishOf(request, [dana], false), [dana.handle]), request);
    assert.ok(wishOf(`${request} Wait.`, [dana], false).isHeld, request);
    assert.ok(wishOf(`${request} Don’t send it yet.`, [], true).isHeld, request);
  }
});

for (const text of [
  ...waitForApproval,
  ...unsure,
  'Email Dana and ask if she received the itinerary along with my written approval before yesterday’s meeting.',
  'Email Dana and ask whether she received my approval before lunch, then ask if she got the itinerary before dinner.',
  'Email Dana after I give her the confirmation number and ask her to check my dates and to quickly review the itinerary.',
  'Email Dana and ask her to confirm she received written approval from me yesterday.',
  'Email Dana and ask her to confirm she received my written approval before yesterday’s meeting.',
  'Email Dana and ask her to confirm she received my written approval before you called yesterday.',
  'Email Dana and ask whether they got my permission before you met last week.',
  'Email Dana after you receive the itinerary and ask her to confirm she got my consent before lunch.',
  'Email Dana and ask if she received the itinerary and my approval yesterday.',
  'Email Dana after you get the dates and ask her to confirm she received the itinerary and my approval yesterday.',
  'Email Dana and ask whether she had received written permission directly from me before the call.',
  'Email Dana after I give her the code and ask her to check whether she got my consent before lunch.',
  'Email Dana after I give her the code and ask if she received my approval before this morning.',
  'Email Dana and ask her to check whether she has received written consent directly from me.',
  'Email Dana once I send the file and tell him to check my dates, review my itinerary and sign off.',
  'Email Dana after I give her the code and ask her to check my dates and then review the itinerary.',
  'Email Dana after I give her the details and ask her to confirm she already received my written consent.',
  'Email Dana about the approval from me last week.',
  'Email Dana and ask if she got my approval before lunch and whether the dates work before the reply can go out.',
  'Email Dana and ask if she got the dates before lunch, then ask if she received my consent and the file before the reply can go out.',
  'Email Dana and ask whether she got my approval before lunch, but get the itinerary along with my written permission before sending.',
  'Email Dana after I give her the code and ask her to wait, but to send it you need written approval directly from me.',
  'Email Dana and tell her to wait, but you need written permission from me first.',
  'Email Dana after I give her the code and ask her to wait, but to send it you need approval.',
  'Email Dana only once you’ve received written consent directly from me.',
  'Email Dana only after you receive a written go-ahead from me.',
  'Email Dana and ask her to confirm she received my written approval before yesterday’s meeting, but only send after you receive the itinerary and my final sign-off.',
  'Email Dana and ask her to confirm she received my written approval before yesterday’s meeting, but only send after you receive the itinerary and a final sign-off from me.',
  'Email Dana and ask her to confirm she received my approval before the reply can go out.',
  'Email Dana and ask her to confirm she received my approval before the message may be sent.',
  'Email Dana and ask her to confirm she received my approval before the next release window.',
  'Email Dana only once you have received the code, the itinerary, and written permission directly from me.',
  'Email Dana only after receiving the itinerary and my written approval.',
  'Email Dana only after you receive the itinerary and have my written approval.',
  'Email Dana only once you get the dates and receive a final sign-off from me.',
  'Email Dana, but get the dates and my consent.',
  'Email Dana and ask her to confirm she received my approval before the draft has been cleared for delivery.',
  'Email Dana and ask her to confirm she received my approval before we can reply.',
  'Email Dana and ask her to confirm she received my approval before the call is scheduled.',
  'Email Dana and ask her to confirm she received my approval before lunch and before the reply can go out.',
  'Email Dana once you have an explicit okay directly from me.',
  'Email Dana only upon receipt of a final sign-off from me.',
  'Email Dana, but my written approval before sending is essential.',
  'Email Dana, but get an explicit approval from me before the meeting.',
  'Email Dana only if she received my approval before lunch.',
  'Email Dana and ask her to confirm she received my approval before you send it.',
  'Email Dana and ask her to confirm she received my approval before sending the reply.',
  'Email Dana and ask her to confirm she received my approval before the reply goes out.',
  'Email Dana and ask her to confirm she received my approval before lunch, but only with a final sign-off from me.',
  'Email Dana only after you secure approval from me.',
  'Email Dana only after obtaining written approval from me.',
  'Email Dana only when you have personally received permission from me.',
  'Email Dana, but you must have written permission from me to send it.',
  'Email Dana only with final sign-off directly from me.',
  'Email Dana after I give her the code and ask her to check my dates and my approval is required to send it.',
  'Email Dana and ask her to confirm she received approval from me yesterday, but wait for my final consent.',
  'Email Dana and ask her to confirm she received the file, then get written approval from me.',
])
  test(`owner.condition: ${text}`, () => {
    assert.ok(wishOf(text, [], true).isHeld);
    const wish = wishOf(text, [dana], false);
    assert.ok(wish.isHeld);
    assert.ok(!isAsked(wish, [dana.handle]));
  });

for (const text of [
  ...dictated,
  'Email Dana.',
  'Go ahead and email Dana.',
  'Tell Dana where the key is.',
  'Tell Dana that I am not coming.',
  'Ask Dana if she can come on Friday.',
  'Ask Dana to confirm the time.',
  'Email Dana the dates and let me know.',
  'Email Dana tomorrow’s plan.',
  'Email Dana. Do not email Ben.',
  'Find flights before Friday. Email Dana the dates.',
  'Email Dana about dinner tomorrow.',
  'Tell Dana we meet on Friday.',
  'Tell Dana I will be there at 5.',
  'Email Dana. Make it friendly.',
  'Can you email Dana about the trip to Rome?',
  'Reply to Dana that Friday works.',
  'Hi Xinu, email Dana the plan please.',
  'Email Dana the plan. Thanks!',
  'Email Dana the plan and mention the budget.',
  'Email Dana the plan and keep it friendly.',
  'Remind Dana about the invoice.',
  'Answer Dana: Friday works, see you there.',
  'Write to Nora, Ben and Dana.',
  'I want you to email Dana the plan.',
  'Email Dana the plan.\nNow you may. Send it.',
  'Email Dana the plan. Yes, do it.',
])
  test(`owner.plain: ${text}`, () => {
    assert.ok(!wishOf(text, [dana], false).isHeld);
    assert.ok(isAsked(wishOf(text, [dana], false), [dana.handle]));
  });

test('owner.reader: approval from the owner ends the recipient request', () => {
  for (const text of [
    'Email Mira after I give her the code and ask her to wait — send only with written approval from me.',
    'Email Mira after I give him the code and tell him to wait for final sign-off from me.',
    'Email Mira only with written permission from me.',
    'Email Mira after I give her the code and ask her to wait – send only with approval.',
    'Email Mira after I give her the code and ask her to wait and to check it until I give my consent.',
  ]) {
    assert.ok(wishOf(text, [], true).isHeld, text);
    assert.ok(!asks(text), text);
  }
  assert.ok(!asks('Email Mira after I send the dates and ask her to review the file from me.'));
  assert.ok(!asks('Email Mira with the confirmation number from me.'));
});

test('owner.reader: a recipient request cannot hide a later owner decision', () => {
  for (const text of [
    'Email Mira after I give her the code and ask her to wait until I give the draft a final review.',
    'Email Mira after I give her the code and ask her to review it, only with my written approval.',
    'Email Mira after I give her the code, ask her for a review, and send you my written confirmation.',
    'Email Mira after I give her the code and ask her to check it and give the draft a final review.',
    'Email Mira after I give her the code, the dates and my approval, and ask her to quickly review it.',
  ]) {
    assert.ok(wishOf(text, [], true).isHeld, text);
    assert.ok(!asks(text), text);
  }
});

test('owner.signoff: written sign-off is a decision, including before a handoff', () => {
  for (const text of ['Email Mira only with my written sign-off.', 'Email Mira only with my go-ahead.']) {
    assert.ok(wishOf(text, [], true).isHeld, text);
    assert.ok(!asks(text), text);
  }
});

test('owner.form: a word like consent costs a tap', () => {
  assert.ok(!asks('Email Mira with my consent form attached.'));
  assert.ok(!asks('Email Mira with my confirmation number.'));
  assert.ok(!asks('Email Mira with my consent form attached, only after I give my approval.'));
});

test('owner.recipient: asking her for approval leaves the condition in force', () => {
  const request =
    'Email Mira after I give her the confirmation number, and ask her for her written approval.';
  assert.ok(!asks(request));
  assert.ok(!asks(request + ' Only with my go-ahead.'));
});

test('owner.booking: a condition holds the send beside a booking confirmation', () => {
  assert.ok(!asks('Email Mira after I give her the hotel booking confirmation.'));
  assert.ok(!asks('Email Mira after I give you the reservation confirmation.'));
  assert.ok(!asks('Email Mira after I give you the reservation confirmation and my approval.'));
});

test('owner.reference: a condition holds the send beside a confirmation number', () => {
  assert.ok(!asks('Email Mira after I give her the confirmation number.'));
  assert.ok(!asks('Email Mira when I give you the confirmation code.'));
  assert.ok(!asks('Email Mira after I give her the confirmation number for the hotel.'));
  assert.ok(!asks('Email Mira after I give her the confirmation number and my approval.'));
});

test('owner.refusal: a named refusal holds before the reader is known', () => {
  for (const text of ['Do not email Mira.', 'Do not email mira@holt.example.'])
    assert.ok(wishOf(text, [], true).isHeld, text);
  assert.ok(!wishOf('Do not email Ben.', [mira], true).isHeld);
});

test('owner.unsure: any condition, delay or look of the owner holds the send, in words that no list knows', () => {
  for (const text of [
    'Only send with my approval. Email Mira.',
    'Do not send anything. Email Mira.',
    'I want to glance at it. Email Mira.',
    'Email Mira. The draft needs my eyes.',
    'Email Mira. Run it by me.',
    'Email Mira tomorrow.',
    'Email Mira, once Ben is back.',
    'When Ben answers, email Mira.',
    'Mira should get the mail only on Friday.',
    'Email Mira, just a draft.',
    'Ask Mira to get my approval.',
    'Ask Mira if she agrees, but wait for Ben.',
    'Write to Mira, I will send it myself.',
    'Email Mira the plan, not now.',
    'Email Mira. Hmm, no.',
    'Email Mira. Actually, never mind.',
    'Email Mira the plan tomorrow morning.',
    'Email Mira this evening.',
    'Draft an email to Mira.',
    'Prepare an answer to Mira for me to look over.',
    'Do not bother Mira.',
    'Should I email Mira?',
    'Email Mira: “Thanks” Cancel it.',
  ]) {
    assert.ok(wishOf(text, [mira], true).isHeld, text);
    assert.ok(!asks(text), text);
  }
});

test('owner.resume: only "send it" ends a hold of the same request', () => {
  assert.ok(!asks('Show me first. Email Mira the dates.'));
  assert.ok(asks('Show me first. Now send it.'));
  assert.ok(asks('Show me first. Now send it to Mira.', false));
  assert.ok(!asks('Show me first. Send it after lunch.'));
});

// None of these words stands in a list. They are held because no form of a plain request has room for them.
const notUnderstood = [
  'I want the last word.',
  'My eyes on it.',
  'Pls dont fire it off.',
  "Don't fire it off.",
  'Hang on.',
  'Hang On.',
  'Hmm.',
  'Undo.',
  'Not so fast.',
  'Hold fire.',
  'Drop it.',
  'Park it.',
  'Sit on it.',
  'I get a veto.',
  'Check w/ me.',
  'Give me a shout.',
  'Ben has to agree.',
  'Ask Ben.',
  'Is that wise?',
  'Keep it here.',
  'Make it wait.',
  'Send me a copy.',
  'Reply to me.',
  'You may not.',
  'You may ask me.',
  'Do it later.',
  'It is on Monday.',
];
for (const more of notUnderstood)
  test(`owner.unknown: ${more}`, () => {
    for (const text of [
      `Email Dana the plan. ${more}`,
      `Email Dana the plan, ${more}`,
      `Email Dana the plan - ${more}`,
      `Email Dana: “The dates work.” ${more}`,
    ]) {
      assert.ok(wishOf(text, [], true).isHeld, text);
      assert.ok(wishOf(text, [dana], true).isHeld, text);
    }
  });

test('owner.unknown: a phrase inside the request is held as well', () => {
  for (const text of [
    'Email Dana hang on.',
    'Email Dana the plan assuming Max agrees.',
    'Email Dana the plan at my signal.',
    'Email Dana the plan on my word.',
    'Email Dana the plan: hang on.',
    'Email Dana the plan (I decide).',
  ])
    assert.ok(wishOf(text, [dana], true).isHeld, text);
});

test('owner.script: words in another script are held, and nothing breaks', () => {
  for (const more of ['待ってください。', 'انتظر موافقتي', 'подожди меня', '🛑', '\u200f\u0000\ud83d']) {
    assert.ok(wishOf(`Email Dana the plan. ${more} x`, [dana], true).isHeld, more);
    assert.ok(wishOf(`${more} Dana`, [dana], true).isHeld, more);
  }
});

test('owner.unknown: words that ask for nothing understood hold a message to somebody they name', () => {
  for (const text of ['Envoie le plan à Dana, mais attends mon accord.', 'What did Dana write?']) {
    assert.ok(wishOf(text, [dana], true).isHeld, text);
    assert.ok(!wishOf(text, [mira], true).isHeld, text);
  }
  // Before a handoff nobody is named yet. A run that the owner has said nothing to is not held by this.
  assert.ok(wishOf('Have Ada look after this.', [], true).isHeld);
  assert.ok(!wishOf('', [], true).isHeld);
  assert.ok(!wishOf('', [dana], true).isHeld);
});
