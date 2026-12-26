import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DAY, LEE, SAM, mandateLab } from '../../support/mandate-lab.ts';

const TOMB = 'tmb_01JZ0000000000000000000001';

test('mandate.purge: a sheet that names somebody who is forgotten rests, and no word of them stays', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const both = await lab.made({
    purpose: 'Answers about lunch.',
    add: [lab.thread('th-1'), lab.thread('th-2', { to: [LEE] })],
  });
  const other = await lab.made({ purpose: 'Answers Lee.', add: [lab.thread('th-3', { to: [LEE] })] });
  const written = await lab.made({
    purpose: `Whatever ${SAM.toUpperCase()} asks.`,
    add: [lab.thread('th-4', { to: [LEE] })],
  });
  const stopped = await lab.made({ purpose: 'Is over.', add: [lab.contact(SAM)] });
  await lab.stop(stopped);
  // Never signed, so no mandate knows of it yet.
  await lab.stage({ purpose: 'Waits.', add: [lab.contact(SAM)] });
  const kept = await lab.stage({ purpose: 'Waits too.', add: [lab.contact(LEE)] });
  const w = await lab.bound(both);
  assert.equal(await lab.answer(w, lab.replyIn('th-2', 'x', [LEE])), 'allow');

  p.tx((tx) => {
    lab.m.purge(tx, { handles: [SAM] }, TOMB);
  });
  assert.deepEqual(
    (await lab.all()).waiting.map((x) => [x.why, x.sheet.mandateId, x.terms.length]),
    [
      ['new', kept.sheet.mandateId, 1],
      ['restore', both, 1],
    ],
    'what else it allowed is offered again, for a new signature',
  );
  const state = (id: string) => {
    const row = p.read((r) => r.prepare('SELECT state, state_reason FROM mandates WHERE id = ?').get([id]));
    return [row?.['state'], row?.['state_reason']];
  };
  assert.deepEqual(state(both), ['suspended', 'purged']);
  assert.deepEqual(state(written), ['ended', 'purged'], 'its text named them, so it cannot come back');
  assert.equal(state(stopped)[0], 'stopped');
  assert.equal(lab.view(other).state, 'in_force');
  assert.equal(await lab.answer(w, lab.replyIn('th-2', 'x', [LEE])), 'ask', 'nothing of it counts now');
  for (const table of ['mandates', 'grants', 'mandate_drafts']) {
    const rows = JSON.stringify(p.read((r) => r.prepare(`SELECT * FROM ${table}`).all()));
    assert.equal(rows.toLowerCase().includes(SAM), false, table);
  }
  // Twice does no more than once.
  const before = lab.view(other).revision;
  p.tx((tx) => {
    lab.m.purge(tx, { handles: [SAM] }, TOMB);
  });
  assert.equal(lab.view(other).revision, before);
});

test('mandate.purge: a sheet that only has the letters of the name in it stays as it is', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const id = await lab.made({ purpose: 'Answers about lunch and robots.' });
  const waits = await lab.stage({ purpose: 'Orders lunch.', add: [lab.thread('th-2')] });
  const w = await lab.bound(id);
  // Each of these is a word of the signed form, or part of one in the text.
  for (const handle of ['bot', 'purpose', 'unch', 'work'])
    p.tx((x) => {
      lab.m.purge(x, { handles: [handle] }, TOMB);
    });
  assert.deepEqual(
    [lab.view(id).state, lab.view(id).purpose],
    ['in_force', 'Answers about lunch and robots.'],
  );
  assert.ok((await lab.all()).waiting.some((x) => x.pendingId === waits.pendingId));
  assert.equal(await lab.answer(w, lab.replyIn('th-1')), 'allow');
});

test('mandate.purge: one whose text named them ends with its terms, its runs and all that stands on it', async (t) => {
  const stopped: string[] = [];
  const lab = await mandateLab(t, {
    wire: (h) => h.extend('mandates', (m) => m.onStop((_, id) => void stopped.push(id))),
  });
  const { p } = lab;
  const id = await lab.made({ purpose: 'Whatever Lee-Ann asks.' });
  const w = await lab.bound(id);
  const waits = await p.propose(w.ctx, lab.replyIn('th-8'));
  p.tx((x) => {
    lab.m.purge(x, { handles: ['lee-ann'] }, TOMB);
  });
  const terms = p.read((r) => r.prepare('SELECT state FROM grants WHERE mandate_id = ?').all([id]));
  assert.deepEqual(
    terms.map((x) => x['state']),
    ['revoked'],
  );
  assert.deepEqual(stopped, [id]);
  assert.equal(p.action(waits.action?.id ?? '').state, 'superseded');
  const row = p.read((r) => r.prepare('SELECT state, state_reason FROM mandates WHERE id = ?').get([id]));
  assert.deepEqual({ ...row }, { state: 'ended', state_reason: 'purged' });
});

