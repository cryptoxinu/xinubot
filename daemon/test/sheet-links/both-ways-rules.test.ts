import assert from 'node:assert/strict';
import { test } from 'node:test';
import { XinuError } from '../../src/errors.ts';
import type { Follower } from '../../src/sheet-links/follow.ts';
import { cellsFor, differencesOf } from '../../src/sheet-links/out.ts';
import { findCollection } from '../../src/trackers/rows.ts';
import type { Values } from '../../src/trackers/types.ts';
import { signed } from '../support/engine-start.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { PIPELINE, shippedTracker } from '../trackers/support/lab.ts';
import { FILE, TURN, onlineSheetLab } from './online-lab.ts';
import { type Cell, HEAD, PLACE, type SheetLab, sheetLab, tableOf } from './support.ts';

const FIRMS = ['Alder', 'Birch', 'Cedar', 'Dogwood', 'Elm', 'Fir'];
const list = (...changes: Cell[][]): Cell[][] => [
  HEAD,
  ...FIRMS.map((f) => changes.find(([name]) => name === f) ?? [f, `Someone at ${f}`, 'lead', 'Call']),
];
const HOUR = 60 * 60_000;
const asks = async (x: SheetLab, words: string): Promise<void> => {
  await x.tell(x.talk, words);
  await x.use(x.talk, 'link', { collection: 'pipeline' });
};
/** What would go into the sheet, and what is different and stays: each by its row and its field. */
const differences = (x: SheetLab): { outs: string[]; old: string[] } =>
  x.store.readTx((r) => {
    const [c, link] = [findCollection(r, 'work', 'pipeline'), x.link()];
    if (c === null || link === null) return assert.fail('nothing is followed');
    const { outs, old } = differencesOf(r, c, link);
    const names = (all: typeof outs): string[] =>
      all.map((o) => `${String(x.row(o.recordId).data['firm'])}.${o.field}`).sort();
    return { outs: names(outs), old: names(old) };
  });
const one = (x: SheetLab, code: string): { id: string; text: string; actions: string[] } => {
  const [card, ...more] = x.notices(code);
  assert.deepEqual(more, [], code);
  return card ?? assert.fail(`no notice ${code}`);
};
/** What somebody outside writes in a row, as a step out of a shared sheet does it: what the owner decides waits for them. */
const others = (x: SheetLab, firm: string, values: Values): void => {
  const id = x.records().find((r) => r.data['firm'] === firm)?.id ?? assert.fail(firm);
  x.tx((t) => {
    const c = findCollection(t, 'work', 'pipeline') ?? assert.fail('no tracker');
    const writer = x.port('trackers').sheet.ofOthers();
    const labels = { ...NO_LABELS, private: true, untrusted: true, spaces: ['work'] };
    const from = { kind: 'text', ref: 'said', digest: '', observedAt: x.clock.now() } as const;
    writer.write(t, {
      ...{ space: 'work', collection: 'pipeline', recordId: id, key: {}, values, labels },
      evidence: [from, ...Object.keys(values).map((field) => ({ ...from, field }))],
    });
    writer.ask(t, c);
  });
};

test('both.begin: what is different when both ways begin stays on both sides, and only the owner puts it into the sheet', async (t) => {
  const x = await sheetLab(t);
  await x.followed(list());
  await x.hand('Alder', { next_step: 'Write' });
  await x.hand('Cedar', { next_step: null });
  // One way, the owner has gone on in the sheet, which has the newer word on Birch.
  await x.hand('Birch', { next_step: 'An old plan' });
  await x.steps(list(['Birch', 'Someone at Birch', 'lead', 'The newer plan']));
  await asks(x, 'Both ways, please.');
  const old = ['Alder.next_step', 'Cedar.next_step'];
  assert.deepEqual(differences(x), { outs: [], old });

  await x.look();
  const card = one(x, 'sheet_stays');
  assert.deepEqual(card.actions, ['other', 'ack']);
  assert.match(
    card.text,
    /D2 held “Call” before both went into each other.*Alder.*“Write”.*stays in the tracker/,
  );
  assert.match(card.text, /D4 held “Call” before both went into each other.*Cedar.*is empty stays/);
  assert.equal(x.link()?.wrote, null, 'nothing was written');
  await x.look();
  await x.crash();
  await x.look();
  assert.equal(one(x, 'sheet_stays').id, card.id, 'it is said once');

  // What is changed from now on goes out, and that alone.
  await x.hand('Dogwood', { next_step: 'Ask' });
  assert.deepEqual(differences(x), { outs: ['Dogwood.next_step'], old });
  await x.hand('Alder', { next_step: 'Write today' });
  assert.deepEqual(differences(x).outs, ['Alder.next_step', 'Dogwood.next_step']);
  await x.taps(card.id, 'other');
  assert.deepEqual(differences(x), {
    outs: ['Alder.next_step', 'Cedar.next_step', 'Dogwood.next_step'],
    old: [],
  });
});

