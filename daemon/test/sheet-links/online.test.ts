import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { watchFaults } from '../../src/engine/fault.ts';
import { XinuError } from '../../src/errors.ts';
import { sheetKey } from '../../src/policy/sheet-items.ts';
import { linksIn, putLink } from '../../src/sheet-links/link.ts';
import { endLink } from '../../src/sheet-links/purge.ts';
import { signed } from '../support/engine-start.ts';
import type { Answer } from '../support/fixture-web.ts';
import type { Other } from '../support/fake-cloud.ts';
import { FILE, type OnlineSheetLab, type Question, TURN, onlineSheetLab, questionOf } from './online-lab.ts';
import { type Cell, HEAD, told as hears } from './support.ts';

const MINUTE = 60_000;
const FIRMS = ['Alder', 'Birch', 'Cedar', 'Dogwood', 'Elm', 'Fir', 'Gorse', 'Hazel', 'Ivy', 'Juniper'];
const line = (firm: string, stage: string, next = 'Call'): Cell[] => [
  firm,
  `Someone at ${firm}`,
  stage,
  next,
];
const list = (): Cell[][] => [HEAD, ...FIRMS.map((f) => line(f, 'lead'))];
const but = (changes: Record<string, Cell[] | null>, more: Cell[][] = []): Cell[][] => [
  HEAD,
  ...FIRMS.flatMap((f) => {
    const own = changes[f];
    return own === null ? [] : [own ?? line(f, 'lead')];
  }),
  ...more,
];
const state = (x: OnlineSheetLab): unknown[] => [x.link()?.state, x.link()?.why];
const stage = (x: OnlineSheetLab, firm: string): unknown => x.now()[firm]?.['stage'];
/** So many minutes, one look after the other. In which of them the service was asked, and for what. */
async function minutes(x: OnlineSheetLab, n: number): Promise<[minute: number, ...Question[]][]> {
  x.since();
  const out: [number, ...Question[]][] = [];
  for (let i = 1; i <= n; i++) {
    await x.look(MINUTE);
    const asked = x.since();
    if (asked.length > 0) out.push([i, ...asked]);
  }
  return out;
}
const says = (status: number): Answer => ({ status, type: 'application/json', body: '{}' });
const SHARED: Record<string, Other> = {
  'a person': { role: 'writer', kind: 'user', email: 'dana@example.com' },
  'a person who only reads': { role: 'reader', kind: 'user', email: 'dana@example.com' },
  'a group or a whole company': { role: 'writer', kind: 'group' },
  'a link for anyone': { role: 'writer', kind: 'link' },
};
/** Somebody else could open it, wrote these lines, and then nobody else could any more. The owner lets it go on. */
async function wasShared(x: OnlineSheetLab, lines: Cell[][]): Promise<void> {
  x.online.file.others = [SHARED['a person'] ?? assert.fail()];
  await x.turns(lines);
  assert.deepEqual(state(x), ['held', 'shared']);
  x.online.file.others = [];
  await x.taps(x.card('sheet_held').id, 'go_on');
  await x.look();
}

test('step.online: a sheet that nobody else can open is followed as a file is, and its values are the owner’s', async (t) => {
  const x = await onlineSheetLab(t);
  await x.goesOnline(list());
  assert.deepEqual(x.link()?.file, { account: x.account, fileId: FILE, name: 'Pipeline 2026' });
  assert.equal(x.card('sheet_follows').text, 'Pipeline now follows Pipeline 2026. The sheet wins.');
  assert.equal(stage(x, 'Alder'), 'lead', 'the first look fills what the list had to leave empty');
  const { value } = await x.use(x.talk, 'list', {});
  assert.deepEqual((value['trackers'] as JsonObject[])[0]?.['follows'], {
    file: 'Pipeline 2026',
    state: 'on',
  });

  await x.turns(but({ Elm: line('Elm', 'diligence', 'Send the deck'), Fir: null }, [line('Kapok', 'lead')]));
  const { Elm, Fir, Kapok } = x.now();
  assert.deepEqual([Elm?.['stage'], Fir, Kapok?.['stage']], ['diligence', undefined, 'lead']);
  const { added, changed, removed } = x.link()?.last ?? {};
  assert.deepEqual([added, changed, removed], [1, 1, 1]);
  const row = x.records().find((r) => r.data['firm'] === 'Elm') ?? assert.fail();
  const last = x.revisions(row.id).at(-1);
  assert.deepEqual([last?.origin, last?.labels.untrusted], ['owner', true]);
  assert.match(last?.evidence[0]?.ref ?? '', /^[0-9a-f]{64}:6$/, 'each value says from which line it is');
  assert.ok(last?.labels.privateSources?.includes(`${x.account}/${FILE}`), 'and from which account');
  assert.deepEqual(x.proposals(), []);
});

