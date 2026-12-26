import assert from 'node:assert/strict';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JsonObject } from '@xinu/proto';
import { jobs } from '../../../src/engine/registry.ts';
import { ownerRoot } from '../../support/folders.ts';
import { openFolder } from '../../support/open-folder.ts';
import type { Turn } from '../../support/scripted-provider/script.ts';
import type { Part, World } from '../part.ts';
import { finds, says } from '../talk.ts';

const [FILL, KEEP, END] = [
  'Put my plants into their tracker.',
  'Keep the plants in step with the sheet.',
  'Stop following the sheet of the plants.',
];
const PLANTS = `
fields:
  - { name: plant, type: text }
  - { name: days, type: number }
key: [plant]
writers: [primary]
`;
/** The sheet of the owner. Where it lies is known only once it is there. */
let sheet = '';
const fills: Turn = {
  get events() {
    return finds('tracker', 'fill', { collection: 'plants', source: sheet }).events;
  },
};
const linkOf = ({ d }: World): Record<string, unknown> =>
  d.rows("SELECT state, rel_path, columns FROM sheet_links WHERE collection = 'plants'")[0] ??
  assert.fail('it is not known any more what the tracker follows');
const linesOf = ({ d }: World): unknown[] =>
  d
    .rows("SELECT data FROM sheet_base WHERE collection = 'plants' ORDER BY key")
    .map((r) => JSON.parse(String(r['data'])) as unknown);
const total = async ({ d }: World): Promise<unknown> =>
  ((await d.phone.call('GET', '/trackers/personal/plants')) as JsonObject)['total'];

/** A tracker that follows a sheet, and what each line of that held at the last step. */
export const followed: Part = {
  ...{ name: 'followed', letter: 'b' },
  talk: {
    [FILL]: [fills, says('They are in.')],
    [KEEP]: [finds('tracker', 'link', { collection: 'plants' }), says('It follows the sheet now.')],
    [END]: [finds('tracker', 'unlink', { collection: 'plants' }), says('It does not any more.')],
  },
  async put(w) {
    const { d } = w;
    const folder = join(ownerRoot(w.t), 'garden');
    mkdirSync(folder);
    sheet = join(folder, 'plants.csv');
    writeFileSync(sheet, 'Plant,Days\nFern,3\nIvy,7\n');
    // One that was written this moment is left until the next look.
    const earlier = new Date(Date.now() - 3_600_000);
    utimesSync(sheet, earlier, earlier);
    await openFolder(d, folder);
    d.store.tx((tx) => {
      d.host.port('homeRepo').commitIn(tx, {
        ...{ verb: 'edit', origin: 'owner', actor: { kind: 'system', job: 'test' } },
        files: [{ path: 'spaces/personal/trackers/plants.yaml', text: PLANTS }],
      });
    });
    const thread = await w.thread();
    await w.ask(thread, FILL);
    await w.ask(thread, KEEP);
    await (jobs.get('sheet-links.look') ?? assert.fail('nobody looks')).fn();
    assert.deepEqual(linesOf(w), [{ days: 3 }, { days: 7 }], w.shown().slice(-600));
    return {};
  },
  async tries(w) {
    // The sheet itself lay outside and is gone, so it may be held by now.
    const { state, ...link } = linkOf(w);
    assert.match(String(state), /^(?:on|held)$/);
    assert.deepEqual(link, { rel_path: 'plants.csv', columns: '{"Plant":"plant","Days":"days"}' });
    assert.deepEqual(linesOf(w), [{ days: 3 }, { days: 7 }], 'what the sheet held is not known any more');
    await w.ask(await w.thread(), END);
    assert.deepEqual([linkOf(w)['state'], linesOf(w), await total(w)], ['known', [], 2]);
  },
};
