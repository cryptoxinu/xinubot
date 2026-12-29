import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, Labels } from '@xinu/proto';
import { watchFaults } from '../../src/engine/fault.ts';
import type { Trigger } from '../../src/scheduler/automation.ts';
import type { Watch } from '../../src/scheduler/triggers/port.ts';
import type { Tx } from '../../src/store/index.ts';
import { trackersModule } from '../../src/trackers/module.ts';
import { findCollection } from '../../src/trackers/rows.ts';
import { RecordStore } from '../../src/trackers/store.ts';
import { trackerSource } from '../../src/trackers/trigger.ts';
import type { Evidence, Values, WriteRequest, Written } from '../../src/trackers/types.ts';
import { rest } from '../support/engine-start.ts';
import { MINUTE, tells } from '../support/scheduler-lab.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import {
  Feed,
  type TriggersLab,
  bySlack,
  dieAt,
  triggersLab,
  watchPoints,
  watches,
} from '../support/triggers-lab.ts';

type OfTracker = Extract<Trigger, { kind: 'tracker' }>;
const DEALS = `
fields:
  - { name: name, type: text }
  - { name: stage, type: select, options: [lead, meeting, passed] }
  - { name: size, type: number }
  - { name: notes, type: text }
key: [name]
writers: [primary]
`;
const on = (op: OfTracker['when']['op'], more: Partial<OfTracker['when']> = {}): OfTracker => ({
  ...{ kind: 'tracker', space: 'personal', collection: 'deals' },
  when: { op, ...more },
});
const toMeeting = on('updated', { field: 'stage', equals: 'Meeting' });
const FROM_MAIL: Labels = {
  ...{ spaces: ['personal'], private: true, untrusted: true, privateSources: ['mail:box'] },
};

interface DealsLab extends TriggersLab {
  /** Writes a row in a transaction that is there already. */
  put(t: Tx, name: string, values?: Values, more?: Partial<WriteRequest>): Written;
  write(name: string, values?: Values, more?: Partial<WriteRequest>): Promise<Written>;
  /** Many rows, as one change. Its name. */
  fill(names: readonly string[]): string;
  /** Takes a row away, as one change. Its name. */
  remove(recordId: string): string;
  undo(change: string): void;
  /** What each script of this automation was handed. */
  handed(slug: string): Handed[][];
  /** How each firing ended. */
  ends(slug: string): (string | undefined)[][];
}
interface Handed {
  tracker: string;
  op: string;
  count: number;
  rows: { id: string; rev: number; data: JsonObject; changed?: true }[];
}
const namesIn = (h: Handed | undefined, isNew = false): unknown[] =>
  (h?.rows ?? []).filter((x) => !isNew || x.changed === true).map((x) => x.data['name']);