test('step.online: a step that replaced something is taken back, and goes on when the owner says so', async (t) => {
  const x = await onlineSheetLab(t);
  await x.goesOnline(list());
  await x.hand('Birch', { next_step: 'Wait' });
  const rows = x.now();
  await x.turns(but({ Birch: line('Birch', 'meeting', 'Visit'), Cedar: null }));
  const step = x.card('sheet_step');
  assert.equal(step.text, '1 change made in Pipeline was replaced by Pipeline 2026.');
  await x.taps(step.id, 'undo');
  assert.deepEqual([x.now(), state(x)], [rows, ['held', 'undone']]);
  const held = x.card('sheet_held');
  assert.match(held.text, /Its last step was undone\. It is not read again until you press “Go on”\.$/);
  assert.deepEqual(held.actions, ['go_on', 'unfollow']);

  x.since();
  await x.turns(but({ Alder: line('Alder', 'passed') }));
  await x.turns();
  assert.deepEqual([x.since(), x.now()], [[], rows], 'nothing is asked while it is held');
  await x.taps(held.id, 'go_on');
  await x.look();
  assert.deepEqual([stage(x, 'Alder'), state(x), x.notices('sheet_held')], ['passed', ['on', null], []]);
});

test('step.online: a version that was undone is not taken again by “Go on”', async (t) => {
  const x = await onlineSheetLab(t);
  await x.goesOnline(list());
  await x.hand('Birch', { next_step: 'Wait' });
  const rows = x.now();
  await x.turns(but({ Birch: line('Birch', 'meeting', 'Visit') }));
  await x.taps(x.card('sheet_step').id, 'undo');
  await x.taps(x.card('sheet_held').id, 'go_on');
  await x.look();
  await x.turns();
  assert.deepEqual([x.now(), x.link()?.state], [rows, 'on']);
  await x.turns(but({ Birch: line('Birch', 'passed', 'Visit') }));
  assert.equal(stage(x, 'Birch'), 'passed', 'the next one is');
});

test('step.online: a sheet that is another one now changes no row, and is read again only when the owner says so', async (t) => {
  const x = await onlineSheetLab(t);
  await x.goesOnline(list());
  const rows = x.now();
  await x.turns(list().slice(0, 5));
  assert.deepEqual([x.now(), state(x)], [rows, ['held', 'shape']]);
  const held = x.card('sheet_held');
  assert.match(held.text, /6 of 10 lines are not there/);
  assert.deepEqual(held.actions, ['use_now', 'go_on', 'unfollow']);
  assert.deepEqual(await minutes(x, 30), []);
  // It is what it was: "Go on" looks at it, and it says so once more.
  await x.taps(held.id, 'go_on');
  await x.look();
  assert.deepEqual([x.now(), state(x)], [rows, ['held', 'shape']]);
  await x.taps(x.card('sheet_held').id, 'use_now');
  await x.look();
  assert.deepEqual([Object.keys(x.now()), state(x)], [FIRMS.slice(0, 4), ['on', null]]);
  assert.equal(x.card('sheet_step').text, 'Pipeline is as Pipeline 2026 has it now: 6 removed.');
});

test('step.online: a file that lies at the service is followed too', async (t) => {
  const x = await onlineSheetLab(t);
  const csv = (lines: Cell[][]): string => lines.map((l) => `${l.join(',')}\n`).join('');
  const f = x.drive.add({ id: 'a-file-there', name: 'firms.csv', type: 'text/csv' });
  x.drive.change(f, csv(list()));
  await x.tell(x.talk, 'Put this list into the pipeline and keep it in step.');
  // By its address, as the owner copies it out of the browser.
  const source = 'https://drive.google.com/file/d/a-file-there/view';
  await x.use(x.talk, 'fill', { collection: 'pipeline', source });
  await x.use(x.talk, 'link', {
    collection: 'pipeline',
    said: 'Put this list into the pipeline and keep it in step.',
  });
  await x.look();
  x.drive.change(f, csv(but({ Alder: line('Alder', 'passed') })));
  x.since();
  await x.turns();
  assert.deepEqual(
    [stage(x, 'Alder'), x.link()?.file],
    ['passed', { account: x.account, fileId: 'a-file-there', name: 'firms.csv' }],
  );
  assert.equal(x.since().filter((q) => q === 'bytes').length, 1);
});

