import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { type Cell, HEAD, PLACE, type SheetLab, busy, locked, sheetLab } from './support.ts';
import { PIPELINE } from '../trackers/support/lab.ts';

const FIRMS = ['Alder', 'Birch', 'Cedar', 'Dogwood', 'Elm', 'Fir', 'Gorse', 'Hazel', 'Ivy', 'Juniper'];
/** Ten firms as somebody keeps them. */
const list = (): Cell[][] => [HEAD, ...FIRMS.map((f) => [f, `Someone at ${f}`, 'lead', 'Call'])];
/** The same list with other cells in the lines of some firms. `null`: the line is gone. */
const but = (changes: Record<string, Cell[] | null>, more: Cell[][] = []): Cell[][] => [
  ...list().flatMap((line) => {
    const other = changes[line[0] as string];
    return other === null ? [] : [other ?? line];
  }),
  ...more,
];
const line = (firm: string, stage: Cell, next: Cell = 'Call'): Cell[] => [
  firm,
  `Someone at ${firm}`,
  stage,
  next,
];
const idOf = (x: SheetLab, firm: string): string =>
  x.records().find((r) => r.deletedAt === null && r.data['firm'] === firm)?.id ?? assert.fail(firm);
const linesKnown = (x: SheetLab): unknown[] =>
  x.store.readTx((r) =>
    r
      .prepare('SELECT key, data, record_id, is_own FROM sheet_base WHERE data IS NOT NULL ORDER BY key')
      .all()
      .map((row) => ({ ...row })),
  );
const state = (x: SheetLab): unknown[] => [x.link()?.state, x.link()?.why ?? null];
const undoAll = (x: SheetLab, firm: string): Promise<JsonObject> => {
  const id = idOf(x, firm);
  return x.route('POST /records/{id}/undo', { id }, { clientOpId: 'op', rev: x.row(id).rev, all: true });
};

test('step.said_once: the words of the owner make the link, and pasted ones do not', async (t) => {
  const x = await sheetLab(t);
  x.sheet.write(list());
  await x.tell(x.talk, 'Put this list into the pipeline.');
  assert.equal(await x.refused(x.talk, 'link', { collection: 'pipeline' }), 'policy_blocked: not_said');
  await x.use(x.talk, 'fill', { collection: 'pipeline', source: PLACE.relPath });
  assert.equal(x.link()?.state, 'known');
  await x.steps(but({ Alder: line('Alder', 'meeting', 'Visit') }));
  assert.equal(x.now()['Alder']?.['next_step'], 'Call', 'nobody has asked for more than the list');

  await x.tell(x.talk, [
    { type: 'text', text: 'What does this say?', inputKind: 'typed' },
    { type: 'text', text: 'Keep the pipeline in step with the sheet.', inputKind: 'pasted' },
  ]);
  const pasted = { collection: 'pipeline', said: 'Keep the pipeline in step with the sheet.' };
  assert.equal(await x.asks(x.talk, 'link', pasted), 'Shall I keep Pipeline in step with pipeline.csv?');
  assert.equal(x.link()?.state, 'known');
  x.replies('No');
  assert.equal((await x.use(x.talk, 'link', pasted)).value['status'], 'cancelled');
  assert.equal(x.link()?.state, 'known');
  await x.tell(x.talk, 'Keep the pipeline in step with it.');
  const { value } = await x.use(x.talk, 'link', {
    collection: 'pipeline',
    said: 'Keep the pipeline in step with it.',
  });
  assert.equal(value['says'], 'Pipeline now follows pipeline.csv. The sheet wins.');
  const [told] = x.notices('sheet_follows');
  assert.deepEqual([told?.text, told?.actions], [value['says'], ['undo', 'ack']]);
  await x.use(x.talk, 'link', { collection: 'pipeline', said: 'Keep the pipeline in step with it.' });
  assert.equal(x.notices('sheet_follows').length, 1, 'said twice it is one link');
  // What was changed in the file between the list and the link is not lost.
  await x.look();
  assert.equal(x.now()['Alder']?.['stage'], 'meeting');
  const { value: seen } = await x.use(x.talk, 'list', {});
  assert.deepEqual((seen['trackers'] as JsonObject[])[0]?.['follows'], { file: 'pipeline.csv', state: 'on' });

  await x.taps(told?.id ?? '', 'undo');
  assert.equal(x.link()?.state, 'known');
  await x.steps(list());
  assert.equal(x.now()['Alder']?.['stage'], 'meeting', 'the rows stay, and nothing follows any more');
});

