import assert from 'node:assert/strict';
import type { FeaturesAnswer } from '@xinu/proto';
import type { Part, World } from '../part.ts';

const BOT = 'travel';

const onTrial = async ({ d }: World): Promise<FeaturesAnswer['features']> =>
  ((await d.phone.call('GET', '/features')) as unknown as FeaturesAnswer).features;

/** What the owner has switched off for a bot stays off for it. A part that has proved itself since has no switch. */
export const switches: Part = {
  ...{ name: 'switches', letter: 'd' },
  async put(w) {
    const ids = (await onTrial(w)).map((f) => f.id);
    for (const id of ids) await w.d.phone.change('POST', `/features/${id}`, { on: false, bot: BOT });
    return { ids };
  },
  async tries(w, { ids }) {
    for (const { id, bots } of await onTrial(w))
      if ((ids as string[]).includes(id))
        assert.equal(bots.find((b) => b.bot === BOT)?.on, false, `${id} is on again`);
  },
};