test('step.online: it is asked once in five minutes whether it is another one, and nothing is read without a change', async (t) => {
  const x = await onlineSheetLab(t);
  await x.goesOnline(list());
  const all = (): unknown[] => [
    x.link(),
    x.now(),
    x.store.readTx((r) => r.prepare('SELECT * FROM sheet_base ORDER BY key').all()),
    x.count('SELECT count(*) FROM record_history'),
  ];
  const before = all();
  const asked = await minutes(x, 60);
  assert.deepEqual(
    asked.map(([, ...what]) => what),
    Array.from({ length: 12 }, () => ['facts']),
  );
  assert.deepEqual(
    asked.map(([at], i) => at - (asked[i - 1]?.[0] ?? at - 5)),
    Array.from({ length: 12 }, () => 5),
  );
  assert.deepEqual(all(), before);

  // A second tracker with the same sheet asks nothing of its own.
  x.tracker('leads');
  await x.tell(x.talk, 'Put it into the leads as well, and keep them in step.');
  await x.use(x.talk, 'fill', { collection: 'leads', source: { fileId: FILE, account: x.account } });
  await x.use(x.talk, 'link', {
    collection: 'leads',
    said: 'Put it into the leads as well, and keep them in step.',
  });
  await x.look();
  assert.deepEqual(
    x.store.readTx((r) => linksIn(r, 'on')).map((l) => l.collection),
    ['leads', 'pipeline'],
  );
  assert.deepEqual(
    (await minutes(x, 60)).map(([, ...what]) => what),
    Array.from({ length: 12 }, () => ['facts']),
  );
  await x.turns(but({ Alder: line('Alder', 'passed') }));
  assert.deepEqual(
    ['pipeline', 'leads'].map((c) => x.records(c).find((r) => r.data['firm'] === 'Alder')?.data['stage']),
    ['passed', 'passed'],
  );
});

test('step.online: after a start of the daemon not all sheets ask in the same second', async (t) => {
  const x = await onlineSheetLab(t);
  await x.goesOnline(list());
  const other = x.sheets.add({ id: 'another-list', name: 'Another list' });
  x.types(list(), other);
  x.tracker('leads');
  await x.tell(x.talk, 'Put the other list into the leads, and keep them in step.');
  await x.use(x.talk, 'fill', {
    collection: 'leads',
    source: { fileId: 'another-list', account: x.account },
  });
  await x.use(x.talk, 'link', {
    collection: 'leads',
    said: 'Put the other list into the leads, and keep them in step.',
  });
  await x.look();
  await x.look(TURN);
  await x.crash();
  const from = x.web.asked.length;
  const first = new Map<string, number>();
  for (let second = 0; second < 300; second += 10) {
    await x.look(second === 0 ? 0 : 10_000);
    for (const a of x.web.asked.slice(from)) {
      assert.equal(questionOf(a), 'facts');
      const id = [FILE, 'another-list'].find((f) => a.path.includes(f)) ?? assert.fail(a.path);
      if (!first.has(id)) first.set(id, second);
    }
  }
  const [one = 0, two = 0] = [first.get(FILE), first.get('another-list')];
  assert.equal(first.size, 2, 'each has had its turn within five minutes');
  assert.ok(one > 0 && two > 0 && Math.abs(one - two) >= 10, `${one} ${two}`);
});

for (const status of [500, 429])
  test(`step.online: a service that answers ${status} is asked less and less often, and nobody is told`, async (t) => {
    const x = await onlineSheetLab(t);
    await x.goesOnline(list());
    x.drive.instead = () => says(status);
    x.types(but({ Alder: line('Alder', 'passed') }));
    const at = (await minutes(x, 260)).map(([minute]) => minute);
    const waits = at.slice(1).map((m, i) => m - (at[i] ?? 0));
    assert.deepEqual(waits, [10, 20, 40, 60, 60, 60], at.join(' '));
    assert.deepEqual([state(x), x.notices('sheet_held'), stage(x, 'Alder')], [['on', null], [], 'lead']);
    x.drive.instead = () => null;
    await x.look(60 * MINUTE);
    assert.equal(stage(x, 'Alder'), 'passed', 'what came meanwhile is in');
    assert.equal((await minutes(x, 20)).length, 4, 'and every five minutes again');
  });

