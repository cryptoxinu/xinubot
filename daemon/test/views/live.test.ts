import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, Labels, View, ViewRevision } from '@xinu/proto';
import type { DaemonModule } from '../../src/host.ts';
import { NONE } from '../../src/tools/labels.ts';
import { registerReadyView } from '../../src/views/ready.ts';
import { type Cell, registerViewSource } from '../../src/views/source-registry.ts';
import { says } from '../support/loop-lab.ts';
import { codeIs } from '../support/temp-store.ts';
import { type ViewLab, only, sends, textAt, viewLab } from './lab.ts';

/** A view that stands on sources: told of a change once, read when somebody looks, whole or not at all (R-411, R-620, R-621). */

const HOUR = 3_600_000;

/** What two sources of an invented lane hold. The names are those that no lane has built yet. */
interface Diary {
  runs: { id: string; title: string; km: number }[];
  /** Why the second source is not read. */
  shut?: string;
  /** The first source appeared since the last reading, but cannot be read yet. */
  unavailable?: boolean;
  labels?: Partial<Labels>;
  reads: number;
  /** Happens while the rows are on their way. */
  meanwhile?: () => void;
}
function lane(d: Diary): DaemonModule {
  const own = { fields: {}, right: { tool: 'send_card', operation: 'view' } };
  const row = ({
    id,
    ...values
  }: { id: string } & Record<string, Cell>): { id: string; values: typeof values } => ({
    id,
    values,
  });
  return {
    ...{ name: 'diary', core: false, requires: [] },
    wire() {
      registerReadyView('diary', {
        make() {
          const empty = { title: 'Running', blocks: [{ type: 'text', id: 'none', text: 'No runs yet.' }] };
          return { view: d.runs.length === 0 ? empty : RUNS };
        },
        touches({ type, payload }, { space }) {
          return type === 'record.changed' && (payload as JsonObject)['space'] === space;
        },
      });
      registerViewSource('calendar', {
        ...{ ...own, changedOn: ['record.changed'] },
        touches: (_, { space }, view) => space === view.space,
        read() {
          d.reads += 1;
          if (d.unavailable) return Promise.resolve({ refused: 'unavailable', labels: NONE });
          const rows = d.runs.map(row);
          d.meanwhile?.();
          const labels = { ...NONE, ...d.labels };
          return Promise.resolve({
            rows,
            fields: ['title', 'km'],
            as: { title: 'title', end: 'km' },
            labels,
          });
        },
      });
      registerViewSource('today', {
        ...{ ...own, changedOn: [] },
        read: () =>
          Promise.resolve(
            d.shut === undefined
              ? { rows: d.runs.map(row), fields: ['title', 'km'], as: { title: 'title' }, labels: NONE }
              : { refused: d.shut, labels: NONE },
          ),
      });
    },
  };
}

const RUNS: JsonObject = {
  title: 'Running',
  sources: [{ id: 'runs', name: 'calendar', query: {} }],
  blocks: [
    { type: 'list', id: 'last', source: 'runs', rows: [] },
    {
      ...{ type: 'stat', id: 'km', label: 'Run', unit: 'km' },
      value: { rule: 'sum', of: { source: 'runs', field: 'km' } },
    },
    { type: 'text', id: 'note', text: 'Every run counts.' },
  ],
};
const [RED, BLUE, GREEN] = [
  { id: 'r1', title: 'Red', km: 5 },
  { id: 'r2', title: 'Blue', km: 8 },
  { id: 'r3', title: 'Green', km: 3 },
];