/** The scheduler, the triggers and the trackers as the daemon runs them, with one tracker in Personal and one in Work. */
async function dealsLab(t: TestContext, slack?: Feed): Promise<DealsLab> {
  const sources = slack === undefined ? {} : { 'message:slack': slack };
  const lab = (await triggersLab(t, sources, { modules: () => [trackersModule()] })) as DealsLab;
  const { b } = lab;
  assert.equal(await b.f.host?.need('trackers'), 'ready', b.f.lines.slice(-5).join('\n'));
  file(lab, 'personal', 'deals', DEALS);
  file(lab, 'personal', 'others', DEALS);
  file(lab, 'work', 'deals', DEALS);
  const evidence = (): Evidence[] => [{ kind: 'text', ref: 'a-note', digest: '', observedAt: b.clock.now() }];
  lab.put = (x, name, values = {}, more = {}) =>
    b.port('trackers').writeRecord(x, {
      ...{ space: 'personal', collection: 'deals', key: { name }, values },
      ...{ origin: 'system', labels: NO_LABELS, evidence: evidence() },
      ...more,
    }).record;
  lab.write = async (...w) => {
    const written = b.tx((x) => lab.put(x, ...w));
    await rest();
    return written;
  };
  lab.fill = (names) => {
    const changeId = b.port('trackers').newChange();
    b.tx((x) => {
      for (const name of names) lab.put(x, name, {}, { changeId });
    });
    return changeId;
  };
  const nobody = (): null => null;
  const store = new RecordStore({
    ...{ clock: b.clock, newId: b.newId, saidOn: nobody, givenOn: nobody },
    ...{ keeperOf: nobody, fromTemplate: nobody },
    guarded: (_, c) => c,
    blobs: () => b.port('blobs'),
    proposals: () => b.port('proposals'),
  });
  lab.remove = (recordId) => {
    const changeId = b.port('trackers').newChange();
    b.tx((x) => {
      const c = findCollection(x, 'personal', 'deals') ?? assert.fail('no tracker');
      store.remove(x, c, {
        ...{ recordId, changeId, origin: 'system', labels: NO_LABELS, evidence: evidence() },
      });
    });
    return changeId;
  };
  lab.undo = (change) => void b.tx((x) => b.port('trackers').undoChange(x, change, b.phone.deviceId));
  lab.handed = (slug) =>
    lab.scripts.seen
      .filter((j) => j.input.automation === slug)
      .map((j) => j.input.events as unknown as Handed[]);
  lab.ends = (slug) => lab.all(slug).map((o) => (o.reason === undefined ? [o.state] : [o.state, o.reason]));
  return lab;
}
function file({ b }: TriggersLab, space: string, slug: string, text: string): void {
  b.tx((x) => {
    b.port('homeRepo').commitIn(x, {
      ...{ verb: 'edit', files: [{ path: `spaces/${space}/trackers/${slug}.yaml`, text }], origin: 'owner' },
      actor: { kind: 'system', job: 'test' },
    });
  });
}
/** The source alone, asked as the watcher and the scheduler ask it. */
function sourceIn(lab: DealsLab, trigger: OfTracker, bot = 'primary') {
  const source = trackerSource({ store: () => lab.b.f.store ?? assert.fail('no store') });
  const w: Watch<OfTracker> = {
    ...{ bot, slug: 'alone', member: 0, trigger, space: 'personal', a: watches('alone', trigger) },
  };
  return {
    look: (seq = 0) => source.poll(w, { seq }, new AbortController().signal),
    now: (keys: readonly string[]) =>
      lab.b.read((r) => source.recheck?.(r, w, keys, 'start')) ?? assert.fail('it says nothing'),
  };
}

for (const kind of ['alone', 'group']) {
  const grouped = kind === 'group';
  async function watchingCreations(t: TestContext) {
    const slack = new Feed();
    const lab = await dealsLab(t, slack);
    const created = on('created');
    await lab.make(watches('new', grouped ? { kind: 'group', any: [bySlack, created] } : created));
    if (grouped) {
      slack.add('opens');
      await lab.tell('message:slack');
    }
    return { lab, slack };
  }

  test(`tracker.survivors: only the second creation still holds at start (${kind})`, async (t) => {
    const { lab } = await watchingCreations(t);
    const { b } = lab;

    // One look sees both creations. The first row is gone before the script can start.
    lab.scripts.answer = () => ({ result: 'report', text: 'Birch arrived.' });
    const changeId = b.port('trackers').newChange();
    const [ash, birch] = b.tx((x) => [lab.put(x, 'Ash'), lab.put(x, 'Birch', {}, { changeId })] as const);
    lab.remove(ash.id);
    await rest();
    if (grouped) await lab.pass(MINUTE);

    const key = `${grouped ? 'm1:' : ''}r:personal/deals/${changeId}/`;
    const batch = lab.groups('new').at(-1);
    assert.equal(batch?.length, 2);
    assert.equal(batch?.[1]?.key, key);
    const input = lab.scripts.seen.at(-1)?.input;
    const rows = [{ id: birch.id, rev: birch.rev, data: { name: 'Birch' }, changed: true }];
    assert.deepEqual(input?.events, [{ tracker: 'deals', op: 'created', count: 1, rows }]);
    assert.partialDeepStrictEqual(input, { key, missed: 0 });
    assert.deepEqual(lab.told('text'), ['Birch arrived.']);

    await b.crash();
    await lab.pass(5 * MINUTE, MINUTE);
    assert.equal(lab.scripts.seen.length, grouped ? 2 : 1, 'the folded creations never run again');
  });

  test(`tracker.report: one change disappears during the script, and the other is told by a new look (${kind})`, async (t) => {
    const { lab, slack } = await watchingCreations(t);
    if (grouped) {
      slack.confirm = (_, keys) => Promise.resolve({ keys: [], later: keys });
      slack.add('waiting');
      await lab.tell('message:slack');
    }

    const changeId = lab.b.port('trackers').newChange();
    const [ash, birch] = lab.b.tx((x) => [lab.put(x, 'Ash', {}, { changeId }), lab.put(x, 'Birch')] as const);
    const names = (events: readonly JsonObject[]): string[] =>
      events.flatMap((e) => namesIn(e as unknown as Handed, true).map(String)).sort();
    lab.scripts.answer = () => {
      lab.remove(ash.id);
      slack.confirm = (_, keys) => Promise.resolve({ keys });
      lab.scripts.answer = ({ input }) => {
        const told = names(input.events);
        return told.length === 0
          ? { result: 'nothing' }
          : { result: 'report', text: `${told.join(' and ')} arrived.`, state: 'reported' };
      };
      return { result: 'report', text: 'Ash and Birch arrived.', state: 'stale' };
    };
    await rest();
    if (grouped) await lab.pass(MINUTE);

    const at = grouped ? 1 : 0;
    const own = lab.scripts.seen.slice(at).map((j) => names(j.input.events));
    assert.deepEqual(own.slice(0, 2), [['Ash', 'Birch'], ['Birch']]);
    assert.equal(lab.scripts.seen[at + 1]?.input.state, null, 'nothing of the first look is kept');
    assert.deepEqual(lab.told('text'), ['Birch arrived.']);
    const row = (part: string) => lab.all('new').find((o) => o.key.includes(part));
    const lost = row(changeId);
    assert.deepEqual([lost?.state, lost?.reason], ['gated_out', 'changed']);
    const told = lab.all('new').find((o) => o.state === 'done');
    assert.ok(told !== undefined && told.key !== lost?.key && birch.id !== ash.id);
    assert.equal(lab.scripts.seen.length, grouped ? 4 : 2);
    if (grouped)
      assert.partialDeepStrictEqual(lab.scripts.seen[3]?.input, { key: 'm0:waiting', state: 'reported' });

    await lab.b.crash();
    await lab.pass(5 * MINUTE, MINUTE);
    assert.deepEqual(lab.told('text'), ['Birch arrived.'], 'once');
  });
}

