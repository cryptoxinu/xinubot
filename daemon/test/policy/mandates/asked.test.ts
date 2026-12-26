import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Labels, MandateDraft, TermDraft } from '@xinu/proto';
import type { AtWork } from '../../support/engine-start.ts';
import { DAY, LEE, type MandateLab, mandateLab, reserve, inQuestion } from '../../support/mandate-lab.ts';

const DOLLAR = 1_000_000;
const OUTSIDE: Partial<Labels> = { untrusted: true, private: true };

/** What a bot asks for in its run, as the tool `mandate` does. */
const ask = (
  lab: MandateLab,
  w: AtWork,
  draft: Partial<MandateDraft>,
  around: Partial<Labels> = {},
): { pendingId: string; cardId: string } =>
  lab.p.tx((t) =>
    lab.m.propose(
      t,
      { bot: 'primary', space: 'work', ...draft },
      {
        ...{ bot: 'primary', runId: w.run.id, threadId: w.run.threadId, source: 'It asked in a chat' },
        labels: { ...lab.p.labels.read(w.run.threadId).labels, ...around },
      },
    ),
  );
const notNow = ({ p, m }: MandateLab, cardId: string): void =>
  p.tx((t) => {
    (m as unknown as { putAway(t: unknown, id: string, by: string): void }).putAway(
      ...([t, cardId, p.phone.deviceId] as const),
    );
    t.updateCard(cardId, { state: 'dismissed' });
  });

test('mandate.untrusted: outside content cannot ask for the permission to tell, under whatever name', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const w = await p.atWork();
  const tell: TermDraft = {
    ...{ tool: 'fixture_send', operation: 'disclose' },
    subject: { kind: 'account', account: p.mail },
  };
  const wish = { purpose: 'Files tickets.', add: [lab.thread('th-1'), tell] };
  assert.throws(() => ask(lab, w, wish, OUTSIDE), { code: 'invalid_argument' }, 'as an operation of its own');
  assert.equal((await lab.all()).waiting.length, 0);
  // Without outside content the owner may be asked for it, and sees it on the sheet.
  assert.ok(ask(lab, w, wish).cardId);
});

test('mandate.untrusted: nor bring back a term that tells already with more on it', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const id = await lab.made({ add: [lab.thread('th-1', { coversDisclosure: true }), lab.thread('th-2')] });
  assert.equal(lab.view(id).terms[0]?.grant.coversDisclosure, true);
  const w = await p.atWork();
  const more = (name: string): Partial<MandateDraft> => ({
    mandateId: id,
    add: [lab.thread(name, { covers: ['text'], coversTainted: true })],
  });
  assert.throws(() => ask(lab, w, more('th-1'), OUTSIDE), { code: 'invalid_argument' });
  // The other term of the same sheet, which tells nothing, may be asked for.
  assert.ok(ask(lab, w, more('th-2'), OUTSIDE).cardId);
});

test('mandate.from_now_on: in work of a mandate the term goes onto the sheet of that work', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const id = await lab.made({ add: [lab.thread('th-1')] });
  const w = await lab.bound(id);
  const { action, decision } = await p.propose(w.ctx, lab.replyIn('th-5'));
  assert.equal(decision.answer, 'ask');
  const { selection } = p.card(action?.id ?? '').body;
  assert.deepEqual([selection?.sheet.mandateId, selection?.sheet.everyday], [id, false]);
  p.decide(action?.id ?? '', 'always');
  assert.equal(await lab.answer(w, lab.replyIn('th-5', 'Another text')), 'allow', 'it does not ask again');
  assert.equal(lab.view(id).terms.length, 2);
  assert.equal(p.read((r) => lab.m.view(r)).filter((m) => m.everyday).length, 0, 'nothing for other work');
  const talk = await p.atWork({ thread: p.thread() });
  assert.equal(await lab.answer(talk, lab.replyIn('th-5')), 'ask');
});