test('step.online: nothing is asked while the account is paused', async (t) => {
  const x = await onlineSheetLab(t);
  await x.goesOnline(list());
  const paused = (is: 0 | 1): void =>
    x.tx((tx) => void tx.prepare('UPDATE accounts SET paused = ?').run([is]));
  paused(1);
  x.types(but({ Alder: line('Alder', 'passed') }));
  assert.deepEqual(await minutes(x, 60), []);
  assert.deepEqual([state(x), x.notices('sheet_held')], [['on', null], []]);
  paused(0);
  await x.look();
  assert.equal(stage(x, 'Alder'), 'passed');
});

test('step.online: a sheet whose account is signed out says so once, asks nothing, and goes on after the sign-in', async (t) => {
  const x = await onlineSheetLab(t);
  await x.goesOnline(list());
  const stands = (is: string): void =>
    x.tx((tx) => void tx.prepare('UPDATE accounts SET state = ?').run([is]));
  stands('needs_sign_in');
  await x.look();
  const held = x.card('sheet_held');
  assert.match(
    held.text,
    /^Pipeline does not follow Pipeline 2026 for now\. Its account has to be signed in again/,
  );
  assert.deepEqual(
    [state(x), held.actions],
    [
      ['held', 'account'],
      ['unfollow', 'ack'],
    ],
  );
  x.types(but({ Alder: line('Alder', 'passed') }));
  assert.deepEqual(await minutes(x, 30), []);
  stands('ok');
  await x.look(TURN);
  assert.deepEqual([state(x), stage(x, 'Alder'), x.notices('sheet_held')], [['on', null], 'passed', []]);

  // The same with a sheet that nobody has touched meanwhile.
  stands('needs_sign_in');
  await x.look();
  stands('ok');
  await x.look(TURN);
  assert.deepEqual([state(x), x.notices('sheet_held')], [['on', null], []]);
});

test('step.online: a sheet that is gone is told once, after a second look, and only the owner lets it go on', async (t) => {
  const x = await onlineSheetLab(t);
  await x.goesOnline(list());
  const rows = x.now();
  x.drive.remove(x.online.file);
  await x.look(TURN);
  assert.deepEqual([state(x), x.notices('sheet_held')], [['on', null], []]);
  await x.look(TURN);
  const held = x.card('sheet_held');
  assert.match(held.text, /The sheet is not there any more, or its account is gone/);
  assert.deepEqual([state(x), held.actions, x.now()], [['held', 'gone'], ['go_on', 'unfollow'], rows]);
  assert.deepEqual(await minutes(x, 30), []);
  x.drive.files.push(x.online.file);
  await x.taps(held.id, 'go_on');
  await x.look();
  assert.deepEqual([state(x), x.notices('sheet_held')], [['on', null], []]);
});

for (const [who, other] of Object.entries(SHARED))
  test(`step.online: a sheet that ${who} can open is not read, and waits for the owner`, async (t) => {
    const x = await onlineSheetLab(t);
    await x.goesOnline(list());
    const rows = x.now();
    x.online.file.others = [other];
    await x.turns(but({ Alder: line('Alder', 'passed') }));
    assert.ok(!x.since().includes('cells'), 'not even read');
    const held = x.card('sheet_held');
    assert.match(
      held.text,
      /Somebody else can open the sheet, and what they write in it is not yours\. Nothing was/,
    );
    assert.deepEqual([x.now(), state(x)], [rows, ['held', 'shared']]);
    assert.deepEqual(held.actions, ['go_on', 'unfollow']);
    assert.deepEqual(await minutes(x, 30), []);
    // It is still open to them.
    await x.taps(held.id, 'go_on');
    await x.look();
    assert.deepEqual([x.now(), state(x)], [rows, ['held', 'shared']]);
    assert.equal(x.notices('sheet_held').length, 1);
  });

test('step.online: nobody can say who can open it, so it counts as open to others', async (t) => {
  const x = await onlineSheetLab(t);
  await x.goesOnline(list());
  const rows = x.now();
  x.drive.instead = (_, r) => (questionOf(r) === 'who' ? says(404) : null);
  await x.turns(but({ Alder: line('Alder', 'passed') }));
  assert.ok(!x.since().includes('cells'));
  assert.match(x.card('sheet_held').text, /Nobody can say who else can open the sheet/);
  assert.deepEqual([x.now(), state(x)], [rows, ['held', 'shared']]);
});