interface Live extends ViewLab {
  d: Diary;
  id: string;
  /** A row of the source is written, and what follows from that has happened. */
  changes(runs?: Diary['runs'], space?: string): Promise<void>;
  /** The bot sends a change of the view, and the test gets its answer. */
  bot(change: JsonObject): Promise<ViewLab['results'][number]>;
  /** What the apps were told of it, oldest first. */
  told(): JsonObject[];
  versions(): Promise<ViewRevision[]>;
  /** How often the model was asked. */
  asked(): number;
}
async function shown(t: TestContext, view: JsonObject = RUNS, more: Partial<Diary> = {}): Promise<Live> {
  const d: Diary = { runs: [RED], reads: 0, ...more };
  const lab = await viewLab(t, [sends('view', { view }), says('Here it is.')], [], [lane(d)]);
  const { x, thread } = lab;
  assert.equal(await x.h.need('views'), 'ready');
  await x.ask(thread, 'Show me my runs.');
  const { id } = only(lab);
  let n = 0;
  const write = (space: string): void => {
    const recordId = `rec_${String(++n).padStart(26, '0')}`;
    x.tx((tx) =>
      tx.append({ type: 'record.changed', payload: { space, collection: 'runs', recordId, rev: 1 } }),
    );
  };
  return {
    ...{ ...lab, d, id, told: () => x.events('view.changed'), asked: () => x.script.seen.length },
    async changes(runs = d.runs, space = 'work') {
      d.runs = runs;
      write(space);
      await new Promise((done) => setImmediate(done));
    },
    async bot(change) {
      x.script.add(sends('change', { change: { id, ...change } }), says('Done.'));
      await x.ask(thread, 'Go on');
      return lab.results.at(-1) ?? assert.fail('no answer');
    },
    async versions() {
      const { revisions } = await x.route('GET /views/{id}/revs', { id });
      return revisions as unknown as ViewRevision[];
    },
  };
}
const titles = ({ view }: { view: View }, block = 0): string[] => {
  const b = view.blocks[block];
  return b?.type === 'list' ? b.rows.map((r) => r.title) : assert.fail('no list');
};
const sumOf = ({ view }: { view: View }): unknown => {
  const b = view.blocks.find((one) => one.id === 'km');
  return b?.type === 'stat' && typeof b.value === 'object' ? b.value.result : b;
};

test('view.sources: a change of a row is told once, and read without a model when somebody looks', async (t) => {
  const l = await shown(t);
  const [asked, reads] = [l.asked(), l.d.reads];
  await l.changes([RED], 'personal');
  assert.deepEqual(l.told(), [], 'the rows of another space are none of this view');

  for (const runs of [
    [RED, BLUE],
    [RED, BLUE, GREEN],
    [BLUE, GREEN],
  ])
    await l.changes(runs);
  assert.deepEqual(l.told(), [{ viewId: l.id, rev: 2, blocks: ['last', 'km'], data: true }]);
  assert.equal(l.d.reads, reads, 'nobody looks, so nothing is read');

  const now = await l.get(l.id);
  assert.deepEqual([titles(now), sumOf(now), now.view.rev], [['Blue', 'Green'], 11, 2]);
  assert.equal(l.told().length, 1, 'the revision that was told of is the one that came');
  assert.equal(l.d.reads, reads + 1);

  await l.changes([GREEN]);
  assert.deepEqual([l.told().length, l.told().at(-1)?.['rev']], [2, 3]);
  // The row that changed may be one that the view does not show. What was told of comes all the same.
  await l.get(l.id);
  await l.changes([GREEN]);
  assert.deepEqual([(await l.get(l.id)).view.rev, l.told().length], [4, 3]);
  assert.equal(l.asked(), asked, 'no request to a model in all of this');
});

test('view.sources: a ready page still hears about new rows after its last list disappears', async (t) => {
  const l = await shown(t, { ready: 'diary' });
  await l.changes([]);
  const empty = await l.get(l.id);
  assert.deepEqual(
    empty.view.blocks.map((b) => b.id),
    ['none'],
  );
  const count = l.told().length;
  await l.changes([BLUE]);
  assert.equal(l.told().length, count + 1);
  assert.deepEqual(titles(await l.get(l.id)), ['Blue']);
});

