import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { CallCard } from '@xinu/proto';
import { watchFaults } from '../../src/engine/fault.ts';
import { until } from '../support/model-lab.ts';
import { purges } from '../support/strangers.ts';
import { HEARD, LANDLINE, SERVICE, VOICE } from './support/fake-line.ts';
import { HOST, NUMBER, type Office, PATH, RATES, dialled, mostOf, office, page } from './support/office.ts';

const HOUR = 60 * 60_000;

/** Does this once, right after the signature is on the disk and before anything is looked up again. */
function afterSigning(t: TestContext, change: () => void | Promise<void>): void {
  t.after(() => watchFaults(null));
  watchFaults(async (point) => {
    if (point !== 'call_signed') return;
    watchFaults(null);
    await change();
  });
}

test('call.same_facts: an hour later, with the same facts on a page that says other things too, there is one call and one note', async (t) => {
  const x = await office(t);
  const { sheet, id } = await x.sheet();
  x.d.later(HOUR);
  x.web.set(`${HOST}${PATH}`, page({ more: 'Today there is soup of fennel and orange.' }));
  await x.sign(sheet);
  const over = await x.shows('over', id);
  dialled(x, 1);
  assert.equal(over.body.outcome, 'done');
  assert.equal(over.body.said, `They answered. The call took 42 seconds. ${HEARD}`);
  assert.equal(over.body.costMicro, RATES.lookUp + RATES.minute + 42 * RATES.second);
  assert.equal(x.cards().length, 1, 'one card tells all of it');
  const looked = JSON.parse(String(x.row(sheet.actionId)['looked'])) as { kind: string; at: number }[];
  assert.deepEqual(
    looked.map((l) => l.kind),
    ['page', 'line', 'page', 'line'],
  );
  assert.ok((looked[2]?.at ?? 0) - (looked[0]?.at ?? 0) >= HOUR, 'the times are others');
});

interface Case {
  what: string;
  change: (x: Office) => void | Promise<void>;
  back?: (x: Office) => void | Promise<void>;
  said: RegExp;
  /** A new sheet comes by itself, and says this. */
  anew?: RegExp;
}
const CHANGED: Case[] = [
  {
    what: 'the number is gone from the page',
    change: (x) => x.web.set(`${HOST}${PATH}`, page({ number: '(212) 555-0143' })),
    back: (x) => x.web.set(`${HOST}${PATH}`, page()),
    said: /number does not stand on the page/,
  },
  {
    what: 'the hours are others',
    change: (x) => x.web.set(`${HOST}${PATH}`, page({ hours: 'Closed until spring' })),
    back: (x) => x.web.set(`${HOST}${PATH}`, page()),
    said: /opening hours/,
  },
  {
    what: 'the page belongs to somebody else',
    change: (x) => x.web.set(`${HOST}${PATH}`, page({ title: 'This name is for sale' })),
    back: (x) => x.web.set(`${HOST}${PATH}`, page()),
    said: /does not say that it belongs/,
  },
  {
    what: 'it is a mobile number now',
    change: (x) => void (x.line.facts = { ...LANDLINE, line: 'mobile' }),
    said: /mobile number/,
  },
  {
    what: 'the called side pays now',
    change: (x) => void (x.line.facts = { ...LANDLINE, calledSidePays: true }),
    said: /called side pays/,
  },
  {
    what: 'the number is in another country now',
    change: (x) => void (x.line.facts = { ...LANDLINE, country: 'CA' }),
    said: /not in the United States/,
  },
  {
    what: 'the service records now',
    change: (x) => void (x.line.service = { ...SERVICE, recording: 'on' }),
    said: /recording is off/,
  },
  {
    what: 'the voice records now',
    change: (x) => void (x.line.voice = { ...VOICE, recording: 'unknown' }),
    said: /recording is off/,
  },
  {
    what: 'the owner could not take the call over any more',
    change: (x) => void (x.line.service = { ...SERVICE, handsOver: false }),
    said: /could not take a call over/,
  },
  {
    what: 'the service no longer ends a call by itself',
    change: (x) => void (x.line.service = { ...SERVICE, keepsTime: false }),
    said: /cannot end a call by itself/,
  },
  {
    what: 'the service was connected anew',
    change: (x) => void (x.line.service = { ...SERVICE, generation: 2 }),
    said: /connected anew/,
  },
  {
    what: 'the voice is dearer',
    change: (x) => x.prices({ second: 3 * RATES.second }),
    back: (x) => x.prices(),
    said: /cost more now/,
    anew: /It may cost up to \$1\.11 now/,
  },
  {
    what: 'they do not want to be called',
    change: async (x) => void (await x.answer(x.card(), { kind: 'never' })),
    said: /do not want to be called|You ended it/i,
  },
];

