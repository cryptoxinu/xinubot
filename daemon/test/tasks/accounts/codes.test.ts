import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Judged } from '../../../src/browser/page/tab.ts';
import type { Browser } from '../../../src/browser/service.ts';
import { codeState } from '../../../src/tasks/accounts/applied.ts';
import { XinuError } from '../../../src/errors.ts';
import type { PageLine } from '../../../src/tasks/lookup/page.ts';
import type { ToolContext } from '../../../src/tools/types.ts';
import { TypedCodes, fieldSink, planField } from '../../../src/vault/sinks/page.ts';
import { type KeptItem, PAGE_FIELD } from '../../../src/vault/use/items.ts';
import { CODE, lookupLab, pageOf } from '../../support/lookup-lab.ts';

// A code of the owner: whether a place took it is read off its page, and it goes into its own site alone (rules 72 to 78).

const RONDO = 'https://rondo.example';
const ITEM = 'itm_01JZ0000000000000000000001';
const line = (said: string, role = 'text'): PageLine => ({ depth: 0, role, said });
const state = (o: Partial<Parameters<typeof codeState>[0]>) =>
  codeState({ isTyped: true, lines: [], before: [], offers: [], open: [], ...o });

test('code-dropped: a rate counts as one with the code only by a line that came with the search', () => {
  const sign = { has: 'Company rate applied' };
  const taken = line('Company rate applied: [vault: code]');
  assert.equal(state({ sign, lines: [taken] }), 'yes');
  assert.equal(state({ sign, lines: [taken], isTyped: false }), 'no', 'nobody typed one');
  assert.equal(state({ sign, lines: [taken], before: ['company rate applied: [vault: code]'] }), 'unknown');
  assert.equal(
    state({ sign, lines: [line('Company rate applied', 'textbox')] }),
    'unknown',
    'a field says nothing',
  );
  assert.equal(state({ lines: [taken] }), 'unknown', 'no line was named');
  assert.equal(state({ sign, lines: [taken, line('This company code is not valid')] }), 'no');
});

const SOURCE = {
  ...{ id: 'rondo', label: 'Rondo', origin: RONDO, items: [ITEM] },
  route: 'browser' as const,
};
const READS = {
  source: 'Rondo',
  kind: 'Cars',
  row: { role: 'listitem' },
  cells: { total: { label: 'Total' } },
};
const STEPS: [string, string][] = [['rondo', 'Cars at Rondo with my company code']];

test('no-value-anywhere: with a code in the page neither the rows nor the answer hold it, and no picture is kept', async (t) => {
  const d = lookupLab(t, { sources: [SOURCE], steps: STEPS });
  d.keepsCode(ITEM, RONDO);
  d.guests.set('rondo.example', () => pageOf('Total 180 EUR', `Rate for ${CODE}: Total 170 EUR`));
  const run = d.run();
  const opened = JSON.stringify(await d.does(run, 'open', { source: 'Rondo' }));
  assert.ok(opened.includes(ITEM) && opened.includes('vault.use'), opened);
  d.typesCode(run, 'rondo');
  const read = JSON.stringify(await d.does(run, 'read', { ...READS, codeSign: { has: 'Rate for' } }));
  const rows = JSON.stringify(d.store.readTx((r) => r.prepare('SELECT * FROM task_offers').all()));
  for (const [where, text] of Object.entries({ read, rows })) assert.ok(!text.includes(CODE), where);
  assert.ok(rows.includes('"capture":null'), rows);
  assert.equal(d.lines(run)['Rondo']?.includes('with'), false, 'nothing says that it was used without one');
});

test('code-dropped: without one the rows say so, and they are looked up anew once there is one', async (t) => {
  const d = lookupLab(t, { sources: [SOURCE], steps: STEPS });
  d.guests.set('rondo.example', () => pageOf('Total 180 EUR'));
  const run = d.run({ place: 'Lisbon' });
  await d.does(run, 'open', { source: 'Rondo' });
  await d.does(run, 'read', READS);
  d.typed(run, 'rondo', [{ input: 'place', text: 'Lisbon' }]);
  assert.match(d.said(run), /180 EUR, without your code/);
  assert.match(d.lines(run)['Rondo'] ?? '', /^Done · 1 car without your code/);
  await d.does(run, 'open', { source: 'Rondo' });
  assert.equal(d.visits.length, 1, 'the same rows answer');
  d.keepsCode(ITEM, RONDO);
  await d.does(run, 'open', { source: 'Rondo' });
  assert.equal(d.visits.length, 2);
});

const judged = (o: { origin?: string; role?: string; inputType?: string } = {}): Judged =>
  ({
    ...{ origin: o.origin ?? RONDO, class: 'write' },
    line: { role: o.role ?? 'textbox', name: 'Company code' },
    facts: { takesText: true, ...(o.inputType === undefined ? {} : { inputType: o.inputType }) },
  }) as unknown as Judged;