test('mandate.from_now_on: not offered where no sheet of that work can take it', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const id = await lab.made({ add: [lab.thread('th-1')] });
  const w = await lab.bound(id);
  p.tx((x) => x.prepare("UPDATE mandates SET state = 'suspended' WHERE id = ?").run([id]));
  const { action } = await p.propose(w.ctx, lab.replyIn('th-5'));
  const { choices, selection } = p.card(action?.id ?? '').body;
  assert.deepEqual(
    [choices.includes('always'), choices.includes('once'), selection],
    [false, true, undefined],
  );
});

test('mandate.everyday: it has no amount, and nobody can ask for one', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const balance = { modelDayMicro: DOLLAR, modelMonthMicro: DOLLAR };
  const everyday = { everyday: true, add: [lab.thread('th-1')] };
  await assert.rejects(lab.stage({ ...everyday, balance }), { code: 'invalid_argument' });
  const offer = await lab.stage(everyday);
  const isMoney = (x: { field: string }): boolean => x.field.startsWith('balance');
  assert.deepEqual([offer.changes.filter(isMoney), offer.bounds.filter(isMoney)], [[], []]);
  await lab.confirm(lab.sign(offer));
  const id = offer.sheet.mandateId;
  await assert.rejects(lab.shrink(id, { modelDayMicro: 0 }), { code: 'invalid_argument' });
  await assert.rejects(lab.shrink(id, { modelMonthMicro: 0 }), { code: 'invalid_argument' });
  await assert.rejects(lab.stage({ mandateId: id, balance }), { code: 'invalid_argument' });
  // What is left is what the limits of all bots leave, and the work goes on under them.
  assert.deepEqual([lab.view(id).left.dayMicro, lab.view(id).left.monthMicro], [100 * DOLLAR, 1000 * DOLLAR]);
  const w = await p.atWork({ attended: 0, source: 'automation' });
  assert.equal(reserve(w.ctx, 20 * DOLLAR).ok, true);
});

test('mandate.asked: the same wish stands once, whatever its end is', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const w = await p.atWork();
  const wish = (): Partial<MandateDraft> => ({
    purpose: 'Answers Lee.',
    add: [lab.thread('th-9', { to: [LEE] })],
    notAfter: p.clock.now() + 30 * DAY,
  });
  const first = ask(lab, w, wish());
  for (let i = 0; i < 5; i++) {
    p.clock.set(1000);
    assert.deepEqual(ask(lab, w, wish()), first);
  }
  assert.equal(p.cards('mandate').length, 1);
});

test('mandate.asked: a "Not now" holds for a week, or until the owner speaks', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const wish = (purpose = 'Answers Lee.'): Partial<MandateDraft> => ({
    purpose,
    add: [lab.thread('th-9', { to: [LEE] })],
    notAfter: p.clock.now() + 30 * DAY,
  });
  const w = await p.atWork();
  const next = await p.atWork({ thread: p.thread(), attended: 0, source: 'automation' });
  notNow(lab, ask(lab, w, wish()).cardId);
  const refused = { code: 'conflict' };
  p.clock.set(DAY / 24);
  assert.throws(() => ask(lab, w, wish()), refused, 'the run that asked');
  assert.throws(() => ask(lab, next, wish()), refused, 'the next hour');
  assert.throws(() => ask(lab, next, wish('In other words.')), refused, 'nor by other words');
  p.clock.set(5 * DAY);
  assert.throws(() => ask(lab, next, wish()), refused, 'nor days later');
  // A device that the owner has not called theirs yet says nothing for them.
  inQuestion(p, p.phone.deviceId);
  const strange = await p.atWork({ thread: p.thread() });
  assert.throws(() => ask(lab, strange, wish()), refused, 'nor for a stranger');
  await strange.end();
  inQuestion(p, p.phone.deviceId, false);
  // The owner wrote something since.
  const talk = await p.atWork({ thread: p.thread() });
  const again = ask(lab, talk, wish());
  notNow(lab, again.cardId);
  p.clock.set(7 * DAY + 1);
  assert.ok(ask(lab, next, wish()).cardId, 'and after a week it may be asked for');
});

