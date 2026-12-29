import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isOneThing } from '../../src/runtime/one-thing.ts';

test('turn.one_thing: words that may hold a second wish are not taken for one, whatever the wishes are', () => {
  for (const one of [
    ...[
      'call Ana',
      'pay the 1,200 euros',
      'call Ana at the 5:30 desk',
      'send the follow-up to Beta Garden Works',
    ],
    ...[
      "pick up Kim's coat",
      'buy milk and eggs',
      'dinner with Ana and Kim',
      'buy sand for the plants',
      'read chapter 3.2',
    ],
  ])
    assert.equal(isOneThing(one), true, one);
  for (const more of [
    ...[
      'call the bank and book a table',
      'buy milk and eggs and text Kim',
      'call Ana then text Kim',
      'call Ana, text Kim',
    ],
    ...[
      'call Ana; text Kim',
      'call Ana: text Kim',
      'call Ana. Text Kim',
      'call Ana! Text Kim',
      'call Ana (text Kim)',
    ],
    ...[
      'call Ana - text Kim',
      'call Ana – text Kim',
      'call Ana—text Kim',
      'call Ana\ntext Kim',
      'call Ana & Kim',
    ],
    ...['buy milk or eggs', 'call Ana while Kim is there', 'call Ana please text Kim'],
    'call the bank write to the landlord of the old flat look for a new sofa',
  ])
    assert.equal(isOneThing(more), false, more);
});

/** What the owner says of a reminder every day. Code answers these at once, and no model is asked. */
const EVERY_DAY = [
  ...['call mum', 'pay the rent', 'buy milk', 'water the plants', 'take out the trash', 'take the bread out'],
  ...['pick up the kids from school', 'pick up dry cleaning', 'cancel the gym', 'send Sam the contract'],
  ...[
    "read Ana's email",
    'read the email from Kim',
    'reply to the text from Dana',
    'send Kim a text message',
  ],
  ...['check the phone bill', 'buy water bottles', 'buy the book for Kim', 'ask Sam to call Ana'],
  ...['tell Kim about the change of plan', 'renew my passport', 'cook dinner', 'run 5k', 'go for a walk'],
  ...[
    'call the bank about the transfer',
    'see if Sam can bring chairs',
    'order the birthday cake',
    'pay $20 to Kim',
  ],
  ...['take the 7 pm pill', 'feed the cat', 'stretch', 'turn off the hall light', 'finish the report'],
];
const TWO = [
  ...[
    'call Sam turn off the lights',
    'parking cancel the taxi',
    'Dinner email Ana now',
    'call Sam as well as text Kim',
  ],
  ...[
    'call Sam afterwards text Kim',
    'call Sam next pay the rent',
    'call Sam -- text Kim',
    'call Sam/text Kim',
  ],
  ...[
    'call Sam → text Kim',
    'call Sam • text Kim',
    'call Sam | text Kim',
    'call Sam ~ Kim',
    'call Sam + Kim',
  ],
  ...[
    'pay the rent order the cake',
    'Movie night lock the door',
    'call mum write to Kim',
    'feed the cat call Ana',
  ],
  ...[
    'call Ana 👉 text Kim',
    'lunch,call Ana',
    'the lights text Kim',
    'call Sam after that remind me to pay',
  ],
  ...['call her email Kim', 'switch the heating on call Ana', 'let the dog in lock the door'],
];

test('turn.one_thing: an order behind the first one goes to the model, whatever stands between them', () => {
  assert.deepEqual(
    TWO.filter((said) => isOneThing(said)),
    [],
  );
});
test('turn.one_thing: what is said every day stays with code', () => {
  assert.deepEqual(
    EVERY_DAY.filter((said) => !isOneThing(said)),
    [],
  );
});