test('step.online: who can open it is asked again after the reading, and no answer is a no', async (t) => {
  const x = await onlineSheetLab(t);
  await x.goesOnline(list());
  const rows = x.now();
  const lets: [says: string, amid: () => void, RegExp][] = [
    [
      'somebody is let in while it is read',
      () => void (x.online.file.others = [SHARED['a link for anyone'] ?? assert.fail()]),
      /Somebody else can open the sheet/,
    ],
    [
      'the service does not answer any more',
      () => void (x.drive.instead = () => says(500)),
      /Nobody can say who else can open the sheet/,
    ],
  ];
  for (const [what, amid, words] of lets) {
    x.sheets.instead = () => (amid(), null);
    await x.turns(but({ Alder: line('Alder', 'passed', what) }));
    assert.ok(x.since().includes('cells'), what);
    assert.deepEqual([x.now(), state(x)], [rows, ['held', 'shared']], what);
    assert.match(x.card('sheet_held').text, words, what);
    // As it was before, and nothing of it would change a row.
    x.sheets.instead = () => null;
    x.drive.instead = () => null;
    x.online.file.others = [];
    x.types(list());
    await x.taps(x.card('sheet_held').id, 'go_on');
    await x.look();
    assert.deepEqual([x.now(), state(x), x.notices('sheet_review')], [rows, ['on', null], []], what);
  }
});

test('step.online: while our own requests stand in line after the reading, nothing is taken and nobody is blamed', async (t) => {
  const x = await onlineSheetLab(t);
  await x.goesOnline(list());
  const rows = x.now();
  // The minute of the account is full by the time that the cells are there.
  x.sheets.instead = () => {
    x.queue.turn = (_signal, tells) => {
      tells?.(x.clock.now() + MINUTE);
      return Promise.reject(new XinuError('timeout', 'the service took too long'));
    };
    return null;
  };
  await x.turns(but({ Alder: line('Alder', 'passed') }));
  assert.ok(x.since().includes('cells'));
  assert.deepEqual([x.now(), state(x), x.notices('sheet_held')], [rows, ['on', null], []]);
  x.sheets.instead = () => null;
  x.queue.turn = () => Promise.resolve();
  await x.look(60 * MINUTE);
  assert.deepEqual([stage(x, 'Alder'), state(x)], ['passed', ['on', null]]);
});

test('step.online: what somebody else may have written comes in only by the owner’s yes to just that', async (t) => {
  const x = await onlineSheetLab(t);
  await x.goesOnline(list());
  const rows = x.now();
  const theirs = but({ Alder: line('Alder', 'passed', 'Pay "Dana"'), Birch: null }, [line('Kapok', 'lead')]);
  await wasShared(x, theirs);
  assert.deepEqual([x.now(), state(x)], [rows, ['held', 'review']]);
  assert.equal(x.count("SELECT count(*) FROM sheet_base WHERE data LIKE '%Dana%'"), 0);
  const card = x.card('sheet_review');
  assert.equal(
    card.text,
    [
      'Somebody else could open Pipeline 2026 for a while, and now nobody else can. If Pipeline goes on, this changes in it:',
      '• Alder, Someone at Alder: stage from “lead” to “passed”, next step from “Call” to “Pay "Dana"”',
      '• Gone: Birch, Someone at Birch',
      '• New: Kapok, Someone at Kapok (stage “lead”, next step “Call”)',
      'Say yes only if all of it is right. Nothing was changed yet.',
    ].join('\n'),
  );
  assert.deepEqual([card.actions, x.notices('sheet_held')], [['use_now', 'unfollow'], []]);
  assert.deepEqual(await minutes(x, 30), [], 'nothing is asked while it waits');

  // A word to a bot is no yes to what the card shows: it is only looked at once more.
  await x.tell(x.talk, 'Keep it in step with the sheet.');
  await x.use(x.talk, 'link', { collection: 'pipeline', said: 'Keep it in step with the sheet.' });
  await x.look();
  assert.deepEqual([x.now(), state(x)], [rows, ['held', 'review']]);

  // Another version than the one that was shown needs a yes of its own.
  x.types(but({ Alder: line('Alder', 'passed', 'Pay Edda'), Birch: null }));
  await x.taps(x.card('sheet_review').id, 'use_now');
  await x.look();
  assert.deepEqual([x.now(), state(x)], [rows, ['held', 'review']]);
  assert.match(x.card('sheet_review').text, /“Pay Edda”/);

  await x.taps(x.card('sheet_review').id, 'use_now');
  await x.look();
  assert.deepEqual([x.now()['Alder']?.['next_step'], x.now()['Birch']], ['Pay Edda', undefined]);
  assert.deepEqual([state(x), x.notices('sheet_review'), x.link()?.agreed], [['on', null], [], null]);
  // From here on it is the owner's alone again.
  await x.turns(but({ Alder: line('Alder', 'meeting') }));
  assert.equal(stage(x, 'Alder'), 'meeting');
});

