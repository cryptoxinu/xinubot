import assert from 'node:assert/strict';
import type { JsonObject } from '@xinu/proto';
import { RECIPE } from '../../support/bots-start.ts';
import { until } from '../../support/model-lab.ts';
import type { Part, World } from '../part.ts';

const SLUG = 'reader';
const recipe = {
  ...RECIPE,
  tools: [],
  profile: { name: 'Reader', soul: 'Reader keeps the reading list.\n' },
};

const reportOf = async ({ d }: World, id: string): Promise<{ state: unknown; report: JsonObject }> => {
  const { state, report } = await d.phone.call('GET', `/imports/${id}`);
  return { state, report: report as JsonObject };
};

/** A bot that the owner has brought as a file and not said yes to yet. */
export const imports: Part = {
  ...{ name: 'imports', letter: 'e' },
  async put(w) {
    const { importId } = await w.d.phone.change('POST', '/imports', {
      ...{
        kind: 'recipe',
        input: { slug: SLUG, spaces: ['personal'], recipe: recipe as unknown as JsonObject },
      },
    });
    const id = importId as string;
    await until('it is read', () => w.d.rows("SELECT 1 FROM imports WHERE state = 'reading'").length === 0);
    const { state, report } = await reportOf(w, id);
    assert.equal(state, 'ready', JSON.stringify(report));
    return { id };
  },
  async tries(w, { id }) {
    const { state, report } = await reportOf(w, id as string);
    assert.deepEqual([state, report['slug']], ['ready', SLUG], 'nobody knows what became of it');
    const { proposals } = await w.d.phone.call('GET', '/proposals');
    assert.ok(
      (proposals as { id: string }[]).some((p) => p.id === report['proposalId']),
      'the bot waits for its yes no more',
    );
  },
};