test('call.stale_sheet: each fact that is another one between the signature and the dialling means no call', async (t) => {
  const x = await office(t);
  for (const { what, change, back, said, anew } of CHANGED) {
    const { sheet, id } = await x.sheet();
    const before = x.cards().length;
    afterSigning(t, () => change(x));
    await x.sign(sheet);
    const over = await x.shows('over', id);
    assert.equal(over.body.outcome, 'not_called', what);
    assert.match(over.body.said ?? '', said, what);
    dialled(x, 0);
    if (anew === undefined) assert.equal(x.cards().length, before, what);
    else {
      await until(`the new sheet: ${what}`, () => x.cards().length === before + 1);
      const { body } = x.card();
      assert.equal(body.step, 'sheet', what);
      assert.match((body.changes ?? []).join('\n'), anew, what);
      dialled(x, 0);
    }
    Object.assign(x.line, { service: { ...SERVICE }, facts: { ...LANDLINE }, voice: { ...VOICE } });
    await back?.(x);
  }
});

test('call.hours: a business that has closed since the signature is not called', async (t) => {
  const x = await office(t);
  const { sheet, id } = await x.sheet();
  afterSigning(t, () => x.d.later(sheet.until - x.d.host.clock.now() + HOUR / 60));
  await x.sign(sheet);
  assert.equal((await x.shows('over', id)).body.outcome, 'not_called');
  dialled(x, 0);
});

test('call.callback_changed: another number to call back needs its own code and a new sheet', async (t) => {
  const x = await office(t);
  const first = await x.sheet();
  // In another chat the owner says that they are reached elsewhere.
  await x.orders();
  const second = await x.shows('sheet');
  await x.answer(second, { kind: 'other_number' });
  const now = await x.reached({ name: 'Robin Lark', number: '(312) 555-0188' });
  assert.match(now.body.sheet?.opening ?? '', /my number is \(312\) 555-0188\./);

  await x.sign(first.sheet);
  const over = await x.shows('over', first.id);
  assert.equal(over.body.outcome, 'not_called');
  dialled(x, 0);
  await until('the new sheet', () => x.cards().length === 3);
  const { body } = x.card();
  assert.equal(body.sheet?.callback.number, '+13125550188');
  assert.match((body.changes ?? []).join('\n'), /call you back at \(312\) 555-0188 now/);
  // It needs a signature of its own, and with it there is one call.
  await x.sign(body.sheet ?? assert.fail());
  await x.shows('over');
  dialled(x, 1);
});

/** The service is asked once more for a call that it may have taken. */
async function isAskedFor(x: Office): Promise<void> {
  const n = (): number => x.line.asked.filter((q) => q === 'ofAction').length;
  const before = n();
  await until('it is asked for again', () => n() >= before + 2);
}

for (const finds of ['none', 'cannot', 'silent'] as const)
  test(`call.not_known: the answer to the order is lost and the service says "${finds}", so nobody knows, and nothing is dialled again`, async (t) => {
    const x = await office(t);
    Object.assign(x.line, { dialAnswers: 'lost', finds });
    const { sheet, id } = await x.sheet();
    await x.sign(sheet);
    await isAskedFor(x);
    // An order may be on its way for a moment, and silence is no answer before the longest call would be over.
    await x.d.waited(finds === 'none' ? 10_000 : 6 * 60_000);
    await isAskedFor(x);
    assert.equal(x.card().body.step, 'calling');
    assert.match(x.card().body.problem ?? '', /It is asked again/);
    await x.d.waited(finds === 'none' ? 30_000 : 2 * 60_000);
    const over = await x.shows('over', id);
    assert.equal(over.body.outcome, 'unknown');
    // The service has taken the order, and no id of its own was ever stored here.
    dialled(x, 1);
    assert.equal(x.row(sheet.actionId)['service_id'], null);
    assert.equal(over.body.costMicro, mostOf(), 'what nobody knows counts in full');

    // Neither time nor another signature for this sheet dials again.
    await x.d.waited(HOUR / 4);
    await assert.rejects(x.sign(sheet));
    dialled(x, 1);
    Object.assign(x.line, { dialAnswers: 'id', finds: 'call' });
    await x.answer(over, { kind: 'again' });
    await until('a new sheet', () => x.cards().length === 2);
    dialled(x, 1);
    await x.sign(x.card().body.sheet ?? assert.fail());
    await x.shows('over');
    dialled(x, 2);
  });

