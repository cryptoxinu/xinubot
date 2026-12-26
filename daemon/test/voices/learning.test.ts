import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Claim, MetricClaims } from '../../src/voices/claims.ts';
import { columnsWith } from '../support/canary.ts';
import { fakeModule } from '../support/fake-start.ts';
import { voicesStart } from '../support/voices-start.ts';

const WEEK = 7 * 86_400_000;
const mira = { handle: 'mira@holt.example', kind: 'to' };
const args = (brief: string, more = {}) => ({
  channel: 'mail',
  brief,
  subject: 'plan',
  recipients: [mira],
  ...more,
});

test('learning.three_agree: three edits that agree wait as one proposal, and nothing holds before the yes', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Mira Holt', handles: [mira.handle], audience: 'customer' });
  const rules = (): { id: string; change: JsonObject; source: JsonObject }[] =>
    x.store.readTx((r) =>
      r
        .prepare("SELECT id, change, source FROM proposals WHERE kind = 'voice_rule' AND state = 'open'")
        .all()
        .map((p) => ({
          id: String(p['id']),
          change: JSON.parse(String(p['change'])) as JsonObject,
          source: JSON.parse(String(p['source'])) as JsonObject,
        })),
    );
  const ivo = { handle: 'ivo@marsh.example', kind: 'to' };
  x.person({ name: 'Ivo Marsh', handles: [ivo.handle], audience: 'customer' });
  const edit = async (what: string, to = mira): Promise<void> => {
    // The writer has not learned a thing: it goes on as before.
    x.writes(`The ${what} comes tomorrow, as ever, and I will send it to you.`);
    const d = await x.draft({ ...args(`${what} comes tomorrow, as ever`), recipients: [to] });
    const { text } = x.card(d).body;
    await x.tap(d, { action: 'edit', rev: d.rev, text: text.replace(', as ever,', '') });
  };
  await edit('plan');
  await edit('report');
  await x.away(WEEK);
  assert.equal(rules().length, 0, 'two are no habit');
  await edit('key');
  await x.away(WEEK);
  assert.equal(rules().length, 0, 'three to one person are a habit with that person');
  await edit('letter', ivo);
  await x.away(WEEK);
  const [rule, ...more] = rules();
  assert.equal(more.length, 0);
  assert.deepEqual(rule?.change['banned'], ['as ever']);
  assert.equal((rule.source['events'] as string[]).length, 4);
  assert.equal(x.file('owner/voices/work-partner/CARD.md'), '');
  await x.away(WEEK);
  assert.equal(rules().length, 1, 'the same is not offered twice');
  await x.route('POST /proposals/{id}/resolve', { id: rule.id }, { clientOpId: 'y', accept: true });
  assert.match(x.file('owner/voices/work-partner/CARD.md'), /banned:[\s\S]*as ever/);
});

test('claims.figures: only an approved figure is stated without a mark, and it is kept with its date', async (t) => {
  const row: Claim = {
    recordId: 'rec_1',
    rev: 1,
    metric: 'revenue',
    period: 'November',
    value: '3.9',
    unit: 'million',
    asOf: '2026-12-01',
  };
  const port: MetricClaims = {
    approved: (space) => (space === 'work' ? [row] : []),
    check: (_, text, claims) => ({
      open: [...text.matchAll(/\d+\.\d+/g)].flatMap(([n]) =>
        claims.some((c) => c.value === n) ? [] : [{ text: n, why: 'differs' as const }],
      ),
    }),
  };
  const x = await voicesStart(t, {
    modules: [fakeModule('metrics', { wire: (h) => h.provide('metricClaims', port) })],
  });
  x.person({ name: 'Mira Holt', handles: [mira.handle], audience: 'customer' });
  x.writes('Revenue in November was 3.9 million, and the plan for December stands.');
  const good = await x.draft(args('tell them the revenue of November and that the plan stands'));
  assert.ok(!good.context.flags.includes('claim_open'), JSON.stringify(good.context.notes));
  assert.deepEqual((good.claims[0] as JsonObject)['asOf'], '2026-12-01');
  assert.match(x.wrote().user, /3\.9 million, as of 2026-12-01 \(approved figure\)/);
  x.writes('Revenue in November was 4.1 million, and the plan for December stands.');
  const bad = await x.draft(args('tell them the revenue of November, 4.1 million, and that the plan stands'));
  assert.ok(bad.context.flags.includes('claim_open'));
  assert.equal(x.card(bad).body.grantMaySend, false);
  x.writes({
    text: 'The plan for December stands, and I will write to you again.',
    missing: ['the date of the meeting'],
  });
  const open = await x.draft(args('say that the plan stands and when we meet'));
  assert.match(
    open.context.notes.find((n) => n.flag === 'claim_open')?.text ?? '',
    /the date of the meeting/,
  );
});

