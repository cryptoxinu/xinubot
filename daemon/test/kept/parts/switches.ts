import assert from 'node:assert/strict';
import type { FeaturesAnswer } from '@xinu/proto';
import type { Part, World } from '../part.ts';

const BOT = 'travel';
/** The parts of this one are switched off in the later build alone. */
const LATER = 'ada';

const onTrial = async ({ d }: World): Promise<FeaturesAnswer['features']> =>
  ((await d.phone.call('GET', '/features')) as unknown as FeaturesAnswer).features;

const offFor = async (w: World, bot: string, ids: string[]): Promise<void> => {
  for (const { id, bots } of await onTrial(w))
    if (ids.includes(id)) assert.equal(bots.find((b) => b.bot === bot)?.on, false, `${id} is on again`);
};

/** What the owner has switched off for a bot stays off for it. A part that has proved itself since has no switch. */
export const switches: Part = {
  ...{ name: 'switches', letter: 'd' },
  async put(w) {
    const ids = (await onTrial(w)).map((f) => f.id);
    for (const id of ids) await w.d.phone.change('POST', `/features/${id}`, { on: false, bot: BOT });
    return { ids };
  },
  async tries(w, { ids }) {
    await offFor(w, BOT, ids as string[]);
  },
  async between(w) {
    const ids = (await onTrial(w)).map((f) => f.id);
    for (const id of ids) await w.d.phone.change('POST', `/features/${id}`, { on: false, bot: LATER });
    return { ids };
  },
  /** The older data has them on, and nobody has to switch them off a second time. */
  async returns(w, found) {
    await switches.tries(w, found);
    const { ids } = (found['between'] ?? { ids: [] }) as { ids: string[] };
    await offFor(w, LATER, ids);
  },
};
