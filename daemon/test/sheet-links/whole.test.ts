import assert from 'node:assert/strict';
import { test } from 'node:test';
import { watchFaults } from '../../src/engine/fault.ts';
import { DEVICE } from '../support/temp-store.ts';
import { type Cell, HEAD, PLACE, type SheetLab, sheetLab } from './support.ts';

const list = (stage: string, firms = ['Alder', 'Birch', 'Cedar', 'Dogwood', 'Elm', 'Fir']): Cell[][] => [
  HEAD,
  ...firms.map((f) => [f, `Someone at ${f}`, stage, 'Call']),
];
const all = (x: SheetLab): unknown[] => [
  x.now(),
  x.link(),
  x.store.readTx((r) => r.prepare('SELECT * FROM sheet_base ORDER BY key').all()).map((r) => ({ ...r })),
  x.count('SELECT count(*) FROM record_history'),
];

test('step.crash: a step is there whole or not at all, whatever the moment', async (t) => {
  const x = await sheetLab(t);
  await x.followed(list('lead'));
  const stages = ['contacted', 'meeting', 'diligence', 'committed', 'passed', 'lead'];
  for (const point of ['tracker_after_row', 'tracker_after_history', 'tracker_after_event'])
    for (const at of [1, 4]) {
      const before = all(x);
      const stage = stages.shift() ?? assert.fail();
      // One line less and one more, so that every kind of write is in it.
      const firms = Object.keys(x.now());
      let n = 0;
      watchFaults((p) => {
        if (p === point && ++n === at) throw new Error('cut');
      });
      try {
        await assert.rejects(x.steps(list(stage, [...firms.slice(1), `New at ${stage}`])), /cut/);
      } finally {
        watchFaults(null);
      }
      assert.ok(n >= at, 'it came to that point');
      assert.deepEqual(all(x), before, `${point} ${at}`);
      await x.crash();
      assert.deepEqual(all(x), before, `${point} ${at}, after a new start`);
      await x.look();
      assert.deepEqual(
        Object.entries(x.now()).map(([firm, row]) => [firm, row['stage']]),
        [...firms.slice(1), `New at ${stage}`].map((firm) => [firm, stage]),
      );
      const { added, changed, removed } = x.link()?.last ?? {};
      assert.deepEqual([added, changed, removed], [1, 5, 1]);
    }
});

test('step.ended: what is deleted for good does not come back with the sheet', async (t) => {
  const x = await sheetLab(t);
  await x.followed(list('lead'));
  const id = x.records().find((r) => r.data['firm'] === 'Cedar')?.id ?? assert.fail();
  const p = x.port('purger');
  const g = await p.gather([id]);
  await p.written(x.tx((tx) => p.begin(tx, g, false)));
  await p.idle();
  const held = (): unknown => x.store.readTx((r) => r.prepare('SELECT * FROM sheet_base').all());
  assert.deepEqual([x.link(), held(), x.now()['Cedar']], [null, [], undefined]);
  const [told, ...others] = x.notices('sheet_held');
  assert.match(told?.text ?? '', /^Pipeline does not follow its sheet any more: something/);
  assert.deepEqual([told?.actions, others], [['ack'], []]);
  await x.steps(list('meeting'));
  assert.deepEqual([x.now()['Cedar'], x.now()['Alder']?.['stage']], [undefined, 'lead']);
});

test('step.ended: a list that nobody follows is forgotten with its row, and nothing is said of it', async (t) => {
  const x = await sheetLab(t);
  x.sheet.write(list('lead'));
  await x.tell(x.talk, 'Put this list into the pipeline.');
  await x.use(x.talk, 'fill', { collection: 'pipeline', source: PLACE.relPath });
  assert.equal(x.link()?.state, 'known');
  const p = x.port('purger');
  const g = await p.gather(['col:work/pipeline']);
  await p.written(x.tx((tx) => p.begin(tx, g, false)));
  await p.idle();
  assert.deepEqual([x.link(), x.notices('sheet_held')], [null, []]);
});

test('step.said_once: what a device that was never the owner’s had linked is ended, and said', async (t) => {
  const x = await sheetLab(t);
  await x.followed(list('lead'));
  assert.deepEqual(x.disowns({ devices: ['dev_other'], runs: ['run_other'] }), []);
  assert.equal(x.link()?.state, 'on');
  const run = x.store.readTx(
    (r) => r.prepare('SELECT asked_by FROM sheet_links').get()?.['asked_by'],
  ) as string;
  assert.match(run, /^run_/);
  const said = x.disowns({ runs: [run] });
  assert.ok(said.includes('Pipeline had been told to follow a file. It does not any more.'), said.join('\n'));
  assert.equal(x.link()?.state, 'known');

  // The same of a tap.
  await x.taps(x.notices('tracker_filled')[0]?.id ?? '', 'follow');
  assert.equal(x.link()?.state, 'on');
  x.disowns({ devices: [DEVICE] });
  assert.equal(x.link()?.state, 'known');
});
