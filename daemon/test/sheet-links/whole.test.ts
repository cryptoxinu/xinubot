import assert from 'node:assert/strict';
import { test } from 'node:test';
import { watchFaults } from '../../src/engine/fault.ts';
import { putNotice } from '../../src/engine/health.ts';
import { dropLink } from '../../src/sheet-links/link.ts';
import { tell } from '../../src/sheet-links/notices.ts';
import { DEVICE, NO_LABELS } from '../support/temp-store.ts';
import { type Cell, HEAD, PLACE, type SheetLab, sheetLab, told as hears } from './support.ts';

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

/** Every kind of notice of a link, each settled by what came after it. */
async function toldOfAll(x: SheetLab): Promise<void> {
  await x.followed(list('lead'));
  await x.taps(x.notices('sheet_follows')[0]?.id ?? '', 'undo');
  await x.tell(x.talk, 'Follow it again.');
  await x.use(x.talk, 'link', { collection: 'pipeline', said: 'Follow it again' });
  await x.look();
  await x.hand('Alder', { next_step: 'Write' });
  await x.steps([HEAD, ['Alder', 'Someone at Alder', 'lead', 'Visit'], ...list('lead').slice(2)]);
  await x.taps(x.notices('sheet_step')[0]?.id ?? '', 'undo');
  await x.steps(list('meeting'));
  x.sheet.gone = 'gone';
  for (let i = 0; i < 3; i++) await x.look();
  assert.equal(x.link()?.why, 'gone');
  x.sheet.gone = null;
  await x.steps(list('contacted'));
  const [slug = ''] = x.own.made.keys();
  x.own.stopped.set(slug, 'You have paused it.');
  await hears(x);
  x.own.stopped.clear();
  await hears(x);
}
const KINDS = ['sheet_follows', 'sheet_held', 'sheet_stands', 'sheet_step'];
/** The kinds of the settled notices that name the file, and how many events do. */
const named = (x: SheetLab): [string[], number] =>
  x.store.readTx((r) => [
    r
      .prepare(
        `SELECT DISTINCT body ->> 'code' AS code FROM cards
         WHERE kind = 'notice' AND state <> 'open' AND body LIKE '%pipeline.csv%' ORDER BY 1`,
      )
      .all()
      .map((c) => String(c['code'])),
    r.prepare("SELECT 1 FROM events WHERE payload LIKE '%pipeline.csv%'").all().length,
  ]);
async function purges(x: SheetLab, ref: string): Promise<void> {
  const p = x.port('purger');
  const g = await p.gather([ref]);
  await p.written(x.tx((tx) => p.begin(tx, g, false)));
  await p.idle();
  await x.wait(1);
}

for (const how of ['with a row', 'with the tracker, long after the link', 'from an older build'] as const)
  test(`step.ended: no settled notice names the file after a purge ${how}`, async (t) => {
    const x = await sheetLab(t);
    await toldOfAll(x);
    const [kinds, events] = named(x);
    assert.deepEqual(kinds, KINDS);
    assert.ok(events > 0);
    // Such a notice does not say of which tracker it is.
    if (how === 'from an older build')
      x.tx((tx) => {
        for (const code of KINDS) {
          const text = `Pipeline says something of pipeline.csv: ${code}.`;
          const labels = { ...NO_LABELS, spaces: ['work'], private: true };
          const id = putNotice(tx, { code, text, actions: ['ack'], labels, threadId: x.talk });
          tx.updateCard(id ?? assert.fail(), { state: 'resolved', resolvedBy: null });
        }
      });
    // The other tracker of the space keeps what was said of it.
    const other = x.tx((tx) =>
      tell(
        tx,
        { space: 'work', collection: 'pipeline-old', threadId: x.talk },
        { code: 'sheet_held', text: 'Pipeline old does not follow old.csv for now.', actions: ['ack'] },
      ),
    );
    if (how === 'with the tracker, long after the link') {
      x.tx((tx) => dropLink(tx, { space: 'work', collection: 'pipeline' }));
      await purges(x, 'col:work/pipeline');
    } else await purges(x, x.records().find((r) => r.data['firm'] === 'Cedar')?.id ?? assert.fail());
    assert.deepEqual(named(x), [[], 0]);
    assert.ok(x.notices('sheet_held').some((c) => c.id === other));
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