const played = (
  now: () => Judged,
  typed: string[] = [],
  kept: unknown[] = [],
  requireAlone: (tab: unknown, origin: string) => void = () => undefined,
): Browser =>
  ({
    tabs: { get: () => ({ id: 'lse_1' }) },
    judged: now,
    labelsOf: () => ({}),
    requireAlone,
    carry: (_: unknown, o: { act: { text: string }; only?: string; check: (j: Judged) => void }) =>
      Promise.try(() => {
        kept.push(o.only);
        o.check(now());
        o.check(now());
        typed.push(o.act.text);
        return { outcome: 'done' };
      }),
  }) as unknown as Browser;
const KEPT: Pick<KeptItem, 'kind' | 'places'> = {
  ...{ kind: 'code', places: [{ kind: 'site', origin: RONDO }] },
};
const AT = { tab: 'lse_1', snapshotId: 's1', ref: 'e3' };

test('code-own-site: a code is typed only at its own site, only into a field, and only a code', () => {
  const plan = (now: Judged, kept = KEPT) =>
    planField(
      played(() => now),
      AT,
      kept,
      'run_1',
    );
  assert.deepEqual(plan(judged()).place, { kind: 'service', origin: RONDO, field: PAGE_FIELD });
  const no = { code: 'policy_blocked' };
  assert.throws(() => plan(judged({ origin: 'https://rondo.example.partner.example' })), no);
  assert.throws(() => plan(judged({ role: 'button' })), no);
  assert.throws(() => plan(judged({ inputType: 'password' })), no);
  assert.throws(() => plan(judged(), { ...KEPT, kind: 'login' }), no);
  // Beside a tab that could take it along nobody is asked for it.
  const asked: string[] = [];
  const crowded = played(
    () => judged(),
    [],
    [],
    (_, origin) => {
      asked.push(origin);
      throw new XinuError('policy_blocked', 'another tab');
    },
  );
  assert.throws(() => planField(crowded, AT, KEPT, 'run_1'), no);
  assert.deepEqual(asked, [RONDO]);
});

test('code-own-site: a page that changed its field right before the letters gets none', async () => {
  const signal = new AbortController().signal;
  const ctx = { runId: 'run_1', signal, stopping: signal } as unknown as ToolContext;
  const [codes, letters] = [new TypedCodes(), [] as string[]];
  let looks = 0;
  const sending: string[] = [];
  const now = (): Judged => judged((looks += 1) === 3 ? { origin: 'https://other.example' } : {});
  const browser = played(now, letters);
  const field = planField(browser, AT, KEPT, 'run_1');
  const give = (b: Browser) =>
    fieldSink(b, field, KEPT, codes, ctx)(new TextEncoder().encode(CODE), () => sending.push('sent'));
  await assert.rejects(give(browser), { code: 'policy_blocked' });
  assert.deepEqual([letters, sending, codes.isIn('run_1', 'lse_1')], [[], [], false]);

  const kept: unknown[] = [];
  const said = await give(played(() => judged(), letters, kept));
  assert.deepEqual([letters, sending], [[CODE], ['sent']]);
  assert.deepEqual(kept, [RONDO], 'the tab is not kept to the site of the code');
  assert.ok(!JSON.stringify(said).includes(CODE));
  // The search with it is still a search, for this run and this site alone.
  assert.equal(codes.isIts('run_1', RONDO, CODE), true);
  assert.equal(codes.isIts('run_1', 'https://other.example', CODE), false);
  assert.equal(codes.isIts('run_2', RONDO, CODE), false);
  codes.over('run_1');
  assert.equal(codes.isIts('run_1', RONDO, CODE), false);
});

test('code-signed-in: where the owner is signed in no code is offered, and the rows say that they are without one', async (t) => {
  const d = lookupLab(t, {
    sources: [SOURCE],
    steps: [['rondo', 'Cars at Rondo with my company code, I sign in there myself']],
  });
  const account = `acc_${'1'.padStart(26, '0')}`;
  d.keepsCode(ITEM, RONDO);
  d.isSignedIn(account);
  d.chooses(() => ({ account }));
  d.members.set('rondo.example', () => pageOf('Total 180 EUR'));
  const run = d.run();
  const opened = JSON.stringify(await d.does(run, 'open', { source: 'Rondo', signIn: true }));
  assert.equal(d.visits.at(-1), 'member rondo.example');
  assert.ok(!opened.includes(ITEM) && !opened.includes('vault.use'), opened);
  assert.match(opened, /no code is typed/);
  await d.does(run, 'read', READS);
  assert.match(d.said(run), /without your code/);
});