test('mandate.purge: an act that is purged still counts for each person whom it reached', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const id = await lab.made({ add: [lab.thread('th-1', { to: [SAM, LEE], perDay: 3 })] });
  const w = await lab.bound(id);
  const { action } = await p.act(w.ctx, lab.replyIn('th-1', 'One', [SAM, LEE]));
  assert.equal(lab.view(id).terms[0]?.usedToday, 2);
  p.tx((x) => p.port('actionPurge').blank(x, action?.id ?? '', TOMB));
  assert.equal(lab.view(id).terms[0]?.usedToday, 2);
  assert.equal(await lab.answer(w, lab.replyIn('th-1', 'Two', [SAM, LEE])), 'ask');
});

test('mandate.purge: an account and a folder', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const mail = await lab.made();
  const reads = { reads: ['/srv/papers/taxes'], uses: [], writes: [], tools: [], forms: [], diskMb: 0 };
  p.tx((tx) => {
    lab.m.purge(tx, { folder: { id: 'fld_1', path: '/srv/papers' } }, TOMB);
  });
  assert.equal(lab.view(mail).state, 'in_force', 'it reads no folder');
  for (const path of ['/srv/papersold', '/srv/papers-old', '/srv/papers.old/a']) {
    p.tx((tx) => {
      const other = JSON.stringify({ ...reads, reads: [path] });
      tx.prepare('UPDATE mandates SET reach = ? WHERE id = ?').run([other, mail]);
      lab.m.purge(tx, { folder: { id: 'fld_1', path: '/srv/papers' } }, TOMB);
    });
    assert.equal(lab.view(mail).state, 'in_force', `${path} is a neighbour`);
  }
  p.tx((tx) => {
    tx.prepare('UPDATE mandates SET reach = ? WHERE id = ?').run([JSON.stringify(reads), mail]);
    lab.m.purge(tx, { folder: { id: 'fld_1', path: '/srv/papers' } }, TOMB);
  });
  assert.equal(
    p.read((r) => r.prepare('SELECT state FROM mandates WHERE id = ?').get([mail]))?.['state'],
    'ended',
    'its text named the path',
  );
  const next = await lab.made({ purpose: 'Again.' });
  p.tx((tx) => {
    lab.m.purge(tx, { account: p.mail }, TOMB);
  });
  const row = p.read((r) => r.prepare('SELECT state, state_reason FROM mandates WHERE id = ?').get([next]));
  assert.deepEqual([row?.['state'], row?.['state_reason']], ['suspended', 'purged']);
});

test('mandate.purge: rows that a search by words found', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const [text, term] = [
    await lab.made({ purpose: 'The first.' }),
    await lab.made({ purpose: 'The second.' }),
  ];
  const waits = await lab.stage({ purpose: 'Waits.', add: [lab.contact(LEE)] });
  const [grant] = p.read((r) => r.prepare('SELECT id FROM grants WHERE mandate_id = ?').all([term]));
  p.tx((tx) => {
    lab.m.purgeRow(tx, 'mandate', text, TOMB);
    lab.m.purgeRow(tx, 'term', String(grant?.['id']), TOMB);
    lab.m.purgeRow(tx, 'draft', waits.pendingId, TOMB);
  });
  const rows = p.read((r) => r.prepare('SELECT id, state, purpose, body FROM mandates').all());
  const by = Object.fromEntries(rows.map((r) => [String(r['id']), r]));
  assert.deepEqual([by[text]?.['state'], by[text]?.['purpose']], ['ended', '']);
  assert.deepEqual([by[term]?.['state'], by[term]?.['purpose']], ['suspended', 'The second.']);
  assert.ok(!(await lab.all()).waiting.some((w) => w.pendingId === waits.pendingId));
});

test('mandate.renewal: ten sheets on one card, and the rest when these have their answer', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const ids: string[] = [];
  for (let i = 0; i < 12; i++)
    ids.push(await lab.made({ purpose: `Work ${i}.`, add: [lab.thread(`th-${i}`)] }));
  const upkeep = (): void => p.tx((x) => (lab.m as unknown as { upkeep(t: unknown): void }).upkeep(x));
  p.clock.set(84 * DAY);
  upkeep();
  const open = () => p.cards('mandate').filter((c) => c.state === 'open');
  const first = (await lab.all()).waiting;
  assert.deepEqual([open().length, first.length], [1, 10]);
  await lab.confirm(...first.map((x) => lab.sign(x)));
  assert.equal(open().length, 0);
  upkeep();
  const rest = (await lab.all()).waiting;
  assert.deepEqual([open().length, rest.length], [1, 2]);
  assert.deepEqual([...first, ...rest].map((x) => x.sheet.mandateId).sort(), [...ids].sort());
});
