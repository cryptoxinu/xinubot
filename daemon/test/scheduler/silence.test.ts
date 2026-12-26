import assert from 'node:assert/strict';
import { test } from 'node:test';
import { silenceModule } from '../../src/scheduler/silence-module.ts';
import { mcp } from '../fakes/fixture-tools.ts';
import { rest } from '../support/engine-start.ts';
import { calls, says } from '../support/loop-lab.ts';
import { DAY, mandateLab } from '../support/mandate-lab.ts';
import { reasonOf, settled } from '../support/race.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const HOUR = DAY / 24;

test('silence.72h: after three days without the owner nothing goes out, whatever was allowed and when', async (t) => {
  const lab = await mandateLab(t, { more: [{ module: silenceModule(), whenPaused: true }] });
  const { p } = lab;
  const event = () => mcp(p.mail, { start: p.clock.now() });
  const { tool, operation } = event();
  await lab.made({
    ...{ everyday: true, awayDays: 30 },
    add: [lab.thread('th-1'), { tool, operation, subject: { kind: 'account', account: p.mail } }],
  });
  const w = await p.atWork({ attended: 0, source: 'automation' });
  /** What was allowed in time, and is not sent yet. */
  const allowed = async () => {
    const ids: string[] = [];
    for (const call of [lab.replyIn('th-1', `At ${p.clock.now()}`), event()]) {
      const { decision, action } = await p.propose(w.ctx, call);
      assert.equal(decision.answer, 'allow', JSON.stringify(decision));
      ids.push(action?.id ?? assert.fail());
    }
    return ids;
  };
  p.clock.set(71 * HOUR);
  for (const id of await allowed()) assert.equal((await p.send(w.ctx, id)).state, 'confirmed');
  assert.equal(p.service.done.length, 2);
  p.clock.set(HOUR / 2);
  const late = await allowed();
  p.clock.set(0.7 * HOUR);
  // A device that is in touch, with nobody who looks at it, is no sign of the owner.
  p.tx((x) => x.prepare('UPDATE devices SET last_seen_at = ?').run([p.clock.now()]));
  for (const id of late)
    assert.equal(reasonOf(await settled(() => p.send(w.ctx, id))), 'policy_blocked', 'allowed in time');
  p.clock.set(0.8 * HOUR);
  for (const call of [lab.replyIn('th-1', 'Late'), event()]) assert.equal(await lab.answer(w, call), 'block');
  await rest();
  assert.equal(p.service.done.length, 2);
  assert.equal(p.cards('notice').filter((c) => c.body['code'] === 'silence_limit').length, 1);
});

test('silence.72h: a message, an answer, a card that was looked at and a decision are signs, and a sync is none', async (t) => {
  const x = await wholeDaemon(t, [
    says('Hello.'),
    calls({
      name: 'tool_call',
      args: {
        ...{ op: 'call', name: 'schedule', operation: 'create' },
        args: {
          automation: {
            ...{ name: 'Page', slug: 'page', prompt: 'Write three lines.', why: 'It is a daily piece.' },
            trigger: { kind: 'cron', expr: '0 21 * * *', tz: 'owner' },
          },
        },
      },
    }),
    says('It is there.'),
  ]);
  assert.equal(await x.host.need('scheduler'), 'ready');
  const thread = await x.thread();
  const acted = (): unknown =>
    x.rows('SELECT last_owner_act_at AS at FROM devices WHERE id = ?', x.phone.id)[0]?.['at'];
  /** Whether this is a sign. The clock goes on first, so that each sign has a time of its own. */
  const isSign = async (act: () => Promise<unknown>): Promise<boolean> => {
    x.later(60_000);
    const before = acted();
    await act();
    return acted() !== before;
  };
  const card = (kind: string): string =>
    String(
      x.rows('SELECT id FROM cards WHERE kind = ? AND state = ? ORDER BY id DESC', kind, 'open')[0]?.['id'],
    );
  assert.equal(await isSign(() => x.ask(thread, 'Hello')), true, 'a message');
  assert.equal(await isSign(() => x.phone.sync()), false, 'a sync');
  assert.equal(await isSign(() => x.phone.call('GET', '/automations')), false, 'reading');
  assert.equal(await x.ask(thread, 'Plan the page.'), 'needs_owner');
  assert.equal(
    await isSign(() => x.phone.change('POST', `/cards/${card('approval')}/seen`)),
    true,
    'looked at',
  );
  assert.equal(await isSign(() => x.approve()), true, 'a decision');
  const from = { threadId: thread, createdBy: 'engine' } as const;
  const body = { code: 'x', text: 'A word.', actions: ['ack' as const] };
  x.store.tx((tx) => void tx.putCard({ ...from, kind: 'notice', labels: NO_LABELS, body }));
  assert.equal(await isSign(() => x.phone.answer(card('notice'), { action: 'ack' })), true, 'an answer');
});