test('step.said_once: the button under the answer of a list makes the same link', async (t) => {
  const x = await sheetLab(t, PIPELINE.replace('protected: [stage, notes]\n', ''));
  x.sheet.write(list());
  await x.tell(x.talk, 'Put this list into the pipeline.');
  await x.use(x.talk, 'fill', { collection: 'pipeline', source: PLACE.relPath });
  const [filled] = x.notices('tracker_filled');
  assert.deepEqual(filled?.actions, ['undo', 'follow', 'ack']);
  await x.taps(filled.id, 'follow');
  assert.equal(x.link()?.state, 'on');
  assert.deepEqual(x.notices('tracker_filled')[0]?.actions, ['undo', 'ack'], 'the list can still be undone');
  await x.steps(but({ Birch: line('Birch', 'passed') }));
  assert.equal(x.now()['Birch']?.['stage'], 'passed');
  // Without the list there is nothing to be kept in step.
  await x.taps(filled.id, 'undo');
  assert.equal(x.link(), null);
  assert.deepEqual(linesKnown(x), []);
});

test('step.said_once: a file from elsewhere is not followed, and the answer says what to do', async (t) => {
  const x = await sheetLab(t);
  const isRefused = async (says: string): Promise<void> => {
    x.sheet.write([...x.sheet.lines, [says, 'Someone', 'lead', null]]);
    await x.tell(x.talk, 'Put this into the pipeline and keep it in step.');
    await x.use(x.talk, 'fill', { collection: 'pipeline', source: PLACE.relPath });
    assert.deepEqual(x.notices('tracker_filled').at(-1)?.actions, ['undo', 'ack'], says);
    assert.equal(
      await x.refused(x.talk, 'link', {
        collection: 'pipeline',
        said: 'Put this into the pipeline and keep it in step.',
      }),
      'invalid_argument: source',
      says,
    );
    assert.equal(x.link(), null, says);
  };
  x.sheet.lines = [HEAD];
  x.sheet.place = null;
  await isRefused('One that was sent');
  x.sheet.place = PLACE;
  const { ownFiles, ...outside } = x.sheet.labels;
  assert.equal(ownFiles, true);
  x.sheet.labels = outside;
  await isRefused('One that came from the web');
});

test('step.no_model: 50 steps ask no model, and a file that nobody changed is not read', async (t) => {
  const x = await sheetLab(t);
  await x.followed(list());
  const asked = x.asked.length;
  for (let i = 1; i <= 50; i++) await x.steps(but({ Cedar: line('Cedar', 'lead', `Call ${i}`) }));
  assert.equal(x.now()['Cedar']?.['next_step'], 'Call 50');
  assert.equal(x.asked.length, asked);
  const { reads } = x.sheet;
  for (let i = 0; i < 5; i++) await x.look();
  assert.equal(x.sheet.reads, reads);

  // It is read once more while an app writes it, and then left until it changes.
  x.sheet.fault = busy();
  await x.steps(but({ Cedar: line('Cedar', 'lead', 'Half') }));
  for (let i = 0; i < 5; i++) await x.look();
  assert.equal(x.sheet.reads, reads + 2);
  assert.deepEqual([state(x), x.notices('sheet_held')], [['on', null], []]);
  x.sheet.fault = null;
  await x.steps(but({ Cedar: line('Cedar', 'lead', 'Whole') }));
  assert.equal(x.now()['Cedar']?.['next_step'], 'Whole');
});

