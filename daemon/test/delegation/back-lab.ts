import type { TestContext } from 'node:test';
import type { MessageBlock } from '@xinu/proto';
import type { ReadOwner } from '../../src/policy/owner-reader.ts';
import { type DelegationTest, delegationLab } from '../support/delegation-lab.ts';
import { says } from '../support/loop-lab.ts';
import { putFact } from '../support/put-bot.ts';
import { DEVICE } from '../support/temp-store.ts';
import type { Turn } from '../support/scripted-provider/script.ts';

// An owner with a bad back, whose main bot alone knows of it.

const BACK = 'lower back pain';
const HOME = '14 Garden Road, Brighton';
export const STRETCHES = 'Have Research find me three stretches for lower back pain.';

export async function lab(t: TestContext, readOwner?: ReadOwner): Promise<DelegationTest> {
  const x = await delegationLab(t, {
    bots: { research: ['work', 'personal'], post: ['work'] },
    ...(readOwner === undefined ? {} : { readOwner }),
  });
  for (const [n, predicate, value] of [
    [1, 'condition/back', BACK],
    [2, 'place/home', HOME],
    [3, 'condition/asthma', 'light asthma'],
  ] as const)
    x.tx((tx) => {
      putFact(tx, {
        ...{ id: `fct_${String(n).padStart(26, '0')}`, scope: 'space:work', space: 'work', subject: 'owner' },
        ...{ predicate, value, since: x.clock.now(), told: ['primary'] },
      });
    });
  for (const who of ['research/consult', 'research/task', 'post/consult', 'post/task'])
    x.always(who, () => says('Here it is.'));
  return x;
}
const notices = (x: DelegationTest): number =>
  x.cards('notice').filter((c) => c.body['code'] === 'told_bot').length;

let n = 0;
/** The owner says it, the bot does that, and whatever is asked is answered as told. */
export async function goes(
  x: DelegationTest,
  thread: string,
  said: string | MessageBlock[],
  does: Turn,
  answer: 'once' | null = 'once',
): Promise<{ asked: number; told: number }> {
  x.forget();
  x.plays('primary', does, says('Done.'), says('It is there.'));
  const [before, waited] = [notices(x), x.asks().length];
  if (typeof said === 'string') await x.talk(thread, said);
  else {
    x.tx((tx) =>
      tx.acceptOwnerMessage({
        ...{ deviceId: DEVICE, clientOpId: `ordered-${++n}`, threadId: thread, blocks: said },
      }),
    );
    x.e.notify(thread);
    await x.quiet();
  }
  const asked = x.asks().length - waited;
  if (answer !== null) for (const a of x.asks()) x.decide(a.id, answer);
  await x.quiet();
  return { asked, told: notices(x) - before };
}
export const NONE = { asked: 0, told: 0 };
/** Not asked, and shown once with an undo, as an order or an earlier yes let it through. */
export const SHOWN = { asked: 0, told: 1 };
export const ASKED = { asked: 1, told: 0 };
