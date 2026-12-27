import assert from 'node:assert/strict';
import type { JsonObject, KeptView, View } from '@xinu/proto';
import type { Part, World } from '../part.ts';
import { says, uses } from '../talk.ts';

const ASKS = 'What did I spend in March?';
export const RENAMES = 'Just call it March.';
const VIEW: JsonObject = {
  ...{ title: 'Spending in March', lead: 'sum' },
  blocks: [
    {
      ...{ type: 'stat', id: 'sum', label: 'Spent', unit: 'EUR' },
      value: { rule: 'sum', of: { block: 'shops', field: 'paid' } },
    },
    {
      ...{ type: 'list', id: 'shops', title: 'By shop' },
      rows: [
        { id: 'a', title: 'Books', cells: { paid: 30 } },
        { id: 'b', title: 'Bread', cells: { paid: 11 } },
      ],
    },
  ],
  actions: [{ id: 'why', label: 'Say why', does: { ask: 'Say why it was more.' } }],
};

async function taps({ d }: World, id: string): Promise<void> {
  const { runId } = await d.phone.change('POST', `/views/${id}/act`, { rev: 1, action: 'why' });
  assert.equal(await d.settled(runId as string), 'succeeded');
}

/** A view with a figure that code worked out, and a button that asks the bot. */
export const views: Part = {
  ...{ name: 'views', letter: 'b' },
  talk: {
    [ASKS]: [
      uses('send_card', { op: 'help' }),
      uses('send_card', { op: 'view', view: VIEW }),
      says('Here it is.'),
    ],
    'Say why it was more.': [says('Books.')],
    [RENAMES]: [
      // Its id stands in what the tool answered when the bot sent it.
      (seen) => {
        const id =
          /\bvw_\w+/.exec(JSON.stringify(seen.blocks))?.[0] ?? assert.fail('the bot does not see its view');
        return uses('send_card', {
          op: 'change',
          change: { id, rev: 1, ops: [{ op: 'title', title: 'March' }] },
        });
      },
      says('Done.'),
    ],
  },
  async put(w) {
    await w.ask(await w.thread(), ASKS);
    const [card] = w.d.rows("SELECT body FROM cards WHERE kind = 'view'");
    const { viewId: id } = JSON.parse(String(card?.['body'])) as { viewId: string };
    await taps(w, id);
    await w.d.phone.change('POST', `/views/${id}/keep`, { name: 'My March' });
    await w.d.phone.change('POST', `/views/${id}/places`, { home: true });
    return { id, name: 'My March' };
  },
  async tries(w, { id, name }) {
    const { d } = w;
    const { view } = (await d.phone.call('GET', `/views/${id as string}`)) as unknown as { view: View };
    const [sum] = view.blocks;
    assert.equal(sum?.type === 'stat' && typeof sum.value === 'object' && sum.value.result, 41);
    // One that was made before anything could be kept has no name.
    if (name !== undefined) {
      const { views: kept } = (await d.phone.call('GET', '/views')) as unknown as { views: KeptView[] };
      const mine = kept.find((v) => v.id === id);
      assert.deepEqual([mine?.name, mine?.places.home], [name, true]);
      const { revisions } = await d.phone.call('GET', `/views/${id as string}/revs`);
      assert.equal((revisions as unknown[]).length, 1);
    }
    await taps(w, id as string);
  },
};