test('view.sources: a new source fails before it appears on the page, for the app and bot', async (t) => {
  const l = await shown(t, { ready: 'diary' });
  await l.changes([]);
  const empty = await l.get(l.id);
  await l.x.clock.advance(HOUR);
  await l.changes([BLUE]);
  l.d.unavailable = true;
  const app = await l.get(l.id);
  assert.deepEqual(app.view, empty.view);
  assert.deepEqual(app['unread'], ['runs']);
  const { facts } = await l.bot({});
  assert.deepEqual(facts['unread'], ['runs']);
  assert.equal(facts['asOf'], empty.view.asOf);
  assert.match(textAt(facts, 'unreadSays'), /could not be read/);

  delete l.d.unavailable;
  l.d.meanwhile = () => {
    throw new Error('reading failed');
  };
  assert.deepEqual((await l.get(l.id))['unread'], ['runs']);
  delete l.d.meanwhile;
  const again = await l.get(l.id);
  assert.equal(again['unread'], undefined);
  assert.deepEqual(titles(again), ['Blue']);
});

test('view.sources: what changes while the rows are read is told anew, and never stands as the newest', async (t) => {
  const l = await shown(t);
  await l.changes([RED, BLUE]);
  l.d.meanwhile = () => {
    delete l.d.meanwhile;
    void l.changes([RED, BLUE, GREEN]);
  };
  const first = await l.get(l.id);
  assert.deepEqual([titles(first), first.view.rev], [['Red', 'Blue'], 2]);
  await new Promise((done) => setImmediate(done));
  assert.equal(l.told().at(-1)?.['rev'], 3, 'the app reads it once more');
  assert.deepEqual(titles(await l.get(l.id)), ['Red', 'Blue', 'Green']);
});

test('view.sources: what a purge takes while the rows are read does not come back with them', async (t) => {
  const l = await shown(t);
  await l.changes([RED, BLUE]);
  l.d.meanwhile = () => {
    delete l.d.meanwhile;
    // As a purge does it: other words under the same revision.
    l.x.tx((tx) => {
      for (const table of ['views', 'view_revs'])
        tx.prepare(`UPDATE ${table} SET body = replace(body, 'Every run counts', 'Gone')`).run([]);
    });
  };
  const first = await l.get(l.id);
  assert.equal(JSON.stringify(first).includes('Every run counts'), false);
  assert.deepEqual([first.view.rev, l.told().at(-1)?.['rev']], [1, 2]);
  const next = await l.get(l.id);
  assert.deepEqual(
    [titles(next), JSON.stringify(next).includes('Every run counts')],
    [['Red', 'Blue'], false],
  );
});

test('view.sources: a source that tells of nothing is read when the view is opened, and other apps hear of it', async (t) => {
  const l = await shown(t);
  assert.equal((await l.get(l.id)).view.rev, 1, 'the same rows are the same view');
  l.d.runs = [RED, BLUE];
  assert.deepEqual(titles(await l.get(l.id)), ['Red', 'Blue']);
  assert.deepEqual(l.told(), [{ viewId: l.id, rev: 2, blocks: ['last', 'km'], data: true }]);
});

test('view.sources: newer rows are no version, and take none away (R-620)', async (t) => {
  const l = await shown(t);
  const first = await l.bot({ rev: 1, ops: [{ op: 'title', title: 'My runs' }] });
  assert.equal(first.facts['rev'], 2);
  for (let km = 1; km <= 14; km++) {
    await l.changes([{ ...RED, km }]);
    await l.get(l.id);
  }
  const versions = await l.versions();
  assert.deepEqual(
    versions.map((v) => [v.rev, v.by]),
    [
      [16, 'bot'],
      [1, 'bot'],
    ],
  );
  const now = await l.get(l.id);
  assert.equal(
    (now['changed'] as JsonObject)['line'],
    versions[0]?.line,
    'the change of the bot is the last one',
  );

  // The bot knows the view by the number that it had then. The same version stands, so the change is taken.
  const next = await l.bot({ rev: 2, ops: [{ op: 'title', title: 'All my runs' }] });
  assert.deepEqual([next.isError, next.facts['rev']], [false, 17]);
  const stale = await l.bot({ rev: 2, ops: [{ op: 'title', title: 'Old' }] });
  assert.equal(stale.isError, true, 'that version stands no more');

  // An earlier version comes back with the rows of today.
  await l.x.route('POST /views/{id}/bring-back', { id: l.id }, { clientOpId: 'back', rev: 1 });
  const back = await l.get(l.id);
  assert.deepEqual([back.view.title, sumOf(back)], ['Running', 14]);
});

