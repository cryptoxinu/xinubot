import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Gate } from '../../src/gateway/push/gate.ts';
import type { AttentionItem } from '../../src/gateway/push/types.ts';
import { putCard, question } from '../support/cards.ts';
import { pushLab } from '../support/push-lab.ts';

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