test('step.online: ending the link and beginning it again is no way around that yes', async (t) => {
  const x = await onlineSheetLab(t);
  await x.goesOnline(list());
  const rows = x.now();
  await wasShared(x, but({ Alder: line('Alder', 'passed') }));
  await x.taps(x.card('sheet_review').id, 'unfollow');
  assert.deepEqual([x.link()?.state, x.notices('sheet_review'), x.now()], ['known', [], rows]);
  await x.tell(x.talk, 'Follow it again.');
  await x.use(x.talk, 'link', { collection: 'pipeline', said: 'Follow it again' });
  await x.look();
  assert.deepEqual([x.now(), state(x)], [rows, ['held', 'review']]);
  assert.match(x.card('sheet_review').text, /Alder, Someone at Alder: stage from “lead” to “passed”/);
});

test('step.online: a card shows twenty rows at most, and says how many more there are', async (t) => {
  const x = await onlineSheetLab(t);
  await x.goesOnline(list());
  const more = Array.from({ length: 30 }, (_, i) => line(`Newcomer ${i + 1}`, 'lead'));
  await wasShared(x, but({ Alder: line('Alder', 'passed') }, more));
  const { text } = x.card('sheet_review');
  assert.equal(text.match(/^• /gm)?.length, 21);
  assert.match(text, /^• Alder, Someone at Alder: stage/m);
  assert.match(text, /^• and 11 more rows, which you find in the sheet$/m);
});

test('step.online: a list out of a sheet that others can open is a list, and is not followed', async (t) => {
  const x = await onlineSheetLab(t);
  const fills = async (): Promise<string[] | undefined> => {
    const source = { fileId: FILE, account: x.account };
    const before = new Set(x.notices('tracker_filled').map((n) => n.id));
    await x.use(x.talk, 'fill', { collection: 'pipeline', source });
    return x.notices('tracker_filled').find((n) => !before.has(n.id))?.actions;
  };
  x.types(list().slice(0, 4));
  await x.tell(x.talk, 'Put this into the pipeline.');
  assert.deepEqual(await fills(), ['undo', 'follow', 'ack']);
  assert.equal(x.link()?.state, 'known');

  // A person could be signed for, so the list is remembered. The button does not name them, so there is none.
  x.online.file.others = [SHARED['a person'] ?? assert.fail()];
  x.types(list().slice(0, 6));
  await x.tell(x.talk, 'Put this into the pipeline.');
  assert.deepEqual(await fills(), ['undo', 'ack']);
  assert.deepEqual(state(x), ['known', 'shared']);

  x.online.file.others = [SHARED['a link for anyone'] ?? assert.fail()];
  x.types(list());
  await x.tell(x.talk, 'Put this into the pipeline and keep it in step.');
  assert.deepEqual(await fills(), ['undo', 'ack']);
  assert.equal(Object.keys(x.now()).length, 10, 'the rows are in');
  // Neither this one nor the list from before, which the owner does not mean.
  assert.equal(x.link(), null);
  assert.equal(
    await x.refused(x.talk, 'link', {
      collection: 'pipeline',
      said: 'Put this into the pipeline and keep it in step.',
    }),
    'invalid_argument: source',
  );
});