test('step.whose_value: the first look fills what the list had to leave empty, and nothing that was emptied here', async (t) => {
  const x = await sheetLab(t);
  x.sheet.write(list());
  await x.tell(x.talk, 'Put this list into the pipeline and keep it in step.');
  await x.use(x.talk, 'fill', { collection: 'pipeline', source: PLACE.relPath });
  assert.equal(
    x.now()['Alder']?.['stage'],
    undefined,
    'a list fills no protected field from a file in a folder',
  );
  await x.hand('Birch', { stage: 'passed', next_step: null });
  await x.use(x.talk, 'link', {
    collection: 'pipeline',
    said: 'Put this list into the pipeline and keep it in step.',
  });
  await x.look();
  const { Alder, Birch } = x.now();
  assert.deepEqual(
    [Alder?.['stage'], Birch?.['stage'], Birch?.['next_step'], x.link()?.last?.changed],
    ['lead', 'passed', undefined, 9],
  );
  assert.deepEqual(x.notices('sheet_step'), []);
  // No row is as the list left it, so its Undo could do nothing.
  assert.deepEqual(x.notices('tracker_filled')[0]?.actions, ['follow', 'ack']);
});

test('step.whose_value: a value of the sheet is the owner’s, names its line, and waits for no card', async (t) => {
  const x = await sheetLab(t);
  await x.followed(list());
  // `stage` is protected, and written all the same: the sheet is the list of the owner.
  await x.steps(but({ Elm: line('Elm', 'diligence', 'Send the deck') }));
  const id = idOf(x, 'Elm');
  const last = x.revisions(id).at(-1);
  assert.deepEqual(last?.after, { stage: 'diligence', next_step: 'Send the deck' });
  assert.equal(last.origin, 'owner');
  assert.deepEqual(
    last.evidence.map((e) => [e.kind, e.ref, e.field ?? null]),
    [
      ['file', `${x.sheet.tag}:6`, null],
      ['file', `${x.sheet.tag}:6`, 'stage'],
    ],
  );
  assert.deepEqual([x.proposals(), last.labels.untrusted], [[], true]);
  const { revisions } = (await x.history(id)) as {
    revisions: { by: string; evidence: { says: string }[] }[];
  };
  assert.equal(revisions[0]?.by, 'Your sheet');
  assert.match(revisions[0].evidence[0]?.says ?? '', /row 6$/);
  // A bot reads it as what it is: words out of a file.
  assert.equal((await x.use(x.talk, 'query', { collection: 'pipeline' })).labels?.untrusted, true);
});

test('step.rows: lines that come and go, and rows that somebody else wrote in', async (t) => {
  const x = await sheetLab(t);
  await x.followed(list());
  await x.steps(but({}, [line('Kapok', 'lead')]));
  assert.equal(Object.keys(x.now()).length, 11);
  assert.equal(x.link()?.last?.added, 1);
  // Its line goes, and so does the row: nobody but the sheet has written in it.
  await x.steps(list());
  assert.equal(x.now()['Kapok'], undefined);

  await x.hand('Fir', { notes: 'Met at the fair' });
  await x.steps(but({ Fir: null }));
  assert.equal(x.now()['Fir']?.['notes'], 'Met at the fair', 'a row with words of the owner stays');

  // Removed here, it comes back when its line changes and not before.
  const gone = idOf(x, 'Gorse');
  await x.edit({ type: 'remove', recordId: gone, rev: x.row(gone).rev });
  await x.steps(but({ Fir: null, Hazel: line('Hazel', 'meeting') }));
  assert.deepEqual([x.now()['Hazel']?.['stage'], x.now()['Gorse']], ['meeting', undefined]);
  await x.steps(but({ Fir: null, Gorse: line('Gorse', 'contacted') }));
  assert.equal(x.now()['Gorse']?.['stage'], 'contacted');
  // What stands there without a line of its own was never the business of the sheet.
  await x.edit({ type: 'upsert', values: { firm: 'Larch', contact: 'Someone else' } });
  await x.steps(but({ Fir: null }));
  assert.ok(x.now()['Larch']);
});