test('both.begin: ended and begun once more, the values of the time between are no edits', async (t) => {
  const x = await sheetLab(t);
  await x.followed(list());
  await asks(x, 'Both ways.');
  await x.tell(x.talk, 'Stop following it.');
  await x.use(x.talk, 'unlink', { collection: 'pipeline' });
  await x.hand('Elm', { next_step: 'Said while nothing was followed' });
  await asks(x, 'Follow it again, both ways.');
  await x.look();
  assert.equal(x.link()?.goes, 'both');
  assert.deepEqual(differences(x).outs, []);
});

test('both.asked: a field with an open question waits for the answer, and the answer goes out', async (t) => {
  const x = await sheetLab(t);
  await x.followed(list());
  await asks(x, 'Both ways.');
  await x.hand('Alder', { stage: 'contacted', next_step: 'Write' });
  assert.deepEqual(differences(x).outs, ['Alder.next_step', 'Alder.stage']);
  others(x, 'Alder', { stage: 'passed' });
  const [question, ...more] = x.proposals().filter((p) => p.kind === 'tracker_field');
  assert.deepEqual(more, []);
  assert.deepEqual(differences(x), { outs: ['Alder.next_step'], old: [] });
  await x.reject(question?.id ?? assert.fail('nobody was asked'));
  assert.deepEqual(differences(x).outs, ['Alder.next_step', 'Alder.stage']);
});

const WORDS = 'after Easter, once Dana is back';
/** The list with a day beside each name: words that are none, a day, and nothing. */
const withDays = (due: Cell = WORDS): Cell[][] => [
  [...HEAD, 'Next step due'],
  ...list()
    .slice(1)
    .map((l, i): Cell[] => [...l, i === 0 ? due : i === 1 ? '2027-03-01' : null]),
];
/** What would go into these lines, and what stays. */
const goesInto = (x: SheetLab, lines: Cell[][]) =>
  x.tx((tx) => {
    const [c, link] = [findCollection(tx, 'work', 'pipeline'), x.link()];
    if (c === null || link === null) return assert.fail('nothing is followed');
    const { outs } = differencesOf(tx, c, link);
    const { cells, stays, left } = cellsFor(tx, c, link, { table: tableOf(lines), outs });
    return { cells: cells.map((o) => o.ref), stays: stays.map((s) => [s.ref, s.why, s.shown]), left };
  });

test('both.their_words: a cell with words that are no value of its field is written over by nobody but the owner', async (t) => {
  const x = await sheetLab(t);
  await x.followed(withDays());
  await asks(x, 'Both ways.');
  for (const firm of ['Alder', 'Birch', 'Cedar']) await x.hand(firm, { next_step_due: '2027-04-12' });
  // The one that held a day still does, and the empty one is empty.
  assert.deepEqual(goesInto(x, withDays()), {
    ...{ cells: ['E3', 'E4'], stays: [['E2', 'words', WORDS]], left: 1 },
  });
  // Somebody has put words where a day was: they stay, too.
  const later = withDays();
  later[2] = [...(later[2] ?? []).slice(0, 4), 'ask Ben first'];
  assert.deepEqual(goesInto(x, later).cells, ['E4']);
  assert.deepEqual(
    goesInto(x, later).stays.map(([ref]) => ref),
    ['E2', 'E3'],
  );
});