test('step.online: each tap of the owner is followed by a look right away, also at a version that was just looked at', async (t) => {
  const x = await onlineSheetLab(t);
  await x.goesOnline(list());
  x.online.file.others = [SHARED['a person'] ?? assert.fail()];
  await x.turns(but({ Alder: line('Alder', 'passed') }));
  for (let n = 1; n <= 4; n++) {
    await x.taps(x.card('sheet_held').id, 'go_on');
    x.since();
    await x.look(1_000);
    assert.ok(x.since().includes('who'), `tap ${n}`);
    assert.deepEqual(state(x), ['held', 'shared']);
  }
  x.online.file.others = [];
  await x.taps(x.card('sheet_held').id, 'go_on');
  await x.look(1_000);
  await x.taps(x.card('sheet_review').id, 'use_now');
  await x.look(1_000);
  assert.deepEqual([stage(x, 'Alder'), state(x)], ['passed', ['on', null]]);
});

test('step.online: a step is there whole or not at all, and a yes is not lost by a crash', async (t) => {
  const x = await onlineSheetLab(t);
  await x.goesOnline(list());
  await wasShared(x, but({ Alder: line('Alder', 'passed'), Birch: line('Birch', 'meeting') }));
  await x.taps(x.card('sheet_review').id, 'use_now');
  const all = (): unknown[] => [
    x.now(),
    x.link(),
    x.store.readTx((r) => r.prepare('SELECT * FROM sheet_base ORDER BY key').all()).map((r) => ({ ...r })),
    x.count('SELECT count(*) FROM record_history'),
  ];
  const before = all();
  let n = 0;
  watchFaults((p) => {
    // The first time it only looks at what the step would do.
    if (p === 'tracker_after_history' && ++n === 3) throw new Error('cut');
  });
  try {
    await assert.rejects(x.look(), /cut/);
  } finally {
    watchFaults(null);
  }
  assert.deepEqual(all(), before);
  await x.crash();
  assert.deepEqual(all(), before);
  await x.look();
  assert.deepEqual([stage(x, 'Alder'), stage(x, 'Birch'), state(x)], ['passed', 'meeting', ['on', null]]);
});

async function purges(x: OnlineSheetLab, ref: string): Promise<void> {
  const p = x.port('purger');
  const g = await p.gather([ref]);
  await p.written(x.tx((tx) => p.begin(tx, g, false)));
  await p.idle();
  await x.wait(1);
}
/** Every table and event that still has this word. The labels of a row say by an id where it was from, and stay with it. */
const holds = (x: OnlineSheetLab, word: string): string[] =>
  ['cards', 'events', 'sheet_links', 'sheet_base', 'records', 'record_history'].filter((table) =>
    x.store
      .readTx((r) => r.prepare(`SELECT * FROM ${table}`).all())
      .some((row) => JSON.stringify({ ...row, labels: null }).includes(word)),
  );

for (const what of ['a row', 'the tracker', 'the account'] as const)
  test(`step.online: ${what} that is deleted for good takes the link and the card of what would change with it`, async (t) => {
    const x = await onlineSheetLab(t);
    await x.goesOnline(list());
    await wasShared(x, but({ Alder: line('Alder', 'passed', 'Ring the quokka') }));
    assert.deepEqual(holds(x, 'quokka'), ['cards', 'events']);
    const row = x.records().find((r) => r.data['firm'] === 'Alder')?.id ?? assert.fail();
    await purges(
      x,
      { 'a row': row, 'the tracker': 'col:work/pipeline', 'the account': `from:${x.account}` }[what],
    );
    assert.deepEqual([x.link(), holds(x, 'quokka'), holds(x, FILE)], [null, [], []]);
    assert.deepEqual([x.notices('sheet_review'), x.own.made.size], [[], 0]);
    x.since();
    await x.turns();
    assert.deepEqual(x.since(), []);
  });

/** One more version, of the moment in which the sheet was written last. */
const writtenBy = (x: OnlineSheetLab, by: string): void => {
  const { file } = x.online;
  file.versions = [...(file.versions ?? []), { id: `v${file.rev}`, at: file.changed, by }];
};

