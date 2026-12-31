import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BrowserAct } from '../../../src/browser/classify.ts';
import type { Judged } from '../../../src/browser/page/tab.ts';
import type { Browser } from '../../../src/browser/service.ts';
import type { OpenTab } from '../../../src/browser/tabs.ts';
import { PageChanged, type Replayed, replay } from '../../../src/tasks/learned/replay.ts';
import type { LearnedStep } from '../../../src/tasks/learned/types.ts';
import { linesOf } from '../../../src/tasks/lookup/page.ts';
import { shows } from '../../../src/tasks/lookup/planned.ts';

// Code goes a learned way on a page that is played here (L89f): only at the origin that was proved, and only while each
// field holds what the plan says. Anything else is a page that has changed, and a model looks.

const SITE = 'https://farefinch.example';
const WWW = 'https://www.farefinch.example';
const STEPS: LearnedStep[] = [
  { do: 'open', path: '/' },
  { do: 'find', ref: 'c1', role: 'textbox', label: 'Where to' },
  { do: 'type', ref: 'c1', input: 'place' },
  { do: 'find', ref: 'c2', role: 'textbox', label: 'From day' },
  { do: 'type', ref: 'c2', input: 'dates.from' },
  { do: 'find', ref: 'c3', role: 'button', label: 'Search' },
  { do: 'press_search', ref: 'c3' },
  { do: 'read', into: 'Flights', rowRole: 'listitem', cells: { total: { label: 'Total' } } },
];
const NAMES = ['Where to', 'From day', 'Search'];
const ROWS = ['list', '  listitem', '    text: Total 241 EUR'];
type Fields = Record<string, string>;

interface Page {
  /** Where the page stands, and where its search leads. */
  at?: string;
  results?: string;
  /** The origin of the document in which a control stands. */
  stands?: (name: string) => string;
  /** What the page makes of a text that is typed. */
  takes?: (fields: Fields, name: string, text: string) => void;
  /** The words of a chosen entry, of which the value is a sign of the site. */
  entry?: (name: string) => string;
  outline?: string[];
  frames?: { ref: string; origin: string }[];
  steps?: LearnedStep[];
}
/** Goes the way, which was proved at `SITE`. */
function goes({ at = SITE, results = at, ...o }: Page) {
  const did: string[] = [];
  const visited: string[] = [];
  const fields: Fields = {};
  let url = `${at}/`;
  const nameOf = (ref: string): string => NAMES[Number(ref.slice(1))] ?? assert.fail(ref);
  const judged = (act: BrowserAct): Judged => {
    const name = 'ref' in act ? nameOf(String(act.ref)) : '';
    return { origin: o.stands?.(name) ?? new URL(url).origin, class: 'read' } as Judged;
  };
  const page = () => ({ snapshotId: 's1', tab: 't1', url, title: '', outline: '', truncated: false });
  const browser = {
    tabs: { view: (tab: OpenTab) => tab },
    look: () => Promise.resolve(page()),
    visit: (_: unknown, to: string) => {
      visited.push(to);
      url = to;
      return Promise.resolve(page());
    },
    locate: (_: unknown, { name }: { name: string }) =>
      Promise.resolve(NAMES.includes(name) ? [{ snapshotId: 's1', ref: `e${NAMES.indexOf(name)}` }] : []),
    judge: (_: unknown, __: string, act: BrowserAct) => Promise.resolve(judged(act)),
    text: (_: unknown, { ref }: { ref: string }) => {
      const entry = o.entry?.(nameOf(ref));
      return Promise.resolve({ text: fields[nameOf(ref)] ?? '', ...(entry === undefined ? {} : { entry }) });
    },
    carry: (_: unknown, { act, check }: { act: BrowserAct; check: (now: Judged) => void }) =>
      Promise.try(() => {
        check(judged(act));
        const name = 'ref' in act ? nameOf(String(act.ref)) : '';
        did.push(name);
        if (act.kind === 'click') url = `${results}/results`;
        const text = act.kind === 'type' ? act.text : act.kind === 'select' ? String(act.values[0]) : '';
        if (act.kind !== 'click') (o.takes ?? ((all, n, x) => (all[n] = x)))(fields, name, text);
        return { outcome: 'done' };
      }),
  };
  const run = (): Promise<Replayed> =>
    replay(
      { origin: SITE, steps: o.steps ?? STEPS },
      {
        ...{ browser: browser as unknown as Browser, tab: { id: 't1' } as OpenTab, label: 'Farefinch' },
        inputs: [
          { name: 'place', value: 'Lisbon' },
          { name: 'dates', value: '2027-03-12 to 2027-03-19' },
        ],
        ...{ signal: new AbortController().signal, going: () => undefined, wait: () => Promise.resolve() },
        whole: () =>
          Promise.resolve({ lines: linesOf((o.outline ?? ROWS).join('\n')), url, frames: o.frames ?? [] }),
        needs: ['total'],
      },
    );
  return { did, visited, run };
}

