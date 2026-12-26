import assert from 'node:assert/strict';
import type { JsonObject } from '@xinu/proto';
import type { Part, World } from '../part.ts';
import { finds, says } from '../talk.ts';

const WHAT = 'What do we do?';
const TOPIC = { topic: 'company.what_we_do', variant: 'short' };
const [BY_BOT, BY_HAND] = ['We build tools for small teams.', 'We build tools for tiny teams.'];
export const PAGE = '/trackers/personal/answers';

interface Row {
  id: string;
  rev: number;
  data: JsonObject;
}
const rowOf = async ({ d }: World): Promise<Row> => {
  const { rows } = (await d.phone.call('GET', PAGE)) as unknown as { rows: Row[] };
  return rows[0] ?? assert.fail('the row of the tracker is gone');
};
/** The way to the history of the one row. The daemon gives it its id. */
export const historyOf = async (w: World): Promise<string> => `/records/${(await rowOf(w)).id}/history`;
const writes = async (w: World, { id, rev }: Row, text: string): Promise<unknown> =>
  w.d.phone.change('POST', `${PAGE}/records`, {
    op: { type: 'upsert', recordId: id, rev, values: { text } },
  });

/** A tracker with a row that a bot wrote and the owner changed, and what is known of both. */
export const trackers: Part = {
  ...{ name: 'trackers', letter: 'b' },
  talk: {
    [WHAT]: [
      finds('tracker', 'upsert', {
        ...{ collection: 'answers', key: TOPIC },
        values: { text: BY_BOT, kind: 'prose' },
      }),
      says('I keep it as a draft.'),
    ],
  },
  async put(w) {
    await w.ask(await w.thread(), WHAT);
    await writes(w, await rowOf(w), BY_HAND);
    return {};
  },
  async tries(w) {
    const row = await rowOf(w);
    assert.deepEqual([row.rev, row.data], [2, { ...TOPIC, text: BY_HAND, kind: 'prose' }]);
    await writes(w, row, BY_BOT);
    const { revisions } = (await w.d.phone.call('GET', await historyOf(w))) as unknown as {
      revisions: { rev: number; change: string }[];
    };
    assert.deepEqual(
      revisions.map((r) => [r.rev, r.change]),
      [
        [3, 'changed'],
        [2, 'changed'],
        [1, 'added'],
      ],
      'what was changed in the row before is not known any more',
    );
  },
};
