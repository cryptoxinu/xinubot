import assert from 'node:assert/strict';
import { pointOf } from '../keys.ts';
import type { JsonObject } from '@xinu/proto';
import type { Part, World } from '../part.ts';
import { says, uses } from '../talk.ts';

const TELLS = 'Tell the neighbours about the fence.';
const NEWS = 'said never: the fence';
const HELD = "Don't tell Ada about the surprise party.";
const UNSENT = 'Ask about the ferry';
const TYPED = { text: UNSENT, ranges: [], attachments: [] };
const CHOICE = { refs: [{ provider: 'fake', model: 'main' }], mode: 'fixed' };
/** What Automatic is told: whom it asks first, and from which spending of a day on it is careful. */
const BOUNDS = { askFirst: 'fake', carefulFromMicro: 2_000_000 };
const FORGOTTEN = 'The piano teacher comes on Fridays.';

/** What the owner has decided with a tap or in passing, and would have to say again if an update lost it. */
export const choices: Part = {
  ...{ name: 'choices', letter: 'd' },
  talk: { [TELLS]: [uses('post', { op: 'tell', text: NEWS }), says('I leave it.')] },
  async put(w) {
    const { phone } = w.d;
    const [asked, chosen] = [await w.thread(), await w.thread()];
    await w.ask(asked, TELLS, 'needs_owner');
    await w.decide(asked, 'never');
    await w.ask(chosen, HELD);
    await phone.change('POST', '/models/choice', {
      role: 'talk',
      scope: 'thread',
      id: chosen,
      choice: CHOICE,
    });
    await phone.change('POST', '/models/automatic', BOUNDS);
    await phone.change('POST', '/models/agent', { bot: 'ada', efficient: true });
    await phone.call('PUT', `/state/unsent:${chosen}`, { baseRev: 0, value: TYPED });
    await phone.change('POST', '/push/register', {
      ...{
        kind: 'alert',
        token: 'abc',
        environment: 'sandbox',
        topic: 'app',
        pushKey: pointOf('any', 'push'),
      },
    });
    const { id } = await phone.change('POST', '/memory/facts', {
      ...{ space: 'personal', bot: 'primary', text: FORGOTTEN, to: 'all' },
    });
    await phone.change('POST', '/memory/forget', { refs: [id as string], reason: '' });
    return { chosen };
  },
  tries: (w, found) => holds(w, found, 1),
  /** A restore cuts off every device, and one that connects again asks for its notices anew. */
  returns: (w, found, way) => holds(w, found, way === 'set' ? 0 : 1),
};

/** `phones`: how many get notices. */
async function holds(w: World, found: JsonObject, phones: number): Promise<void> {
  const { d } = w;
  const chosen = found['chosen'] as string;
  const before = w.sent.length;
  await w.ask(await w.thread(), TELLS);
  assert.deepEqual(w.sent.slice(before), [], 'what the owner refused for good was done');
  const { entries } = await d.phone.call('GET', '/state?after=0');
  assert.match(JSON.stringify(entries), new RegExp(UNSENT), 'what was not sent yet is gone');
  const { current } = await d.phone.call('GET', `/models/choice?role=talk&scope=thread&id=${chosen}`);
  assert.deepEqual(current, CHOICE, 'the model that was chosen for a talk is another one');
  const { automatic } = await d.phone.call('GET', '/models/picker?scope=everyone');
  const { askFirst, carefulFromMicro } = automatic as Partial<typeof BOUNDS>;
  assert.deepEqual({ askFirst, carefulFromMicro }, BOUNDS, 'Automatic goes by other bounds');
  const { agent } = await d.phone.call('GET', '/models/picker?scope=bot&id=ada');
  assert.equal((agent as { efficient?: boolean }).efficient, true, 'a bot is not sparing any more');
  // Each bot that they have named stands there too: what was allowed before that is asked about again (R-712).
  assert.ok(
    d.rows('SELECT DISTINCT bot FROM kept_back').some((r) => r['bot'] === 'ada'),
    'what was to stay from a bot is not known any more',
  );
  assert.equal(d.rows('SELECT 1 FROM push_tokens').length, phones, 'the phone gets no notice any more');
  const { known } = await d.phone.call('GET', '/memory/search?space=personal&q=piano%20teacher');
  assert.deepEqual(
    (known as { forgotten?: boolean }[]).map((f) => f.forgotten),
    [true],
    'what was forgotten is known again',
  );
}
