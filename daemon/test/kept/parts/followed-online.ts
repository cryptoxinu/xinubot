import assert from 'node:assert/strict';
import { until } from '../../support/model-lab.ts';
import type { Part, World } from '../part.ts';
import { finds, says } from '../talk.ts';

const [FILL, KEEP, END] = [
  'Put the trees of my order into their tracker.',
  'Keep the trees in step with their sheet.',
  'Stop following the sheet of the trees.',
];
const TREES = `
fields:
  - { name: tree, type: text }
  - { name: pieces, type: number }
key: [tree]
writers: [primary]
`;
/** The sheet at Google that the part before this one has put there, and of which it plays the service. */
const FILE = 'trees-of-spring';
const linkOf = ({ d }: World): Record<string, unknown> =>
  d.rows(
    "SELECT state, account_id, file_id, rel_path, columns FROM sheet_links WHERE collection = 'trees'",
  )[0] ?? assert.fail('it is not known any more from which sheet the tracker is');
const linesOf = ({ d }: World): number =>
  d.rows("SELECT 1 FROM sheet_base WHERE collection = 'trees' AND data IS NOT NULL").length;
/** It is followed, and the first look has read the sheet. */
async function follows(w: World): Promise<void> {
  await w.ask(await w.thread(), KEEP);
  await until('the first look at the sheet online', () => linesOf(w) === 2);
}
async function ends(w: World): Promise<void> {
  await w.ask(await w.thread(), END);
  assert.deepEqual([linkOf(w)['state'], linesOf(w)], ['known', 0]);
}

/** A tracker that was in step with a sheet online, and goes on with it when the owner says so. */
export const followedOnline: Part = {
  ...{ name: 'followed-online', letter: 'b' },
  talk: {
    [FILL]: [
      finds('tracker', 'fill', { collection: 'trees', source: { fileId: FILE } }),
      says('They are in.'),
    ],
    [KEEP]: [
      finds('tracker', 'link', { collection: 'trees', said: KEEP }),
      says('It follows the sheet now.'),
    ],
    [END]: [finds('tracker', 'unlink', { collection: 'trees' }), says('It does not any more.')],
  },
  async put(w) {
    const { d } = w;
    d.store.tx((tx) => {
      d.host.port('homeRepo').commitIn(tx, {
        ...{ verb: 'edit', origin: 'owner', actor: { kind: 'system', job: 'test' } },
        files: [{ path: 'spaces/personal/trackers/trees.yaml', text: TREES }],
      });
    });
    await w.ask(await w.thread(), FILL);
    assert.equal(linkOf(w)['file_id'], FILE, w.shown().slice(-600));
    await follows(w);
    // Nothing is asked at Google between here and the first question of a later build.
    await ends(w);
    return { account: String(linkOf(w)['account_id']) };
  },
  async tries(w, { account = '' }) {
    assert.deepEqual(
      { ...linkOf(w) },
      {
        ...{ state: 'known', account_id: account, file_id: FILE, rel_path: 'Trees of spring' },
        columns: '{"Tree":"tree","Pieces":"pieces"}',
      },
    );
    await follows(w);
    await ends(w);
  },
};