test('drafts.purge: a purge takes the words of a draft in every state, and a draft without words is over', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Mira Holt', handles: [mira.handle], audience: 'customer' });
  for (const state of ['open', 'prepared', 'handed_off', 'sent', 'discarded', 'expired']) {
    x.writes('The quokkatown plan comes tomorrow, and I will send it to you.');
    const d = await x.draft(args('the quokkatown plan comes tomorrow'));
    await x.tap(d, { action: 'edit', rev: 1, text: 'The quokkatown plan comes tomorrow.' });
    x.tx((tx) => tx.prepare('UPDATE drafts SET state = ? WHERE id = ?').run([state, d.id]));
    x.tx((tx) => x.port('drafts').purge(tx, d.id, 'tmb_1'));
    const [row] = x.store.readTx((r) => r.prepare('SELECT * FROM drafts WHERE id = ?').all([d.id]));
    assert.ok(!JSON.stringify(row).includes('quokkatown'), state);
    assert.equal(row?.['state'], ['open', 'prepared', 'handed_off'].includes(state) ? 'discarded' : state);
    assert.throws(() => x.port('drafts').get(d.id));
  }
  const d = await x.draft(args('the quokkatown plan comes tomorrow'));
  const p = x.port('purger');
  const { places } = await p.card([d.id], '');
  const g = await p.gather([d.id, ...places.map((i) => i.ref)]);
  const id = x.tx((tx) => p.begin(tx, g, false));
  await p.written(id);
  await p.idle();
  assert.deepEqual(
    columnsWith(x).filter((c) => /^(?:drafts|style_events)\./.test(c)),
    [],
  );
  assert.throws(() => x.port('drafts').get(d.id));
});

test('drafts.purge: the card goes with its draft, and the one from before it was opened again too', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Mira Holt', handles: [mira.handle], audience: 'customer' });
  x.writes('The plan comes tomorrow, and I will send it to you.');
  // The words stand in what was asked for alone, so the draft is found and its card is not.
  const d = await x.draft(args('the plan that quokkatown wants comes tomorrow'));
  await x.away(WEEK + 3_600_000);
  const old = x.card(d).id;
  const e = await x.tap(d, { action: 'reopen' });
  assert.notEqual(e.cardId, old);
  const p = x.port('purger');
  const g = await p.gather([d.id]);
  await p.written(x.tx((tx) => p.begin(tx, g, false)));
  await p.idle();
  const cards = x.store.readTx((r) =>
    r.prepare('SELECT id, state, body FROM cards WHERE id IN (?, ?)').all([old, e.cardId]),
  );
  assert.equal(cards.length, 2);
  for (const c of cards) {
    assert.doesNotMatch(String(c['body']), /The plan comes|mira@holt/);
    assert.notEqual(c['state'], 'open');
  }
  assert.throws(() => x.port('drafts').get(d.id));
});

test('drafts.target: another place is another revision, so no yes to the old one counts for it', async (t) => {
  const x = await voicesStart(t);
  const kim = { handle: '+12125550103', kind: 'to' };
  x.person({ name: 'Kim Vale', handles: [kim.handle], space: 'personal', audience: 'friend' });
  x.writes('See you on Sunday then, I bring the bread');
  const ask = { channel: 'text', brief: 'Sunday, I bring the bread', recipients: [kim] };
  const d = await x.draft(ask, { space: 'personal' });
  const told: string[] = [];
  x.port('drafts').onChange((_, one, change) => void told.push(`${one.rev} ${change}`));
  // The voice is the same with it, so nothing but the look follows.
  const friend = { action: 'audience', scope: 'thread', audience: 'friend' };
  const same = await x.tap(d, friend);
  assert.deepEqual([same.rev, told], [1, []], 'the same place is no change');
  x.channel.members = 'two more';
  const moved = await x.tap(d, friend);
  assert.equal((moved.target as { membersDigest: string }).membersDigest, 'two more');
  assert.deepEqual([moved.rev, x.card(d).body.rev, told], [2, 2, ['1 edit']]);
});