test('mandate.number: where only the number of the day stops it, the number is what is offered', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const id = await lab.made({ add: [lab.thread('th-1', { perDay: 2 })] });
  const w = await lab.bound(id);
  for (const text of ['One', 'Two'])
    assert.equal((await p.act(w.ctx, lab.replyIn('th-1', text))).action?.state, 'confirmed');
  const { action, decision } = await p.propose(w.ctx, lab.replyIn('th-1', 'Three'));
  assert.equal(decision.answer, 'ask');
  const { selection, choices } = p.card(action?.id ?? '').body;
  assert.deepEqual([...choices].sort(), ['always', 'deny', 'once']);
  assert.deepEqual(
    [selection?.why, selection?.sheet.mandateId, selection?.terms.map((x) => x.grant.perDay)],
    ['number', id, [4]],
  );
  // The owner may write another one there, and the card then shows that one.
  await lab.stage({
    ...{ pendingId: selection?.pendingId ?? '', mandateId: id },
    add: [lab.thread('th-1', { perDay: 5 })],
  });
  assert.equal(p.card(action?.id ?? '').body.selection?.terms[0]?.grant.perDay, 5);
  p.decide(action?.id ?? '', 'always');
  assert.equal((await p.send(w.ctx, action?.id ?? '')).state, 'confirmed');
  assert.equal(await lab.answer(w, lab.replyIn('th-1', 'Four')), 'allow', 'the new number counts');
  // The one that the owner allowed by itself counts under no term.
  for (const text of ['Four', 'Five', 'Six'])
    assert.equal((await p.act(w.ctx, lab.replyIn('th-1', text))).action?.state, 'confirmed');
  assert.equal(await lab.answer(w, lab.replyIn('th-1', 'Seven')), 'ask');
});

test('mandate.number: a term that sends to people has one from the start', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const other: TermDraft = {
    ...{ tool: 'fixture_other', operation: 'do' },
    subject: { kind: 'job', bot: 'primary', name: 'news' },
  };
  const id = await lab.made({ add: [lab.thread('th-1'), lab.contact(LEE, { perDay: 3 }), other] });
  const numbers = (): (number | undefined)[] => lab.view(id).terms.map((x) => x.grant.perDay);
  assert.deepEqual(numbers(), [20, 3, undefined]);
  // A term that is asked for once more keeps the number that the owner gave it.
  const [offer] = [
    await lab.stage({ mandateId: id, awayDays: 5, add: [lab.contact(LEE, { covers: ['first_contact'] })] }),
  ];
  assert.equal(offer.terms.find((x) => x.digest === undefined)?.grant.perDay, 3);
  // The owner may set it before signing, up or down.
  const changed = await lab.stage({
    ...{ pendingId: offer.pendingId, mandateId: id },
    add: [lab.contact(LEE, { covers: ['first_contact'], perDay: 40 })],
  });
  assert.equal(changed.terms.find((x) => x.digest === undefined)?.grant.perDay, 40);
  assert.equal(changed.sheet.awayDays, 5, 'what an edit does not name stays');
  const w = await lab.bound(id);
  for (let i = 0; i < 20; i++) await p.act(w.ctx, lab.replyIn('th-1', `Text ${i}`));
  assert.equal(p.service.done.length, 20);
  assert.equal(await lab.answer(w, lab.replyIn('th-1', 'One more')), 'ask');
});

test('mandate.letters: a name in letters that look like others is pointed out on the sheet', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const subject = { kind: 'domain', account: p.mail, domain: 'gm\u0430il.com' } as const;
  const odd = await lab.stage({ add: [{ tool: 'fixture_send', operation: 'send', subject }] });
  assert.match(odd.warnings?.join(' ') ?? '', /alphabets.*gm\u0430il\.com/);
  assert.equal((await lab.stage({ purpose: 'Answers Lee.' })).warnings, undefined);
});