test('both.after_all: the yes of the owner is to the words that the card names, in whatever version they stand', async (t) => {
  const x = await sheetLab(t);
  await x.followed(withDays());
  await asks(x, 'Both ways.');
  await x.hand('Alder', { next_step_due: '2027-04-12' });
  await x.look();
  assert.deepEqual(goesInto(x, withDays()).cells, []);
  await x.taps(one(x, 'sheet_stays').id, 'other');
  assert.deepEqual(goesInto(x, withDays()), { cells: ['E2'], stays: [], left: 0 });
  // Another cell was changed since, by the bot or by hand.
  const later = withDays();
  later[4] = ['Dogwood', 'Someone at Dogwood', 'lead', 'Ask', null];
  await x.steps(later);
  assert.deepEqual(goesInto(x, later).cells, ['E2']);
  // Other words were never spoken of.
  assert.deepEqual(goesInto(x, withDays('not before May')).cells, []);
});

test('sheet.gone: a line of a booking that is gone from the sheet removes nothing, holds nothing up, and asks once', async (t) => {
  const x = await sheetLab(t);
  x.put(shippedTracker('work', 'trips'));
  const TRIPS: Cell[] = ['Provider', 'Reference', 'Service', 'Trip', 'Hours'];
  const trip = (n: number, hours: Cell = null): Cell[] => [
    'Acorn Air',
    `ABC12${n}`,
    `AC ${n}`,
    'Lisbon',
    hours,
  ];
  // So many that a few less are still the same sheet.
  const others = [5, 6, 7, 8, 9].flatMap((n) => [trip(n), trip(n + 10)]);
  const lines = (...all: Cell[][]): Cell[][] => [TRIPS, ...all, ...others];
  x.sheet.write(lines(trip(1), trip(2), trip(3), trip(4)));
  await x.tell(x.talk, 'Put this list into my trips and keep it in step.');
  await x.use(x.talk, 'fill', { collection: 'trips', source: PLACE.relPath });
  await x.use(x.talk, 'link', { collection: 'trips' });
  await x.look();
  const there = (): string[] =>
    x
      .records('trips')
      .filter((r) => r.deletedAt === null)
      .map((r) => String(r.data['service']))
      .filter((service) => /^AC [1-4]$/.test(service))
      .sort();
  assert.deepEqual(there(), ['AC 1', 'AC 2', 'AC 3', 'AC 4']);

  await x.steps(lines(trip(1, '9 to 5'), trip(4)));
  const hours = (): unknown => x.records('trips').find((r) => r.data['service'] === 'AC 1')?.data['hours'];
  assert.equal(hours(), '9 to 5', 'all else of the step goes in');
  assert.deepEqual(there(), ['AC 1', 'AC 2', 'AC 3', 'AC 4']);
  const card = one(x, 'sheet_gone');
  assert.match(card.text, /^2 rows of Trips are not in pipeline\.csv any more: .*AC 2.*AC 3/);
  assert.deepEqual(card.actions, ['other', 'keep']);
  await x.steps(lines(trip(1, '8 to 4'), trip(4)));
  assert.equal(hours(), '8 to 4');
  assert.equal(one(x, 'sheet_gone').id, card.id, 'the same rows are asked about once');

  // One of them has its line again, so only the other goes, by the tap of the owner alone.
  await x.steps(lines(trip(1, '8 to 4'), trip(2), trip(4)));
  const now = one(x, 'sheet_gone');
  assert.match(now.text, /^1 row of Trips is not in/);
  await x.taps(now.id, 'other');
  assert.deepEqual(there(), ['AC 1', 'AC 2', 'AC 4']);
  assert.deepEqual(x.notices('sheet_gone'), []);
  await x.taps(one(x, 'sheet_step').id, 'undo');
  assert.deepEqual(there(), ['AC 1', 'AC 2', 'AC 3', 'AC 4'], 'Undo brings it back');
});

