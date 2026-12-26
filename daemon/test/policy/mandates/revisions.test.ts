import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DAY, mandateLab } from '../../support/mandate-lab.ts';

const STALE = { code: 'conflict', details: { reason: 'stale' } };
const isStale = (e: unknown): boolean => {
  const { code, details } = e as { code: string; details?: { reason?: string } };
  return code === STALE.code && details?.reason === STALE.details.reason;
};

test('mandate.revisions: nothing is signed over a revision that has passed', async (t) => {
  await t.test('two edits from the same sheet', async (t) => {
    const lab = await mandateLab(t);
    const id = await lab.made({ add: [lab.thread('th-1')] });
    const [one, two] = [
      await lab.stage({ mandateId: id, add: [lab.thread('th-2')] }),
      await lab.stage({ mandateId: id, add: [lab.thread('th-3')] }),
    ];
    const late = lab.sign(two);
    await lab.confirm(lab.sign(one));
    await assert.rejects(lab.confirm(late), isStale);
    // What waits was drawn again over the sheet of now, and holds both.
    const again = (await lab.all()).waiting.find((x) => x.pendingId === two.pendingId);
    assert.deepEqual([again?.baseRevision, again?.terms.length], [2, 3]);
    await lab.confirm(lab.sign(again ?? two));
    assert.deepEqual([lab.view(id).revision, lab.view(id).terms.length], [3, 3]);
  });

  await t.test('a renewal, while a term goes by the old route', async (t) => {
    const lab = await mandateLab(t);
    const { p } = lab;
    const id = await lab.made({ add: [lab.thread('th-1'), lab.thread('th-2')] });
    p.clock.set(84 * DAY);
    p.tx((t) => p.port('grants').revoke(t, lab.view(id).terms[1]?.grant.grantId ?? '', 'owner'));
    const [card] = p.cards('mandate').filter((c) => c.state === 'open');
    assert.ok(card !== undefined, 'what ends within a week is offered');
    const due = (await lab.all()).waiting[0] ?? assert.fail('it waits');
    assert.deepEqual([due.why, due.terms.length], ['renewal', 1]);
    const old = lab.sign(due);
    await p.route('POST /grants/{id}/revoke', {
      params: { id: due.terms[0]?.replaces ?? due.terms[0]?.grant.grantId ?? '' },
      body: {},
    });
    await assert.rejects(lab.confirm(old), { name: 'XinuError' });
    const { state, why } = lab.view(id);
    assert.deepEqual([state, why], ['suspended', 'no_terms'], 'a sheet whose last term went');
  });

  await t.test('a stop while a sheet is open', async (t) => {
    const lab = await mandateLab(t);
    const id = await lab.made();
    const offer = await lab.stage({ mandateId: id, add: [lab.thread('th-2')] });
    await lab.stop(id);
    await assert.rejects(lab.confirm(lab.sign(offer)), { name: 'XinuError' });
    assert.equal(lab.view(id).state, 'stopped');
    assert.equal((await lab.all()).waiting.length, 0);
    await assert.rejects(lab.stage({ mandateId: id, add: [lab.thread('th-2')] }), { code: 'conflict' });
  });

  await t.test('what was signed is never changed', async (t) => {
    const lab = await mandateLab(t);
    const id = await lab.made({ add: [lab.thread('th-1'), lab.thread('th-2')] });
    const bodies = () =>
      lab.p.read((r) => [
        r.prepare('SELECT body, signature FROM mandates WHERE id = ?').get([id]),
        r.prepare('SELECT id, body, signature FROM grants ORDER BY id').all([]),
      ]);
    const before = JSON.stringify(bodies());
    await lab.shrink(id, { awayDays: 1, terms: [], remove: [lab.view(id).terms[0]?.grant.grantId ?? ''] });
    await lab.shrink(id, { modelDayMicro: 1 });
    assert.equal(lab.view(id).revision, 3);
    await lab.stop(id);
    assert.equal(JSON.stringify(bodies()), before);
    const told = lab.p.events('mandate.changed').map((e) => [e['revision'], e['state']]);
    assert.deepEqual(told, [
      [1, 'in_force'],
      [2, 'in_force'],
      [3, 'in_force'],
      [4, 'stopped'],
    ]);
  });

  await t.test('a row that says more than its signature allows nothing', async (t) => {
    const lab = await mandateLab(t);
    const { p } = lab;
    const id = await lab.made();
    const w = await lab.bound(id);
    const row = p.read((r) => r.prepare('SELECT * FROM mandates WHERE id = ?').get([id])) ?? {};
    const wider: [string, string | number][] = [
      ['not_after', p.clock.now() + 360 * DAY],
      ['away_days', 300],
      ['balance', '{"modelDayMicro":900000000,"modelMonthMicro":900000000}'],
      ['purpose', 'Anything.'],
      ['space', 'personal'],
      ['key_id', 'key-0'],
      ['body', '{}'],
    ];
    assert.equal(await lab.answer(w, lab.replyIn('th-1')), 'allow');
    for (const [column, value] of wider) {
      const set = (v: unknown): void =>
        p.tx((t) => void t.prepare(`UPDATE mandates SET ${column} = ? WHERE id = ?`).run([v as string, id]));
      set(value);
      assert.notEqual(await lab.answer(w, lab.replyIn('th-1')), 'allow', column);
      set(row[column]);
    }
  });
});

test('mandate.revisions: a renewal', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const ids = [
    await lab.made({ purpose: 'The first.', add: [lab.thread('th-1', { perDay: 5 })] }),
    await lab.made({ purpose: 'The second.', add: [lab.thread('th-2')] }),
  ];
  const upkeep = (): void => p.tx((t) => (lab.m as unknown as { upkeep(t: unknown): void }).upkeep(t));
  const open = () => p.cards('mandate').filter((c) => c.state === 'open');
  p.clock.set(80 * DAY);
  upkeep();
  assert.equal(open().length, 0, 'not yet');
  const w = await lab.bound(ids[0] ?? '');
  assert.equal((await p.act(w.ctx, lab.replyIn('th-1'))).action?.state, 'confirmed');
  await w.end();
  p.clock.set(3.5 * DAY);
  upkeep();
  upkeep();
  assert.equal(open().length, 1, 'one card for all of them');
  const { waiting } = await lab.all();
  assert.deepEqual(
    waiting.map((x) => [x.why, x.sheet.mandateId]).sort(),
    ids.map((id) => ['renewal', id]).sort(),
  );
  const [first] = waiting.filter((x) => x.sheet.mandateId === ids[0]);
  assert.ok(first !== undefined);
  assert.ok(first.sheet.notAfter - p.clock.now() <= 90 * DAY, 'as long as before');
  await lab.confirm(lab.sign(first));
  const [term] = lab.view(ids[0] ?? '').terms;
  assert.deepEqual([term?.uses, term?.grant.perDay], [1, 5], 'its counts go on');
  // The other is put away, and does not come back for the same end.
  const [card] = open();
  p.tx((t) => {
    (lab.m as unknown as { putAway(t: unknown, id: string, by: string): void }).putAway(
      ...([t, card?.id ?? '', p.phone.deviceId] as const),
    );
    t.updateCard(card?.id ?? '', { state: 'dismissed' });
  });
  upkeep();
  assert.equal(open().length, 0);
  p.clock.set(7 * DAY);
  upkeep();
  const { state, why } = lab.view(ids[1] ?? '');
  assert.deepEqual([state, why], ['suspended', 'time'], 'over by its own date');
  assert.equal(open().length, 1, 'and offered once more, now that the work has stopped');
  assert.equal(lab.view(ids[0] ?? '').state, 'in_force');
});
