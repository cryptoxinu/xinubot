import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DAY, hold, mandateLab } from '../../support/mandate-lab.ts';

test('mandate.shrink: less needs the device alone, and nothing that adds or raises goes this way', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const id = await lab.made({
    add: [
      ...[lab.thread('th-1', { perDay: 5 }), lab.thread('th-2', { covers: ['same_text'], sameText: 20 })],
      { tool: 'fixture_other', operation: 'do', subject: { kind: 'job', bot: 'primary', name: 'news' } },
    ],
  });
  const [first, second, third] = lab.view(id).terms.map((x) => x.grant.grantId);
  assert.ok(first !== undefined && second !== undefined && third !== undefined);
  const { awayDays, notAfter } = lab.view(id);
  const wider = {
    'a term used more': { terms: [{ grantId: first, perDay: 6 }] },
    'a number where there is none': { terms: [{ grantId: third, perDay: 1 }] },
    'one text to more people': { terms: [{ grantId: second, sameText: 21 }] },
    'more money for a day': { modelDayMicro: 5_000_001 },
    'more money for a month': { modelMonthMicro: 50_000_001 },
    'more days away': { awayDays: awayDays + 1 },
    'a later end': { notAfter: notAfter + 1 },
  };
  for (const [what, less] of Object.entries(wider)) {
    await assert.rejects(lab.shrink(id, less), { code: 'needs_approval' }, what);
    // One thing more spoils the rest, too.
    await assert.rejects(lab.shrink(id, { modelDayMicro: 1, ...less }), { name: 'XinuError' }, what);
    assert.equal(lab.view(id).revision, 1);
  }
  await assert.rejects(lab.shrink(id, {}), { code: 'invalid_argument' });
  await assert.rejects(lab.shrink(id, { awayDays: 0 }), { code: 'invalid_argument' });
  await assert.rejects(lab.shrink(id, { notAfter: p.clock.now() - 1 }), { code: 'invalid_argument' });
  await assert.rejects(lab.shrink(id, { remove: [p.newId('grt')] }), { code: 'not_found' });
  await assert.rejects(lab.shrink(id, { baseRevision: 0, awayDays: 1 }), { code: 'conflict' });

  const w = await lab.bound(id);
  hold(w.ctx, 2_000_000);
  await assert.rejects(
    lab.shrink(id, { modelDayMicro: 1_999_999 }),
    { code: 'invalid_argument' },
    'what is held has gone out already',
  );
  const answer = await lab.shrink(id, {
    ...{ modelDayMicro: 2_000_000, awayDays: 1, notAfter: notAfter - DAY },
    ...{ terms: [{ grantId: first, perDay: 1 }], remove: [second, third] },
  });
  assert.deepEqual([answer.revision, answer.state], [2, 'in_force']);
  const now = lab.view(id);
  assert.deepEqual(
    [now.balance.modelDayMicro, now.awayDays, now.notAfter, now.terms.length, now.terms[0]?.leftToday],
    [2_000_000, 1, notAfter - DAY, 1, 1],
  );
  assert.equal(await lab.answer(w, lab.replyIn('th-1')), 'allow', 'what is left still counts');
  assert.equal(await lab.answer(w, lab.replyIn('th-2')), 'ask');
  assert.equal((await p.act(w.ctx, lab.replyIn('th-1'))).action?.state, 'confirmed');
  assert.equal(await lab.answer(w, lab.replyIn('th-1', 'Again')), 'ask', 'once a day');
  await w.end();

  await lab.stop(id);
  await assert.rejects(lab.shrink(id, { awayDays: 1 }), { code: 'conflict' });
});