test('tracker.report: one import still counts while one of its rows matches', async (t) => {
  const lab = await dealsLab(t);
  await lab.make(watches('new', on('created')));
  const changeId = lab.b.port('trackers').newChange();
  const ash = lab.b.tx((x) => {
    const first = lab.put(x, 'Ash', {}, { changeId });
    lab.put(x, 'Birch', {}, { changeId });
    return first;
  });
  lab.scripts.answer = () => {
    lab.remove(ash.id);
    return { result: 'report', text: 'A new import arrived.' };
  };
  await rest();
  assert.deepEqual(namesIn(lab.handed('new')[0]?.[0], true).sort(), ['Ash', 'Birch']);
  assert.deepEqual(lab.ends('new'), [['done']]);
  assert.deepEqual(lab.told('text'), ['A new import arrived.']);
});

for (const end of ['returns', 'throws']) {
  test(`tracker.fold: the script ${end}, and a room excluded at start keeps nothing of it`, async (t) => {
    const slack = new Feed();
    const lab = await dealsLab(t, slack);
    await lab.make(watches('either', { kind: 'group', any: [bySlack, on('created')] }));
    await lab.write('Ash');
    // The next two sources share the follow-up. The room closes after confirmation.
    const checked: string[][] = [];
    slack.confirm = (_, keys) => {
      checked.push([...keys]);
      return Promise.resolve({ keys: ['closed'], later: ['waiting'] });
    };
    slack.holds = (keys, when) => ({ keys: when === 'start' ? keys.filter((k) => k !== 'closed') : keys });
    slack.add('closed');
    slack.add('waiting');
    await lab.tell('message:slack');
    await lab.write('Birch');
    const trackerKey = lab.all('either').find((o) => o.state === 'coalesced' && o.key.startsWith('m1:'))?.key;
    assert.ok(trackerKey);
    lab.scripts.answer = () => {
      slack.confirm = (_, keys) => Promise.resolve({ keys });
      lab.scripts.answer = () => ({ result: 'nothing' });
      if (end === 'throws') throw new Error('script failed');
      return { result: 'nothing', state: 'finished tracker' };
    };
    await lab.pass(MINUTE);
    assert.deepEqual(checked, [['closed', 'waiting']]);
    assert.deepEqual(
      lab.scripts.seen.map((j) => j.input.events.map((e) => e['tracker'] ?? e['key'])),
      [['deals'], ['deals'], ['waiting']],
    );
    assert.deepEqual(namesIn(lab.handed('either')[1]?.[0], true), ['Birch']);
    assert.partialDeepStrictEqual(lab.scripts.seen[1]?.input, { key: trackerKey, missed: 0 });
    assert.equal(lab.scripts.seen[2]?.input.state, end === 'throws' ? null : 'finished tracker');
    const state = (key: string) => lab.all('either').find((o) => o.key === key)?.state;
    // One piece of work settles both, under the key that came first.
    assert.equal(state('m0:closed'), end === 'throws' ? 'failed' : 'nothing_to_do');
    assert.equal(state(trackerKey), 'coalesced');
    assert.equal(state('m0:waiting'), 'nothing_to_do');
  });
}

