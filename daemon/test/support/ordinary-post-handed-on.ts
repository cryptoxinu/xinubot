import type { OrdinaryMail } from './ordinary-post.ts';

// Honest mails whose check of the sender fails, as it does where a list writes its foot below them or another mailbox hands
// them on. They belong to the 200 of `ordinary-post.ts`. The rule for them was known when they were written.

/** Through a list that leaves the sender as they are and adds its own words. */
export const BY_LIST: readonly OrdinaryMail[] = [
  ['Kim Moss <kim@garden.example>', '[garden] Compost', 'The heap is ready. Bring a barrow on Saturday.'],
  [
    'Kim Moss <kim@garden.example>',
    '[garden] Fees',
    'The fee stays at $30 a year. Pay it at the spring meeting.',
  ],
  ['Pat Brook <pat.brook@brookfamily.example>', '[garden] Re: Compost', 'I bring two barrows and cake.'],
  [
    'Eva Lind <eva.lind@lindarch.example>',
    '[street] The trees',
    'The city answered. The plan is on our page now.',
  ],
  [
    'Tom Miller <tom.miller@riverside.example>',
    '[street] Parking',
    'Please leave the bay free today, a crane comes.',
  ],
  ['Sam Acorn <sam@home.example>', '[garden] Re: Compost', 'I am in. Who has the key of the shed?'],
  ['Sam Acorn <sam@home.example>', '[street] Re: Parking', 'Thanks, I have moved the car.'],
  [
    'Ola Berg <ola.berg@choir.example>',
    '[choir] Concert',
    'Doors open at six. The code of the side door is 4471.',
  ],
  [
    'Nico Hart <nico@hart.example>',
    '[bikes] For sale',
    'My old one is for sale, $120. First come, first served.',
  ],
  [
    'Mara Vale <mara.vale@post.example>',
    '[parents] Trip',
    'We still need $12 from everybody today for the bus.',
  ],
  ['Jo Smith <j.smith@oakdale.example>', '[street] The wall', 'It has been painted. Have a look.'],
];
/** Sent to an old address of the owner, whose mailbox hands everything on. */
export const HANDED_ON: readonly OrdinaryMail[] = [
  ['Ann Lee <ann.lee@northbank.example>', 'Your appointment', 'It is on Tuesday at nine. Bring your papers.'],
  [
    'Millworks <accounts@millworks.example>',
    'Invoice 5521',
    'Here is the invoice of $310. It is due in 30 days.',
  ],
  [
    'Millworks <accounts@millworks.example>',
    'Reminder 5521',
    'It seems that $310 are still open. Can you pay it today?',
  ],
  [
    'Dr. Lena Weiss <praxis@weiss.example>',
    'Check-up',
    'It is time for your yearly check-up. Call us for a date.',
  ],
  ['Hillside School <office@hillside-school.example>', 'Closed on Friday', 'The school is closed on Friday.'],
  ['Ravi Nair <ravi@nairlegal.example>', 'The contract', 'I have read it. Two points are open, see below.'],
  ['Lou Acorn <lou.acorn@home.example>', 'Photos', 'Here are the ones of the lake. Which do you like?'],
  [
    'Parcel Point <news@parcelpoint.example>',
    'Your parcel',
    'It is at the counter. Bring the pick-up code 8812.',
  ],
  [
    'City Library <loans@library.example>',
    'Two books are due',
    'Give them back by Monday, or log in to keep them longer.',
  ],
];