test('call.shows_late: a call that nobody could tell of shows up minutes later, and it is hung up and never unknown', async (t) => {
  const x = await office(t);
  Object.assign(x.line, { dialAnswers: 'lost', finds: 'silent', way: 'stays' });
  const { sheet, id } = await x.sheet();
  await x.sign(sheet);
  await isAskedFor(x);
  await x.d.waited(3 * 60_000);
  await isAskedFor(x);
  assert.deepEqual(x.line.hungUp, []);
  x.line.pass(30);
  x.line.finds = 'call';
  const { body } = await x.shows('over', id);
  assert.deepEqual([body.outcome, body.seconds], ['cut', 30]);
  assert.match(body.said ?? '', /said too late/);
  assert.equal(x.line.hungUp.length, 1);
  dialled(x, 1);
});

test('call.lost_answer: a service that knows our own id is asked by it, and the one call goes on', async (t) => {
  const x = await office(t);
  x.line.dialAnswers = 'lost';
  const { sheet, id } = await x.sheet();
  await x.sign(sheet);
  assert.equal((await x.shows('over', id)).body.outcome, 'done');
  dialled(x, 1);
});

test('call.refused: a service that took no order costs the look-up alone', async (t) => {
  const x = await office(t);
  x.line.dialAnswers = 'refused';
  const { sheet, id } = await x.sheet();
  await x.sign(sheet);
  const { body } = await x.shows('over', id);
  assert.deepEqual([body.outcome, body.costMicro, body.again], ['failed', RATES.lookUp, true]);
  dialled(x, 0);
});

test('call.busy: nobody is called again by itself, and "Again" makes a new sheet', async (t) => {
  const x = await office(t);
  for (const way of ['busy', 'no_answer'] as const) {
    x.line.way = way;
    const { sheet, id } = await x.sheet();
    const n = x.line.dials.length;
    await x.sign(sheet);
    const { body } = await x.shows('over', id);
    assert.deepEqual([body.outcome, body.again], [way, true]);
    await x.d.waited(HOUR / 4);
    dialled(x, n + 1);
  }
});

test('call.hang_up: the owner ends a call, and a pause ends every call', async (t) => {
  const x = await office(t);
  x.line.way = 'stays';
  const ends: ((card: { id: string; state: string; body: CallCard }) => Promise<unknown>)[] = [
    (card) => x.answer(card, { kind: 'hang_up' }),
    () => x.d.phone.change('POST', '/pause'),
  ];
  for (const [n, end] of ends.entries()) {
    const { sheet, id } = await x.sheet();
    await x.sign(sheet);
    await until('they talk', () => x.row(sheet.actionId)['state'] === 'connected');
    await end(await x.shows('calling', id));
    const { body } = await x.shows('over', id);
    assert.equal(body.outcome, 'cut');
    assert.match(body.said ?? '', n === 0 ? /You ended it/ : /everything is paused/);
    assert.equal(x.line.hungUp.length, n + 1);
    dialled(x, n + 1);
  }
});

test('call.stop_kept: who does not want to be called is never called again, whoever said it, in any chat', async (t) => {
  const x = await office(t);
  x.line.way = 'never_wanted';
  const first = await x.sheet();
  await x.orders();
  const other = await x.shows('sheet');
  await x.sign(first.sheet);
  const over = await x.shows('over', first.id);
  assert.deepEqual([over.body.stopped, over.body.again], [true, undefined]);
  dialled(x, 1);
  // A sheet that stood in another chat dials nothing, even when it is signed.
  await x.sign(other.body.sheet ?? assert.fail()).catch(() => null);
  await x.d.waited(HOUR / 4);
  dialled(x, 1);
  const n = x.line.lookUps.length;
  assert.match(await x.orders(), /do not want to be called/);
  assert.equal(x.line.lookUps.length, n, 'nothing is looked up for it');
  // The list has no number in it.
  const kept = JSON.stringify(x.d.rows('SELECT * FROM call_stops'));
  assert.doesNotMatch(kept, /5550142/);
  assert.doesNotMatch(x.d.lines.join('\n'), new RegExp(NUMBER.slice(2)));
});

test('call.purge: with the chat the words of its call are gone, and the wish not to be called stays', async (t) => {
  const x = await office(t);
  const { sheet, id } = await x.sheet();
  await x.sign(sheet);
  await x.answer(await x.shows('over', id), { kind: 'never' });
  await purges(x.d.phone, `cll:${sheet.actionId}`);
  await x.d.host.port('purger').idle();
  const kept = ['calls', 'cards'].flatMap((table) => x.d.rows(`SELECT * FROM ${table}`));
  assert.doesNotMatch(JSON.stringify(kept), /Fennel|5550142|table for two tonight/);
  assert.match(await x.orders(), /do not want to be called/);
});
