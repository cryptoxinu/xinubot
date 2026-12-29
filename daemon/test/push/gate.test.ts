import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { DraftCard } from '@xinu/proto';
import { Gate } from '../../src/gateway/push/gate.ts';
import type { AttentionItem } from '../../src/gateway/push/types.ts';
import { putCard, question } from '../support/cards.ts';
import { pushLab } from '../support/push-lab.ts';
import { sample } from '../support/routes.ts';

const item = (kind: string, more: Partial<AttentionItem> = {}): AttentionItem => ({
  ...{ id: 'x', bot: 'primary', space: 'work', kind, subject: 'card:x', asked: true },
  ...more,
});

test('attention: what waits for the owner is urgent, news is not, and the rest is a card', () => {
  const gate = new Gate(() => 5);
  const of = (kind: string, code?: string): string =>
    gate.offer(item(kind, code === undefined ? {} : { class: code })).channel;
  assert.deepEqual(
    ['approval', 'question', 'draft', 'challenge', 'sign_in', 'reminder', 'answer', 'result', 'digest'].map(
      (k) => of(k),
    ),
    ['urgent', 'urgent', 'urgent', 'urgent', 'urgent', 'urgent', 'notify', 'notify', 'card'],
  );
  assert.deepEqual(
    [
      ...['audit_broken', 'budget_reached', 'long_work_waits', 'held_summary', 'away_report'],
      ...['connection_broke', 'update_safety', 'update_rest_waits', 'date_near', 'connect_offer'],
      ...['outcome_not_done', 'outcome_done'],
    ].map((c) => of('notice', c)),
    ['urgent', ...Array.from({ length: 7 }, () => 'notify'), 'card', 'card', 'notify', 'card'],
  );
  const stopped = item('notice', { class: 'outcome_not_done', isStopped: true });
  assert.equal(gate.offer(stopped).channel, 'card');
  assert.equal(gate.offer({ ...stopped, class: 'audit_broken' }).channel, 'urgent');
});

test('attention: what the owner said is asked first, and can only take the sound away', () => {
  const gate = new Gate(() => 5);
  const heard: string[] = [];
  gate.lower((i, asked) => {
    heard.push(`${i.kind} ${asked}`);
    return i.id === 'less';
  });
  gate.install((i, level) => (i.id === 'held' ? { as: 'card' } : { as: 'send', level }));
  const of = (id: string, kind = 'result'): string => gate.offer(item(kind, { id })).channel;
  assert.deepEqual([of('less'), of('other'), of('held')], ['card', 'notify', 'card']);
  assert.equal(of('any', 'digest'), 'card', 'a card stays one, and nobody is asked');
  assert.deepEqual(heard, ['result notify', 'result notify', 'result notify']);
  assert.throws(() => gate.lower(() => false), { code: 'conflict' });
});

test('attention: while nothing knows the hours and limits of the owner, only what they wait for goes out', () => {
  const gate = new Gate(() => 5);
  const as = (kind: string, more: Partial<AttentionItem> = {}): string =>
    gate.ask(item(kind, { asked: false, ...more })).as;
  assert.deepEqual(
    ['approval', 'challenge', 'sign_in', 'device', 'question', 'draft', 'reminder', 'result', 'digest'].map(
      (k) => as(k),
    ),
    ['send', 'send', 'send', 'send', 'hold', 'hold', 'hold', 'hold', 'card'],
  );
  assert.deepEqual(
    ['audit_broken', 'credit_low', 'held_summary'].map((c) => as('notice', { class: c })),
    ['send', 'hold', 'hold'],
  );
  assert.equal(as('question', { asked: true }), 'send');
  assert.equal(as('notice', { class: 'outcome_not_done', asked: true }), 'hold');
});

test('attention: one gate of a later part decides over every card, those of a tool too', async (t) => {
  const asked: string[] = [];
  const x = await pushLab(t, {
    gate(i, level, now) {
      asked.push(`${i.kind} ${level}`);
      return i.kind === 'question' ? { as: 'hold', until: now + 60_000 } : { as: 'send', level };
    },
  });
  // Of its own pairing it was asked before.
  asked.length = 0;
  putCard(x.g, x.g.thread(), question());
  await x.calm();
  assert.equal(x.apple.alerts.length, 0);
  await x.g.clock.advance(60_000);
  await x.told(1);
  assert.deepEqual(asked, ['question time_sensitive']);
  assert.throws(() => x.g.host.port('attention').install(() => ({ as: 'card' })), { code: 'conflict' });
});

test('attention.single_path: nothing outside the folder of the sender sends a push itself', () => {
  const others = globSync('daemon/src/**/*.ts')
    .filter((f) => !f.startsWith('daemon/src/gateway/push/'))
    .filter((f) =>
      /\bPushSender\b|push\/sender\.ts|\b(?:port|optional)\('push'\)/.test(readFileSync(f, 'utf8')),
    );
  assert.deepEqual(others, []);
});

test('attention: a draft that comes to wait for the owner’s word on who writes is told of then, and once', async (t) => {
  let waits = false;
  const x = await pushLab(t, {
    wire: (h) =>
      h.extend('attention', (a) =>
        a.install((i, level) => (i.kind === 'draft' && waits ? { as: 'send', level } : { as: 'card' })),
      ),
  });
  const threadId = x.g.thread();
  const body = sample<DraftCard>('DraftCard');
  const card = putCard(x.g, threadId, { kind: 'draft', body });
  const context = (c: object): void =>
    x.g.host.store.tx((tx) => {
      tx.prepare('UPDATE drafts SET context = ? WHERE card_id = ?').run([JSON.stringify(c), card]);
      tx.updateCard(card, { body: { ...body, notSent: JSON.stringify(c).slice(0, 80) } });
    });
  x.g.host.store.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO drafts (id, card_id, thread_id, run_id, intent_id, bot, space, channel, account_id, target, text_blob,
           with_signature, language, claims, voice, voice_version, voice_reason, exemplar_ids, model, model_revision,
           lint_version, lint, state, edited_at, rev, created_at)
         VALUES (?, ?, ?, 'run', 'msg', 'primary', 'work', 'mail', 'acc', '{}', 'b', 0, 'en', '[]', 'v', 1, 'r', '[]', 'm',
           '1', 1, '[]', 'open', 0, 1, 0)`,
      )
      .run([`drf_${'0'.repeat(26)}`, card, threadId]),
  );
  waits = true;
  context({ toGo: { since: 1 } });
  await x.calm();
  assert.equal(x.apple.alerts.length, 0, 'it is on its way as any other');
  context({ toGo: { since: 1 }, takenOver: true });
  await x.calm();
  assert.equal(x.apple.alerts.length, 0, 'they have taken the talk over themself');
  for (const asksWho of ['Are you a bot?', 'Are you a robot?']) context({ toGo: { since: 1 }, asksWho });
  const [said, ...more] = await x.told(1);
  assert.deepEqual([said?.kind, said?.cardId, more], ['draft', card, []]);
});

test('attention: the question who is writing speaks also while nothing knows the hours of the owner, and no other of a bot', () => {
  const gate = new Gate(() => 5);
  const of = (more: Partial<AttentionItem>): string =>
    gate.offer(item('question', { asked: false, ...more })).channel;
  assert.deepEqual([of({ class: 'who_writes' }), of({})], ['urgent', 'notify']);
});