test('view.sources: one source that cannot be read leaves all of the view as it was, and is named (R-621)', async (t) => {
  const sources = [...(RUNS['sources'] as JsonObject[]), { id: 'plan', name: 'today', query: {} }];
  const blocks = [
    ...(RUNS['blocks'] as JsonObject[]),
    { type: 'list', id: 'next', source: 'plan', rows: [] },
  ];
  const l = await shown(t, { ...RUNS, sources, blocks });
  const before = await l.get(l.id);
  assert.equal(before['unread'], undefined);
  await l.x.clock.advance(5 * HOUR);
  l.d.shut = 'the owner has taken it away';
  await l.changes([RED, BLUE]);
  const now = await l.get(l.id);
  assert.deepEqual(now['unread'], ['plan']);
  assert.deepEqual(
    [titles(now), titles(now, 3), sumOf(now)],
    [['Red'], ['Red'], 5],
    'no half of it is newer',
  );
  assert.equal(now.view.asOf, before.view.asOf, 'it says from when it is');

  const told = l.told().length;
  await l.changes([RED, BLUE, GREEN]);
  await l.changes([RED, GREEN]);
  assert.equal(l.told().length, told, 'nobody is sent to a source that is shut');
  const read = await l.bot({});
  assert.deepEqual([read.facts['unread'], read.facts['asOf']], [['plan'], before.view.asOf]);
  // What its bot may read no more is not told to it again. The owner still sees it as it was.
  assert.deepEqual(read.facts['mayNotShow'], [{ id: 'next', type: 'list' }]);
  assert.deepEqual(
    (read.facts['blocks'] as JsonObject[]).map((b) => b['id']),
    ['last', 'km', 'note'],
  );

  delete l.d.shut;
  const again = await l.get(l.id);
  assert.deepEqual(
    [again['unread'], titles(again), titles(again, 3)],
    [undefined, ['Red', 'Green'], ['Red', 'Green']],
  );
  assert.equal(again.view.asOf, l.x.clock.now());
});

test('view.sources: a view is as old as its last reading, and what the bot typed as old as it was', async (t) => {
  const l = await shown(t);
  const { asOf = 0 } = (await l.get(l.id)).view;
  await l.x.clock.advance(2 * HOUR);
  const later = await l.get(l.id);
  assert.deepEqual([later.view.asOf, later.view.rev], [asOf + 2 * HOUR, 1], 'the same rows, read anew');

  const typed = { type: 'stat', id: 'goal', label: 'Goal', value: 60, unit: 'km' };
  await l.bot({ rev: 1, ops: [{ op: 'put_after', after: 'km', block: typed }] });
  const { asOf: then } = (await l.get(l.id)).view;
  await l.x.clock.advance(HOUR);
  assert.equal((await l.get(l.id)).view.asOf, then);
});

test('view.sources: rows that a stranger wrote mark the view, and a tap on it brings the mark along', async (t) => {
  const view = { ...RUNS, actions: [{ id: 'more', label: 'Tell me more', does: { ask: 'Tell me more.' } }] };
  const l = await shown(t, view);
  const marks = (): Labels => l.x.labels.read(l.thread).labels;
  assert.equal(marks().untrusted, false);
  l.d.labels = { untrusted: true };
  const { view: now } = await l.get(l.id);
  assert.equal(l.views()[0]?.origin, 'untrusted');
  l.x.script.add(says('Red was the first.'));
  await assert.rejects(l.tap(l.id, { rev: now.rev + 1, action: 'more' }), codeIs('conflict'));
  assert.equal(marks().untrusted, false, 'to look at it is no reading of the bot');
  const run = await l.tap(l.id, { rev: now.rev, action: 'more' });
  assert.equal(marks().untrusted, true);
  await l.x.settled(textAt(run, 'runId'));
});