test('tracker.when: a row that comes to match starts it once, and is handed over as it is now', async (t) => {
  const lab = await dealsLab(t);
  await lab.write('Ash');
  await lab.make(watches('new', on('created')));
  await lab.make(watches('meets', toMeeting));
  await lab.make(watches('sized', on('updated', { field: 'size' })));
  await rest();
  assert.deepEqual([lab.all('new'), lab.all('meets')], [[], []], 'what was there before starts nothing');

  const { id: birch } = await lab.write('Birch', { stage: 'lead' });
  assert.deepEqual(lab.ends('new'), [['nothing_to_do']]);
  const [[first] = []] = lab.handed('new');
  assert.deepEqual([first?.tracker, first?.op, first?.count], ['deals', 'created', 2]);
  assert.deepEqual([namesIn(first), namesIn(first, true)], [['Birch', 'Ash'], ['Birch']]);

  await lab.write('Birch', { notes: 'Call them.' });
  // The same value once more is no change.
  await lab.write('Birch', { stage: 'lead' });
  assert.deepEqual([lab.ends('meets'), lab.ends('sized')], [[], []]);
  await lab.write('Birch', { stage: 'meeting' });
  await lab.write('Birch', { notes: 'On Monday.' });
  assert.deepEqual(lab.ends('meets'), [['nothing_to_do']], 'it is at a meeting, and another field changed');
  const data = { name: 'Birch', stage: 'meeting', notes: 'Call them.' };
  assert.deepEqual(lab.handed('meets'), [
    [{ tracker: 'deals', op: 'updated', count: 1, rows: [{ id: birch, rev: 3, data, changed: true }] }],
  ]);
  await lab.write('Birch', { size: 5 });
  await lab.write('Birch', { size: null });
  assert.equal(lab.ends('sized').length, 2, 'a field that is empty now has changed, too');

  // The owner types what stands there already. It is their word now, and nothing has changed for the work.
  const { rev } = await lab.write('Birch', { notes: 'On Tuesday.' });
  await lab.b.route('POST /trackers/{space}/{slug}/records', {
    params: { space: 'personal', slug: 'deals' },
    body: {
      clientOpId: 'op',
      op: { type: 'upsert', recordId: birch, rev, values: { stage: 'meeting' } },
    },
  });
  await rest();
  assert.deepEqual(lab.ends('meets'), [['nothing_to_do']]);

  // Another tracker, and one of the same name in another space.
  await lab.write('Elm', {}, { collection: 'others' });
  await lab.write('Fir', {}, { space: 'work' });
  assert.equal(lab.ends('new').length, 1);
});

