import assert from 'node:assert/strict';
import { putFact } from '../../support/put-bot.ts';
import type { Part, World } from '../part.ts';
import { says, uses } from '../talk.ts';

const PRIVATE = 'lower back pain';
const ORDERS = 'Have Travel find a mattress for lower back pain.';
const MORE = 'And one for the small room.';
const [FIRST, SECOND] = [
  'Which mattress is good for lower back pain?',
  'Which narrow one is good for lower back pain?',
];

const notices = ({ d }: World): number =>
  d.rows("SELECT 1 FROM cards WHERE kind = 'notice' AND body ->> 'code' = 'told_bot'").length;

/** Something private that one bot was told by the owner's yes: they are not asked again, nor told of it as if it were new. */
export const told: Part = {
  ...{ name: 'told', letter: 'd' },
  talk: {
    [ORDERS]: [uses('task', { op: 'handoff', bot: 'travel', body: FIRST }), says('Travel looks for one.')],
    [MORE]: [uses('task', { op: 'handoff', bot: 'travel', body: SECOND }), says('Travel looks for another.')],
    [FIRST]: [says('The firm one.')],
    [SECOND]: [says('The narrow one.')],
  },
  async put(w) {
    const since = w.d.host.clock.now();
    w.d.host.store.tx((t) => {
      putFact(t, {
        ...{ id: 'fct_0000000000000000000000BACK', scope: 'space:personal', space: 'personal' },
        ...{ subject: 'owner', predicate: 'condition/back', value: PRIVATE, since, told: ['primary'] },
      });
    });
    const thread = await w.thread();
    // Nobody reads their words while the lock is off, so the first time is one card.
    await w.ask(thread, ORDERS, 'needs_owner');
    await w.decide(thread, 'once');
    assert.equal(notices(w), 0, 'they have read it on the card');
    return { thread };
  },
  async tries(w, { thread }) {
    // A release from before the card has told them with a notice.
    const before = notices(w);
    await w.ask(thread as string, MORE);
    assert.equal(notices(w), before, 'they are told of it as if it were new');
  },
};
