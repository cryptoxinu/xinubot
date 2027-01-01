import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BrowserAct } from '../../../src/browser/classify.ts';
import { NOT_ALONE } from '../../../src/browser/code-sites.ts';
import type { Judged } from '../../../src/browser/page/tab.ts';
import type { Browser, Order } from '../../../src/browser/service.ts';
import type { OpenTab, PageView } from '../../../src/browser/tabs.ts';
import { XinuError } from '../../../src/errors.ts';
import type { AtSite, SiteSteps, Way } from '../../../src/tasks/learned/book.ts';
import { traceOf } from '../../../src/tasks/learned/build.ts';
import { PageChanged, type Replayed, replay } from '../../../src/tasks/learned/replay.ts';
import type { LearnedStep } from '../../../src/tasks/learned/types.ts';
import { ByCode, type ByCodeParts } from '../../../src/tasks/lookup/by-code.ts';
import type { Work } from '../../../src/tasks/lookup/desk.ts';
import { linesOf } from '../../../src/tasks/lookup/page.ts';
import { shows } from '../../../src/tasks/lookup/planned.ts';
import type { ToolContext } from '../../../src/tools/types.ts';
import { FakeClock } from '../../support/fake-clock.ts';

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
/** The tab of somebody who is not signed in. */
const GUEST = { id: 't1', as: 'public' } as OpenTab;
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
  /** Where the form of a control sends it, and where its link leads. */
  leads?: (name: string) => { form?: string; link?: string };
  /** What the page makes of its fields once the pointer stands on the button. */
  hover?: (fields: Fields) => void;
  outline?: string[];
  frames?: { ref: string; origin: string }[];
  steps?: LearnedStep[];
  /** Another page of the site is open in the same run. */
  isBeside?: true;
  /** One is seen only when the way begins. */
  hasStray?: true;
}
/** Goes the way, which was proved at `SITE`. */
function goes({ at = SITE, results = at, ...o }: Page) {
  const did: string[] = [];
  const visited: string[] = [];
  const within: string[] = [];
  const fields: Fields = {};
  let url = `${at}/`;
  const nameOf = (ref: string): string => NAMES[Number(ref.slice(1))] ?? assert.fail(ref);
  const judged = (act: BrowserAct): Judged => {
    const name = 'ref' in act ? nameOf(String(act.ref)) : '';
    const { form = new URL(url).origin, link = null } = o.leads?.(name) ?? {};
    return {
      ...{ origin: o.stands?.(name) ?? new URL(url).origin, class: 'read', url: link },
      facts: { form: { actionOrigin: form } },
    } as Judged;
  };
  const page = () => ({ snapshotId: 's1', tab: 't1', url, title: '', outline: '', truncated: false });
  const textOf = ({ ref }: { ref: string }) => ({
    text: fields[nameOf(ref)] ?? '',
    entry: o.entry?.(nameOf(ref)) ?? null,
  });
  const browser = {
    tabs: { view: (tab: OpenTab) => ({ ...tab, url }) },
    isAloneAt: () => o.isBeside !== true,
    within: (_: unknown, origin: string, work: () => Promise<unknown>) => {
      within.push(origin);
      if (o.hasStray !== true) return work();
      return Promise.reject(new XinuError('policy_blocked', 'a page is going', { reason: NOT_ALONE }));
    },
    look: () => Promise.resolve(page()),
    visit: (_: unknown, to: string) => {
      visited.push(to);
      url = to;
      return Promise.resolve(page());
    },
    locate: (_: unknown, { name }: { name: string }) =>
      Promise.resolve(NAMES.includes(name) ? [{ snapshotId: 's1', ref: `e${NAMES.indexOf(name)}` }] : []),
    judge: (_: unknown, __: string, act: BrowserAct) => Promise.resolve(judged(act)),
    text: (_: unknown, at: { ref: string }) => Promise.resolve(textOf(at)),
    carry: (_: unknown, order: Order) =>
      Promise.try(async () => {
        const { act } = order;
        if (act.kind === 'click') o.hover?.(fields);
        await order.check(judged(act), {
          textNow: (at: { ref: string }) => Promise.resolve(textOf(at)),
        } as unknown as PageView);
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
        ...{ browser: browser as unknown as Browser, tab: GUEST, label: 'Farefinch' },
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
  return { did, visited, within, browser: browser as unknown as Browser, run };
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

test('learned.destination: a control of the same name that leads to another site by now is not used', async () => {
  const leads = (name: string, to: { form?: string; link?: string }) =>
    goes({ leads: (n) => (n === name ? to : {}) });
  for (const to of [{ form: 'https://partner.example' }, { form: WWW }, { link: `${WWW}/found` }]) {
    const x = leads('Search', to);
    await assert.rejects(x.run(), PageChanged);
    assert.deepEqual(x.did, ['Where to', 'From day'], `${JSON.stringify(to)}: it was pressed`);
  }
  const field = leads('Where to', { form: 'https://partner.example' });
  await assert.rejects(field.run(), PageChanged);
  assert.deepEqual(field.did, [], 'a form of another site was filled in');

  const own = leads('Search', { form: SITE, link: `${SITE}/found` });
  await own.run();
  assert.deepEqual([own.did, own.within], [NAMES, [SITE]], 'the browser is told how far it may go');
});

test('learned.live_fields: what a page puts into a field while the pointer comes to the button stops the press', async () => {
  for (const name of ['Where to', 'From day']) {
    const x = goes({ hover: (fields) => (fields[name] = '') });
    await assert.rejects(x.run(), PageChanged);
    assert.deepEqual(x.did, ['Where to', 'From day'], `${name}: it was pressed`);
  }
  const same = goes({ hover: (fields) => (fields['Where to'] = 'LISBON') });
  await same.run();
  assert.deepEqual(same.did, NAMES);
});

/** What code does by itself at the place, whose steps are known, with the page that is played here. */
function alone(
  page: Page,
  { isVoid, tab = GUEST, isShown }: { isVoid: boolean; tab?: OpenTab; isShown?: true },
) {
  const x = goes(page);
  const kept: Way[] = [];
  const missed: AtSite[] = [];
  const known = {
    ...{ v: 1, version: 1, provedAt: '2027-01-10T08:00:00.000Z' },
    ...{ origin: SITE, steps: STEPS },
  } as const;
  const steps = {
    ...{ usable: () => (isShown === true ? null : known), shown: () => known },
    ...{ proved: () => known, mayLearn: () => true, isVoid: () => isVoid },
    keep: (_: unknown, __: AtSite, way: Way) => void kept.push(way),
    ...{ missed: (_: unknown, its: AtSite) => void missed.push(its), needsLook: () => false },
  } as unknown as SiteSteps;
  const inputs = [
    { name: 'place', value: 'Lisbon' },
    { name: 'dates', value: '2027-03-12 to 2027-03-19' },
  ];
  const at = { row: { runId: 'run_1', inputs }, task: {} };
  const none = { prepare: () => ({ all: () => [], get: () => undefined }) };
  const work = <T>(fn: (t: unknown) => T): T => fn(none);
  const failed: unknown[] = [];
  const code = new ByCode({
    ...{ clock: new FakeClock(), store: () => ({ readTx: work, tx: work }), blobs: () => ({}) },
    ...{ browser: () => x.browser, desk: { at: () => at }, steps },
    ...{ wait: () => Promise.resolve(), capture: () => Promise.resolve(undefined), offers: () => [] },
    whole: () => Promise.resolve({ lines: linesOf(ROWS.join('\n')), url: `${SITE}/results`, frames: [] }),
    failed: (_: string, e: unknown) => void failed.push(e),
  } as unknown as ByCodeParts);
  const trace = [
    ...traceOf(STEPS),
    { did: 'read', kind: 'Flights', row: { role: 'listitem' }, cells: { total: { label: 'Total' } } },
  ];
  const source = { id: 'farefinch', label: 'Farefinch', origin: SITE };
  const w = { runId: 'run_1', source, trace, used: [] } as unknown as Work;
  const { signal } = new AbortController();
  const ctx = { runId: 'run_1', signal, stopping: signal } as unknown as ToolContext;
  return {
    ...{ did: x.did, visited: x.visited, kept, missed },
    take: () => code.take(w, { ...at, source } as unknown as AtSite, tab, ctx, false),
    async prove(): Promise<void> {
      await code.prove(w, tab, ctx);
      assert.deepEqual(failed, []);
    },
  };
}

test('learned.void: the same steps are proved again on the live page once they have led nowhere, and not before', async () => {
  const proves = async (isVoid: boolean, page: Page = {}) => {
    const x = alone(page, { isVoid });
    await x.prove();
    return { kept: x.kept, did: x.did };
  };
  assert.deepEqual(await proves(false), { kept: [], did: [] }, 'what holds is not proved once more');
  const again = await proves(true);
  assert.deepEqual(again.did, NAMES, 'code has not gone the way again');
  assert.deepEqual(again.kept, [{ origin: SITE, steps: STEPS }]);
  const gone = await proves(true, { leads: (n) => (n === 'Search' ? { form: WWW } : {}) });
  assert.deepEqual(gone.kept, [], 'steps that lead elsewhere were kept');
});

test('learned.guest_only: where somebody is signed in code neither goes a way nor proves one, and a model looks', async () => {
  const tab = { id: 't1', as: { account: 'acc_1' } } as OpenTab;
  const x = alone({}, { isVoid: true, tab });
  assert.equal(await x.take().catch(() => 'it has tried'), null);
  assert.deepEqual([x.visited, x.did], [[], []], 'the page was touched');
  await x.prove();
  assert.deepEqual([x.visited, x.did, x.kept], [[], [], []], 'the page was touched');
});

test('learned.peers: beside another page of the site code goes no way and proves none, and its steps stay good', async () => {
  const KNOWN: { isShown?: true }[] = [{}, { isShown: true }];
  for (const how of KNOWN) {
    const x = alone({ isBeside: true }, { isVoid: true, ...how });
    assert.equal(await x.take().catch(() => 'it has tried'), null);
    await x.prove();
    assert.deepEqual([x.visited, x.did, x.kept], [[], [], []], 'the page was touched');
  }
});

test('learned.peers: a page that is just coming or going says nothing of the steps, so they stay good and a model looks', async () => {
  const x = alone({ hasStray: true }, { isVoid: false });
  const taken = await x.take();
  assert.deepEqual([taken?.is, x.did, x.missed], ['changed', [], []], 'the steps count as gone wrong');
  const changed = alone({ leads: () => ({ form: WWW }) }, { isVoid: false });
  await changed.take();
  assert.equal(changed.missed.length, 1, 'a page that has changed does count');
});