test('tracker.check: what nothing could ever start is refused, and a private tracker is not there for a third bot', async (t) => {
  const lab = await dealsLab(t);
  await lab.putBots('ada');
  const refused = (trigger: OfTracker, field: string): void =>
    assert.throws(
      () => lab.propose(watches('odd', trigger)),
      (e: { code?: string; details?: JsonObject }) =>
        e.code === 'invalid_argument' && e.details?.['field'] === field,
      field,
    );
  refused(on('updated', { field: 'color' }), 'trigger.when.field');
  refused(on('updated', { equals: 'lead' }), 'trigger.when.field');
  refused(on('updated', { field: 'stage', equals: 'lost' }), 'trigger.when.equals');
  refused(on('updated', { field: 'size', equals: 'big' }), 'trigger.when.equals');
  const isMissing = (e: { code?: string }): boolean => e.code === 'not_found';
  assert.throws(() => lab.propose(watches('odd', { ...on('created'), collection: 'none' })), isMissing);

  lab.propose(watches('hers', on('created')), { bot: 'ada' });
  await lab.write('Birch');
  const hers = sourceIn(lab, on('created'), 'ada');
  const keys = (await hers.look()).firings.map((f) => f.key);
  assert.deepEqual([keys.length, hers.now(keys).events?.length], [1, 1]);
  file(lab, 'personal', 'deals', `${DEALS}private: true\n`);
  assert.throws(() => lab.propose(watches('hers-too', on('created')), { bot: 'ada' }), isMissing);
  await assert.rejects(hers.look(), isMissing);
  assert.deepEqual(hers.now(keys), { keys: [] }, 'one that had fired hands nothing over any more');
});

test('tracker.labels: a firing has the labels of its change and no value, and the rows bring theirs', async (t) => {
  const lab = await dealsLab(t);
  await lab.write('Ash');
  await lab.write('Birch', { notes: 'They wrote this.' }, { origin: 'untrusted', labels: FROM_MAIL });
  const source = sourceIn(lab, on('created'));
  const { firings } = await source.look();
  assert.deepEqual(
    firings.map(({ labels: l }) => [l.private, l.untrusted, l.spaces, [...l.privateSources].sort()]),
    [
      [true, false, ['personal'], ['tracker:personal/deals']],
      [true, true, ['personal'], ['mail:box', 'tracker:personal/deals']],
    ],
  );
  assert.doesNotMatch(JSON.stringify(firings.map((f) => f.event)), /Birch|wrote/);
  // Ash alone has fired, and the row of the mail is handed over beside it.
  const { labels } = source.now(firings.slice(0, 1).map((f) => f.key));
  assert.deepEqual([labels?.untrusted, labels?.privateSources.includes('mail:box')], [true, true]);
});

test('tracker.current_rows: at most 200 rows and their count, and the one that fired is among them', async (t) => {
  const lab = await dealsLab(t);
  await lab.write('Oldest');
  await lab.b.clock.advance(MINUTE);
  lab.fill(Array.from({ length: 230 }, (_, n) => `Row ${n}`));
  const source = sourceIn(lab, on('created'));
  const { firings } = await source.look();
  assert.equal(firings.length, 2, 'the rows of one change are one firing');
  const keys = firings.map((f) => f.key);
  assert.deepEqual(source.now(keys).eventKeys, keys, 'both changes count even when the rows are capped');
  const [handed] = source.now(keys.slice(0, 1)).events as unknown as Handed[];
  assert.deepEqual([handed?.count, handed?.rows.length], [231, 200]);
  assert.deepEqual([namesIn(handed)[0], namesIn(handed, true)], ['Oldest', ['Oldest']]);
});

test('tracker.group: one change of many rows is one piece of work, in a group as well', async (t) => {
  const lab = await dealsLab(t);
  await lab.make(watches('new', on('created')));
  await lab.make(watches('either', { kind: 'group', any: [on('created'), on('removed')] }));
  const names = Array.from({ length: 45 }, (_, n) => `Row ${n}`);
  lab.fill(names);
  await rest();
  for (const slug of ['new', 'either']) {
    assert.deepEqual(lab.ends(slug), [['nothing_to_do']], slug);
    assert.deepEqual(namesIn(lab.handed(slug)[0]?.[0], true).sort(), [...names].sort(), slug);
  }
  const { id: ash } = await lab.write('Ash');
  lab.remove(ash);
  await lab.pass(2 * MINUTE, MINUTE);
  const [, then = []] = lab.groups('either');
  assert.deepEqual(
    then.map((o) => o.key.replace(/:r:.*/, '')),
    ['m0', 'm1'],
  );
  // Ash was there and is gone, so of the two only that is still true.
  assert.deepEqual(
    lab.handed('either')[1]?.map((e) => [e.op, namesIn(e, true)]),
    [['removed', ['Ash']]],
  );

  // More changes than one look takes: each is there, and once.
  lab.b.tx((x) => {
    for (let n = 0; n < 130; n++) lab.put(x, `Single ${n}`);
  });
  await rest(60);
  const keys = lab.all('new').map((o) => o.key);
  assert.deepEqual([keys.length, new Set(keys).size], [132, 132]);
});