test('sheet.failed: a step that fails three times for one reason says so once, and goes on when it can', async (t) => {
  const x = await sheetLab(t);
  await x.followed(list());
  const read = x.sheet.read.bind(x.sheet);
  x.sheet.read = () => {
    throw new XinuError('timeout', 'the disk gives no answer');
  };
  const steps = (lines?: Cell[][]): Promise<void> => {
    if (lines !== undefined) x.sheet.write(lines);
    return x.look(HOUR);
  };
  await assert.rejects(steps(list(['Alder', 'Someone at Alder', 'lead', 'Write'])), /no answer/);
  await assert.rejects(steps(), /no answer/);
  assert.deepEqual([x.link()?.state, x.notices('sheet_held')], ['on', []], 'twice is no news');
  await steps();
  assert.deepEqual([x.link()?.state, x.link()?.why], ['held', 'failed']);
  const card = one(x, 'sheet_held');
  assert.match(card.text, /Its last step failed three times in a row: the disk gives no answer/);
  await x.crash();
  for (const _ of [1, 2]) await steps();
  assert.deepEqual([x.link()?.why, one(x, 'sheet_held').id], ['failed', card.id], 'it is said once');

  x.sheet.read = read;
  await steps();
  assert.deepEqual([x.link()?.state, x.link()?.why, x.notices('sheet_held')], ['on', null, []]);
  assert.equal(x.now()['Alder']?.['next_step'], 'Write');
});

test('sheet.stopped: a signature for one tracker begins no other one that the owner has stopped', async (t) => {
  const x = await onlineSheetLab(t);
  x.tracker('friends', PIPELINE);
  x.types(list());
  x.online.file.others = [{ role: 'writer', kind: 'user', email: 'dana@example.com' }];
  const source = { fileId: FILE, account: x.account };
  const states = (): unknown[] =>
    x.store.readTx((r) =>
      r
        .prepare('SELECT collection, state FROM sheet_links ORDER BY collection')
        .all()
        .map((l) => `${String(l['collection'])} ${String(l['state'])}`),
    );
  const asked = (): { key: string; value: string[] } => {
    const { id } = x.proposals().at(-1) ?? assert.fail('nobody was asked');
    const row = x.store.readTx((r) => r.prepare('SELECT source FROM proposals WHERE id = ?').get([id]));
    const { items } = JSON.parse(String(row?.['source'])) as { items: { key: string; value: string[] }[] };
    return items[0] ?? assert.fail('it asks for nothing');
  };
  /** The owner signs for the people that the last card names. */
  const signs = (): void =>
    x.tx((tx) => {
      const { key, value } = asked();
      signed(tx, { kind: 'thing_setting', key, value, at: x.clock.now() });
      (x.port('sheetLinks') as Follower).signed(tx, key);
    });
  await x.tell(x.talk, 'Put this list into both and keep them in step.');
  for (const collection of ['pipeline', 'friends']) await x.use(x.talk, 'fill', { collection, source });
  await x.use(x.talk, 'link', { collection: 'pipeline' });
  signs();
  await x.look(TURN);
  assert.deepEqual(states(), ['friends known', 'pipeline on']);

  await x.tell(x.talk, 'Stop following it with the pipeline.');
  await x.use(x.talk, 'unlink', { collection: 'pipeline' });
  await x.tell(x.talk, 'Keep friends in step with it.');
  await x.use(x.talk, 'link', { collection: 'friends' });
  signs();
  await x.look(TURN);
  assert.deepEqual(states(), ['friends on', 'pipeline known']);
});

test('sheet.account_gone: what was signed for a sheet goes with its account', async (t) => {
  const x = await onlineSheetLab(t);
  await x.goesOnline(list());
  const other = x.connects();
  const key = (account: string): string => `sheet:${account}:${'0'.repeat(64)}`;
  const inForce = (): string[] =>
    x.store.readTx((r) =>
      r
        .prepare("SELECT key FROM policy_items WHERE key LIKE 'sheet:%' AND state = 'in_force' ORDER BY key")
        .all()
        .map((p) => String(p['key'])),
    );
  x.tx((tx) => {
    for (const account of [x.account, other])
      signed(tx, {
        ...{ kind: 'thing_setting', key: key(account), value: ['dana@example.com'], at: x.clock.now() },
      });
  });
  assert.equal(inForce().length, 2);
  x.tx((tx) => {
    tx.prepare("UPDATE accounts SET state = 'removing' WHERE id = ?").run([other]);
    tx.append({ type: 'connection.changed', payload: { accountId: other, rev: 2 } });
  });
  await x.wait(1);
  assert.deepEqual(inForce(), [key(x.account)]);
  // One that went while nobody listened is found at the next start.
  x.tx((tx) => void tx.prepare('DELETE FROM accounts WHERE id = ?').run([x.account]));
  await x.crash();
  await x.wait(1);
  assert.deepEqual(inForce(), []);
});