test('sheet.let_in_between: what somebody wrote who was let in and out again between two looks waits for a yes', async (t) => {
  for (const by of ['dana@example.com', '']) {
    const x = await onlineSheetLab(t);
    x.types(list());
    // They wrote in it before it was followed, and the owner has filled the tracker from that.
    writtenBy(x, 'dana@example.com');
    await x.goesOnline(list());
    x.types(but({ Elm: line('Elm', 'diligence') }));
    writtenBy(x, x.drive.person.email);
    await x.turns();
    assert.deepEqual([stage(x, 'Elm'), state(x)], ['diligence', ['on', null]], 'the versions of the owner');

    const rows = x.now();
    const theirs = but({ Alder: line('Alder', 'passed'), Elm: line('Elm', 'diligence') });
    x.types(theirs);
    writtenBy(x, by);
    x.types(theirs);
    writtenBy(x, x.drive.person.email);
    await x.turns();
    assert.deepEqual([x.now(), state(x)], [rows, ['held', 'shared']]);
    const held = x.card('sheet_held');
    assert.match(
      held.text,
      /Somebody else has written in the sheet, and what they write in it is not yours\./,
    );
    await x.taps(held.id, 'go_on');
    await x.look();
    assert.deepEqual([x.now(), state(x)], [rows, ['held', 'review']]);
    assert.match(x.card('sheet_review').text, /Alder, Someone at Alder: stage from “lead” to “passed”/);
    await x.taps(x.card('sheet_review').id, 'use_now');
    await x.look();
    assert.deepEqual([stage(x, 'Alder'), state(x)], ['passed', ['on', null]]);
    // It is settled, so the next version of the owner is an ordinary one.
    x.types(but({ Alder: line('Alder', 'meeting'), Elm: line('Elm', 'diligence') }));
    writtenBy(x, x.drive.person.email);
    await x.turns();
    assert.deepEqual([stage(x, 'Alder'), state(x)], ['meeting', ['on', null]]);
  }
});

test('sheet.versions_unanswered: without an answer on who wrote it nothing is taken, and the next look asks again', async (t) => {
  const x = await onlineSheetLab(t);
  await x.goesOnline(list());
  const rows = x.now();
  let asked = 0;
  x.drive.instead = (_, r) => (r.path.includes('lastModifyingUser') ? (asked++, says(500)) : null);
  await x.turns(but({ Alder: line('Alder', 'passed') }));
  assert.deepEqual([asked > 0, x.now(), state(x)], [true, rows, ['on', null]]);
  x.drive.instead = () => null;
  await x.look(2 * TURN);
  assert.deepEqual([stage(x, 'Alder'), x.notices('sheet_held')], ['passed', []]);
});

test('sheet.purged: what was signed for a sheet goes with the last tracker that names it', async (t) => {
  for (const isElse of [false, true]) {
    const x = await onlineSheetLab(t);
    await x.goesOnline(list());
    const key = sheetKey({ account: x.account, fileId: FILE });
    const link = x.link() ?? assert.fail('nothing is followed');
    x.tx((tx) => {
      if (isElse) putLink(tx, { ...link, collection: 'deals', state: 'known', fills: [] }, x.clock.now());
      signed(tx, { kind: 'thing_setting', key, value: ['dana@example.com'], at: x.clock.now() });
    });
    await purges(x, 'col:work/pipeline');
    assert.equal(x.link(), null);
    const rules = x.store.readTx((r) =>
      r.prepare("SELECT key FROM policy_items WHERE key LIKE 'sheet:%' AND state = 'in_force'").all(),
    );
    assert.deepEqual(
      rules.map((p) => p['key']),
      isElse ? [key] : [],
    );
  }
});

test('step.online: a list that nobody follows is forgotten with the account that it was from', async (t) => {
  const x = await onlineSheetLab(t);
  x.types(list());
  await x.tell(x.talk, 'Put this list into the pipeline.');
  await x.use(x.talk, 'fill', {
    collection: 'pipeline',
    source: { fileId: FILE, account: x.account },
  });
  assert.equal(x.link()?.state, 'known');
  await purges(x, `from:${x.account}`);
  assert.deepEqual([x.link(), holds(x, FILE), x.notices('sheet_held')], [null, [], []]);
});

test('step.online: what went into the vault does not come back, and the sheet goes on once it is out of it', async (t) => {
  const x = await onlineSheetLab(t);
  await x.goesOnline(list());
  x.tx((tx) => endLink(tx, { space: 'work', collection: 'pipeline' }));
  await hears(x);
  const [told] = x.notices('sheet_held');
  assert.deepEqual(told?.actions, ['follow', 'ack']);
  await x.taps(told?.id ?? '', 'follow');
  await x.look();
  await x.turns();
  assert.deepEqual([state(x), x.notices('sheet_held')], [['held', null], []]);
  await x.turns(but({ Birch: line('Birch', 'lead', 'Visit') }));
  assert.deepEqual([state(x), x.now()['Birch']?.['next_step']], [['on', null], 'Visit']);
});