test('tracker.restored: a row that was brought back is there again, and one brought back in time was never gone', async (t) => {
  const lab = await dealsLab(t);
  const { id: birch } = await lab.write('Birch', { stage: 'lead' });
  await lab.make(watches('new', on('created', { field: 'stage', equals: 'lead' })));
  await lab.make(watches('gone', on('removed')));
  const removal = lab.remove(birch);
  await rest();
  assert.deepEqual(lab.ends('gone'), [['nothing_to_do']]);
  const [[gone] = []] = lab.handed('gone');
  assert.deepEqual([gone?.count, gone?.rows[0]?.data['name']], [1, 'Birch']);
  assert.deepEqual(lab.ends('new'), []);

  lab.undo(removal);
  await rest();
  assert.deepEqual([lab.ends('new'), lab.ends('gone').length], [[['nothing_to_do']], 1]);
  assert.deepEqual(namesIn(lab.handed('new')[0]?.[0], true), ['Birch']);

  // Both before anybody has looked.
  lab.undo(lab.remove(birch));
  await rest();
  assert.deepEqual(lab.ends('gone'), [['nothing_to_do'], ['gated_out', 'changed']]);
  assert.deepEqual([lab.ends('new').length, lab.handed('gone').length], [2, 1]);
});

test('tracker.own_changes: what it wrote itself, or another one that it started, does not start it', async (t) => {
  const lab = await dealsLab(t);
  await lab.make(watches('one', on('created'), { prompt: 'Look at the new deal.' }));
  await lab.make(watches('two', on('updated'), { prompt: 'Look at what changed.' }));
  lab.b.worker.usual = (ctx) => {
    const by = { origin: 'agent', runId: ctx.run.id } as const;
    ctx.commit((x) => {
      ctx.takeInputs(x);
      if (ctx.run.automation === 'one') {
        lab.put(x, 'Made by one', {}, by);
        lab.put(x, 'Birch', { stage: 'meeting' }, by);
      } else lab.put(x, 'Made by two', {}, by);
    });
    return { state: 'nothing_to_do' };
  };
  await lab.write('Birch');
  await rest(60);
  assert.deepEqual(lab.ends('two'), [['nothing_to_do']], 'the work of another automation of the same bot');
  assert.deepEqual(lab.ends('one'), [['nothing_to_do'], ['skipped', 'chain'], ['skipped', 'chain']]);
});

test('tracker.delivery: its own next step does not take its words back, and that of somebody else does', async (t) => {
  const lab = await dealsLab(t);
  await lab.write('Birch', { stage: 'lead' });
  await lab.make(watches('meets', toMeeting, { prompt: 'Say what to prepare.' }));
  for (const isOwn of [true, false]) {
    lab.b.worker.usual = async (ctx) => {
      const out = await tells('Bring the figures.')(ctx);
      const by = isOwn ? ({ origin: 'agent', runId: ctx.run.id } as const) : {};
      ctx.commit((x) => void lab.put(x, 'Birch', { stage: 'passed' }, by));
      return out;
    };
    await lab.write('Birch', { stage: 'meeting' });
    await rest();
  }
  assert.deepEqual(lab.ends('meets'), [['done'], ['gated_out', 'changed']]);
});

test('tracker.last_word: what somebody else says after the work has moved the row on takes its words back', async (t) => {
  const lab = await dealsLab(t);
  const { id } = await lab.write('Birch', { stage: 'lead' });
  await lab.make(watches('meets', toMeeting, { prompt: 'Say what to prepare.' }));
  const owner = { origin: 'owner', deviceId: lab.b.phone.deviceId, recordId: id, key: {} } as const;
  /** What happens to the row while the work is on: by the work itself or by the owner. */
  const says = async (...all: ['own' | 'owner', Values][]): Promise<(string | undefined)[] | undefined> => {
    lab.b.worker.usual = async (ctx) => {
      const out = await tells('Bring the figures.')(ctx);
      ctx.commit((x) => {
        for (const [who, values] of all)
          lab.put(x, 'Birch', values, who === 'own' ? { origin: 'agent', runId: ctx.run.id } : owner);
      });
      return out;
    };
    await lab.write('Birch', { stage: 'meeting' });
    await rest();
    return lab.ends('meets').at(-1);
  };
  const isOver = ['gated_out', 'changed'];
  assert.deepEqual(await says(['own', { stage: 'passed' }], ['owner', { stage: 'lead' }]), isOver);
  assert.deepEqual(await says(['owner', { stage: 'passed' }], ['own', { stage: 'lead' }]), isOver);
  // A word on another field says nothing of the meeting.
  assert.deepEqual(await says(['own', { stage: 'passed' }], ['owner', { notes: 'Bring cake.' }]), ['done']);
  assert.equal(lab.ends('meets').length, 3);
});