test('step.keys: a name that is edited is a line gone and a new one, and two lines of one name change nothing', async (t) => {
  const x = await sheetLab(t);
  await x.followed(list());
  const before = idOf(x, 'Ivy');
  await x.steps(but({ Ivy: line('Ivy & Sons', 'lead') }));
  assert.equal(x.now()['Ivy'], undefined);
  assert.notEqual(idOf(x, 'Ivy & Sons'), before);

  const rows = x.now();
  await x.steps(but({ Alder: line('Birch', 'passed') }));
  assert.deepEqual([x.now(), state(x)], [rows, ['held', 'shape']]);
  assert.match(
    x.notices('sheet_held')[0]?.text ?? '',
    /line 3 has the same name as one above it\. Nothing was changed\.$/,
  );
});

test('step.shape: the owner’s yes to a sheet that is another one now is followed by the step right away', async (t) => {
  const x = await sheetLab(t);
  await x.followed(list());
  await x.steps(list().slice(0, 6));
  await x.taps(x.notices('sheet_held')[0]?.id ?? '', 'use_now');
  await x.look(1_000);
  assert.deepEqual([Object.keys(x.now()).length, state(x)], [5, ['on', null]]);
});

test('step.shape: a sheet that is another one now changes no row, and is asked about once', async (t) => {
  const x = await sheetLab(t);
  await x.followed(list());
  const rows = x.now();
  const odd: [says: string, lines: Cell[][], RegExp][] = [
    [
      'a column with another name',
      [['Company', 'Contact', 'Phase', 'Next step'], ...list().slice(1)],
      /the column "Stage"/,
    ],
    [
      'a key column that is empty',
      list().map((l, i) => (i === 0 ? l : ['', ...l.slice(1)])),
      /firm is empty now/,
    ],
    ['half of its lines', list().slice(0, 6), /5 of 10 lines are not there/],
    ['nothing but names of columns', [HEAD], /10 of 10 lines/],
  ];
  for (const [says, lines, why] of odd) {
    await x.steps(lines);
    await x.look();
    assert.deepEqual([x.now(), state(x)], [rows, ['held', 'shape']], says);
    const [card, ...others] = x.notices('sheet_held');
    assert.match(card?.text ?? '', why, says);
    assert.deepEqual([card?.actions, others], [['use_now', 'unfollow'], []], says);
    // The next version that is one goes in, and the card is not true any more.
    await x.steps(but({ Alder: line('Alder', 'lead', says) }));
    assert.deepEqual([state(x), x.notices('sheet_held')], [['on', null], []], says);
    await x.steps(list());
  }

  await x.steps(list().slice(0, 6));
  await x.taps(x.notices('sheet_held')[0]?.id ?? '', 'use_now');
  await x.look();
  assert.deepEqual(Object.keys(x.now()), FIRMS.slice(0, 5));
  const [step] = x.notices('sheet_step');
  assert.equal(step?.text, 'Pipeline is as pipeline.csv has it now: 5 removed.');
  await x.taps(step.id, 'undo');
  assert.deepEqual(x.now(), rows);
  assert.deepEqual(state(x), ['held', 'undone']);
});

test('step.undo: the last step goes back with what was known of the sheet, and the same file is not taken again', async (t) => {
  const x = await sheetLab(t);
  await x.followed(list());
  await x.steps(but({ Alder: line('Alder', 'contacted') }));
  const second = { Alder: line('Alder', 'meeting'), Birch: line('Birch', 'contacted') };
  await x.steps(but(second));
  const [rows, known] = [x.now(), linesKnown(x)];
  const third = { ...second, Alder: line('Alder', 'passed'), Cedar: null, Elm: line('Elm', 'committed') };
  await x.steps(but(third, [line('Kapok', 'lead')]));
  assert.deepEqual([x.now()['Alder']?.['stage'], x.now()['Cedar']], ['passed', undefined]);

  // Nothing was said of these steps, so the way back is the history of one of the rows.
  assert.deepEqual(x.notices('sheet_step'), []);
  const { revisions } = (await x.history(idOf(x, 'Alder'))) as { revisions: { together?: number }[] };
  assert.deepEqual([revisions[0]?.together, revisions[1]?.together], [4, undefined]);
  await undoAll(x, 'Alder');
  assert.deepEqual([x.now(), linesKnown(x), state(x)], [rows, known, ['held', 'undone']]);
  for (let i = 0; i < 3; i++) await x.look();
  // Written once more as it was, it is the same version.
  await x.steps(but(third, [line('Kapok', 'lead')]));
  assert.deepEqual([x.now(), state(x)], [rows, ['held', 'undone']]);

  await x.steps(but({ ...second, Elm: line('Elm', 'meeting') }));
  assert.deepEqual(
    [x.now()['Elm']?.['stage'], x.now()['Alder']?.['stage'], state(x)],
    ['meeting', 'meeting', ['on', null]],
  );
  assert.ok(x.now()['Cedar']);
});