test('learned.origin: a way is good for the very origin at which it was proved, and "www." is another one', async () => {
  const own = goes({});
  assert.deepEqual((await own.run()).read[0]?.rows[0]?.cells, { total: '241 EUR' });
  assert.deepEqual(own.did, NAMES);

  const elsewhere = goes({ at: WWW });
  await assert.rejects(elsewhere.run(), PageChanged);
  assert.deepEqual(elsewhere.did, [], 'the page itself is of another origin, so nothing is touched');

  const framed = goes({ stands: (name) => (name === 'From day' ? WWW : SITE) });
  await assert.rejects(framed.run(), PageChanged);
  assert.deepEqual(framed.did, ['Where to'], 'a field in a frame of another origin gets nothing');

  const led = goes({ results: WWW });
  await assert.rejects(led.run(), PageChanged, 'results of another origin are none');
  for (const port of ['http://farefinch.example', 'https://farefinch.example:8443'])
    await assert.rejects(goes({ at: port }).run(), PageChanged, port);

  const deep = goes({ steps: [{ do: 'open', path: '/trips' }, ...STEPS.slice(1)] });
  await deep.run();
  assert.deepEqual(deep.visited, [`${SITE}/trips`]);
});

test('learned.origin: rows count only in a document of that origin, also beside a frame of another one', async () => {
  const inFrame = (origin: string, ...more: string[]) =>
    goes({
      outline: ['iframe "Offers" [ref=f1]', ...ROWS.map((l) => `  ${l}`), ...more],
      frames: [{ ref: 'f1', origin }],
    });
  await assert.rejects(inFrame('https://partner.example').run(), PageChanged);
  await assert.rejects(inFrame(WWW).run(), PageChanged);
  const both = await inFrame('https://partner.example', ...ROWS.with(2, '    text: Total 268 EUR')).run();
  assert.deepEqual(
    both.read[0]?.rows.map((r) => r.cells['total']),
    ['268 EUR'],
  );
});

test('learned.values: a page that changes what was put in gets no search, also when a later field does it', async () => {
  const other = goes({ takes: (all, name, text) => (all[name] = name === 'Where to' ? 'Lisburn' : text) });
  await assert.rejects(other.run(), PageChanged);
  assert.deepEqual(other.did, ['Where to']);

  const reset = goes({
    takes: (all, name, text) => {
      all[name] = text;
      if (name === 'From day') all['Where to'] = 'Porto';
    },
  });
  await assert.rejects(reset.run(), PageChanged);
  assert.deepEqual(reset.did, ['Where to', 'From day'], 'it was never pressed');
  await assert.rejects(goes({ takes: () => undefined }).run(), PageChanged, 'a field that took nothing');

  const written = goes({
    takes: (all, name, text) => (all[name] = name === 'From day' ? '12  March 2027' : text.toUpperCase()),
  });
  const { used } = await written.run();
  assert.deepEqual(
    used.map((u) => u.text),
    ['Lisbon', '2027-03-12'],
  );
});

test('learned.values: a chosen entry counts by its words or by the sign that the site has for it', async () => {
  const steps = STEPS.map((s) => (s.do === 'type' ? { ...s, do: 'choose' as const } : s));
  const signs = (entry: string) =>
    goes({
      steps,
      takes: (all, name) => (all[name] = '7'),
      entry: (n) => (n === 'Where to' ? entry : '12.03.2027'),
    });
  assert.equal((await signs('Lisbon').run()).read.length, 1);
  await assert.rejects(signs('Porto').run(), PageChanged);
});

test('learned.values: a day counts in another spelling only where that can be read in one way', () => {
  const day = (value: string, now: string): boolean => shows(now, { input: 'day', text: value }, value);
  for (const now of ['2027-04-03', '3 April 2027', '3 Apr 2027', '03.04.2027'])
    assert.equal(day('2027-04-03', now), true, now);
  for (const now of ['03/04/2027', '04/03/2027', '2027-03-04', '4 March 2027', '', '3'])
    assert.equal(day('2027-04-03', now), false, now);
  assert.deepEqual([day('2027-03-19', '19/03/2027'), day('2027-03-19', '03/19/2027')], [true, true]);
  assert.equal(shows('8', { input: 'dates', part: 'length', text: '7' }, '2027-03-12 to 2027-03-19'), false);
});