test('tracker.long_import: rows on both sides of the end of a look are one change, also when it is killed between two', async (t) => {
  t.after(() => watchFaults(null));
  const lab = await dealsLab(t);
  await lab.make(watches('new', on('created')));
  await rest();
  const wanted: string[] = [];
  /** One change, of which a look of 5,000 events reaches the first two rows and not the others. */
  const comes = (): void => {
    const [n, changeId] = [wanted.length, lab.b.port('trackers').newChange()];
    wanted.push(`r:personal/deals/${changeId}/`);
    lab.b.tx((x) => {
      const place = x.prepare("SELECT state FROM watches WHERE automation = 'new'").get([])?.['state'];
      const { seq } = JSON.parse(String(place)) as { seq: number };
      const last = Number(x.prepare('SELECT max(seq) AS seq FROM events').get([])?.['seq']);
      for (let i = last - seq; i < 4998; i++) {
        const recordId = 'rec_01JZ0000000000000000000000';
        const payload = { space: 'personal', collection: 'others', recordId, rev: 1 };
        x.append({ type: 'record.changed', payload });
      }
      for (const row of ['a', 'b', 'c', 'd']) lab.put(x, `Row ${n}${row}`, {}, { changeId });
    });
  };
  comes();
  await rest(60);
  assert.deepEqual(
    lab.all('new').map((o) => o.key),
    wanted,
    'one firing',
  );
  const [[handed] = []] = lab.handed('new');
  assert.deepEqual(namesIn(handed, true).sort(), ['Row 0a', 'Row 0b', 'Row 0c', 'Row 0d']);

  for (const point of watchPoints()) {
    const death = dieAt(lab, 1, (p) => p === point);
    comes();
    await lab.pass(MINUTE).catch(() => undefined);
    assert.equal(death.where(), point);
    watchFaults(null);
    await lab.b.crash();
    await lab.pass(5 * MINUTE, MINUTE);
  }
  const keys = lab.all('new').map((o) => o.key);
  assert.deepEqual(keys.sort(), wanted.sort(), 'each once, whenever it was killed');
});

test('tracker.restart: killed around each look, and paused, every change starts its work once', async (t) => {
  t.after(() => watchFaults(null));
  const lab = await dealsLab(t);
  await lab.make(watches('new', on('created')));
  const changes: string[] = [];
  const comes = (): void => {
    const n = changes.length;
    changes.push(lab.fill([`First ${n}`, `Second ${n}`, `Third ${n}`]));
  };
  for (const point of watchPoints()) {
    const death = dieAt(lab, 1, (p) => p === point);
    comes();
    await lab.pass(MINUTE).catch(() => undefined);
    assert.equal(death.where(), point);
    watchFaults(null);
    await lab.b.crash();
    await lab.pass(5 * MINUTE, MINUTE);
  }
  // Nobody looks while it stands still, and the process that would have remembered is gone.
  const hold = (holds: string): void => {
    lab.b.tx((x) => x.prepare("UPDATE automations SET holds = ? WHERE slug = 'new'").run([holds]));
  };
  hold(JSON.stringify([{ cause: 'owner', since: 1 }]));
  comes();
  await rest();
  await lab.b.crash();
  assert.equal(lab.all('new').length, changes.length - 1);
  hold('[]');
  await lab.b.crash();
  await lab.pass(5 * MINUTE, MINUTE);

  const wanted = changes.map((change) => `r:personal/deals/${change}/`);
  assert.ok(changes.length > 1);
  assert.deepEqual(
    lab
      .all('new')
      .map((o) => o.key)
      .sort(),
    wanted.sort(),
    'none is lost and none doubled',
  );
  assert.deepEqual(
    lab.all('new').filter((o) => !['nothing_to_do', 'coalesced'].includes(o.state)),
    [],
  );
});