test('step.undo: a row that the Undo leaves alone keeps what is known of its line', async (t) => {
  const x = await sheetLab(t);
  await x.followed(list());
  // Birch says so here already, so the step has nothing to write into it, and Cedar is changed again after the step.
  await x.hand('Birch', { stage: 'meeting' });
  const stepped = {
    ...{ Alder: line('Alder', 'contacted'), Birch: line('Birch', 'meeting') },
    Cedar: line('Cedar', 'contacted'),
  };
  await x.steps(but(stepped));
  await x.hand('Cedar', { next_step: 'Write' });
  const answer = await undoAll(x, 'Alder');
  assert.deepEqual([answer['change'], answer['left']], ['changed', 1]);
  const at = (firm: string): unknown[] => [x.now()[firm]?.['stage'], x.now()[firm]?.['next_step']];
  assert.deepEqual(
    [at('Alder'), at('Birch'), at('Cedar')],
    [
      ['lead', 'Call'],
      ['meeting', 'Call'],
      ['contacted', 'Write'],
    ],
  );

  // The next version says nothing new of Birch and Cedar, so what the owner has put there stays.
  await x.hand('Birch', { stage: 'passed' });
  await x.steps(but({ ...stepped, Elm: line('Elm', 'meeting') }));
  assert.deepEqual(
    [at('Elm'), at('Birch'), at('Cedar')],
    [
      ['meeting', 'Call'],
      ['passed', 'Call'],
      ['contacted', 'Write'],
    ],
  );
  assert.deepEqual(x.notices('sheet_step'), []);
});

test('step.undo: the notice says what could not be taken back', async (t) => {
  const x = await sheetLab(t);
  await x.followed(list());
  await x.hand('Alder', { next_step: 'Write' });
  await x.steps(but({ Alder: line('Alder', 'lead', 'Visit'), Birch: line('Birch', 'meeting') }));
  const [told] = x.notices('sheet_step');
  assert.ok(told);
  await x.hand('Birch', { next_step: 'Wait' });
  await x.taps(told.id, 'undo');
  const card = x.store.readTx((r) =>
    r.prepare("SELECT state, body ->> '$.text' AS text FROM cards WHERE id = ?").get([told.id]),
  );
  assert.deepEqual(
    { ...card },
    { state: 'resolved', text: `${told.text} One row was changed since and stays as it is.` },
  );
  assert.deepEqual([x.now()['Alder']?.['next_step'], x.now()['Birch']?.['stage']], ['Write', 'meeting']);
});

test('step.quiet: a step speaks once when it replaced what was changed here, and else never', async (t) => {
  const x = await sheetLab(t);
  await x.followed(list());
  for (let i = 1; i <= 20; i++) await x.steps(but({ Alder: line('Alder', 'lead', `Call ${i}`) }));
  assert.deepEqual([x.notices('sheet_step'), x.notices('sheet_held')], [[], []]);

  await x.hand('Alder', { next_step: 'Write' });
  await x.hand('Birch', { stage: 'passed', next_step: 'Wait' });
  await x.steps(but({ Alder: line('Alder', 'lead', 'Visit'), Birch: line('Birch', 'meeting', 'Visit') }));
  const [told, ...others] = x.notices('sheet_step');
  assert.deepEqual(
    [told?.text, told?.actions, others],
    ['3 changes made in Pipeline were replaced by pipeline.csv.', ['undo', 'ack'], []],
  );
  await x.taps(told?.id ?? '', 'undo');
  assert.deepEqual(
    [x.now()['Alder']?.['next_step'], x.now()['Birch']?.['stage'], x.now()['Birch']?.['next_step']],
    ['Write', 'passed', 'Wait'],
  );
});

