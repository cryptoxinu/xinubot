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
    ...["pick up Kim's coat", 'Sonntagabend', 'buy sand for the plants', 'read chapter 3.2'],
  ])
    assert.equal(isOneThing(one), true, one);
  for (const more of [
    ...[
      'call the bank and book a table',
      'buy milk AND eggs',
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
    ...['Ana anrufen und Kim schreiben', 'Ana anrufen, außerdem Kim schreiben', 'call Ana please text Kim'],
    'call the bank write to the landlord of the old flat look for a new sofa',
  ])
    assert.equal(isOneThing(more), false, more);
});