test('step.ended: the words of the owner end it and the rows stay', async (t) => {
  const x = await sheetLab(t);
  await x.followed(list());
  const rows = x.now();
  await x.tell(x.talk, 'Stop following the sheet.');
  await x.use(x.talk, 'unlink', { collection: 'pipeline' });
  await x.steps(but({ Alder: line('Alder', 'passed') }));
  assert.deepEqual([x.now(), linesKnown(x), x.link()?.state], [rows, [], 'known']);
  assert.equal(await x.refused(x.talk, 'unlink', { collection: 'pipeline' }), 'conflict: not_followed');
  // Said again it goes on, and what the sheet has changed meanwhile comes in.
  await x.tell(x.talk, 'Follow it again.');
  await x.use(x.talk, 'link', { collection: 'pipeline', said: 'Follow it again' });
  await x.look();
  assert.equal(x.now()['Alder']?.['stage'], 'passed');
});

test('step.ended: a file that is gone, cannot be read or came from outside is told once, and goes on when it is right', async (t) => {
  const x = await sheetLab(t);
  await x.followed(list());
  const rows = x.now();
  const isHeld = async (why: string, says: RegExp): Promise<void> => {
    for (let i = 0; i < 4; i++) await x.look();
    assert.deepEqual([x.now(), state(x)], [rows, ['held', why]]);
    const all = x.notices('sheet_held');
    assert.equal(all.length, 1, why);
    assert.match(all[0]?.text ?? '', says);
    assert.deepEqual(all[0]?.actions, ['unfollow', 'ack']);
  };
  const goesOn = async (stage: string): Promise<void> => {
    await x.steps(but({ Alder: line('Alder', stage) }));
    assert.deepEqual([state(x), x.notices('sheet_held')], [['on', null], []]);
    assert.equal(x.now()['Alder']?.['stage'], stage);
    await x.steps(list());
  };

  // A disk that was taken out is no reason to say anything, and neither is a file that is being put in its place.
  x.sheet.gone = 'away';
  for (let i = 0; i < 4; i++) await x.look();
  x.sheet.gone = 'gone';
  await x.look();
  x.sheet.gone = null;
  await x.look();
  assert.deepEqual([state(x), x.notices('sheet_held')], [['on', null], []]);

  x.sheet.gone = 'gone';
  await isHeld('gone', /the file is not there any more/i);
  x.sheet.gone = null;
  await x.look();
  assert.deepEqual([state(x), x.notices('sheet_held')], [['on', null], []], 'it is back as it was');

  x.sheet.fault = locked();
  x.sheet.write(but({ Alder: line('Alder', 'passed') }));
  await isHeld('unreadable', /the file has a password/);
  x.sheet.fault = null;
  await goesOn('contacted');

  const own = x.sheet.labels;
  const { ownFiles, ...outside } = own;
  assert.equal(ownFiles, true);
  x.sheet.labels = outside;
  x.sheet.write(but({ Alder: line('Alder', 'passed') }));
  await isHeld('outside', /from outside/);
  x.sheet.labels = own;
  await goesOn('meeting');

  x.sheet.gone = 'closed';
  await isHeld('gone', /its folder is closed/);
  await x.taps(x.notices('sheet_held')[0]?.id ?? '', 'unfollow');
  assert.deepEqual([x.link()?.state, x.now()], ['known', rows]);
});

test('step.quiet: an hour in which nobody touches the file reads nothing and changes nothing', async (t) => {
  const x = await sheetLab(t);
  await x.followed(list());
  const { reads } = x.sheet;
  const all = (): unknown[] => [x.link(), linesKnown(x), x.count('SELECT count(*) FROM record_history')];
  const before = all();
  for (let i = 0; i < 60; i++) await x.look();
  assert.deepEqual([x.sheet.reads, all()], [reads, before]);
});
