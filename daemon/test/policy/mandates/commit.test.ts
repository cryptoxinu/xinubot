import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { MandateSelection } from '@xinu/proto';
import { registerHelperGated } from '../../../src/policy/registries.ts';
import type { Tx } from '../../../src/store/index.ts';
import { DAY, LEE, NEW, SAM, type MandateLab, mandateLab } from '../../support/mandate-lab.ts';
import type { PolicyTest } from '../../support/policy-start.ts';
import { newSigner } from '../../support/signer.ts';

const TABLES = ['mandates', 'grants', 'mandate_drafts', 'cards', 'audit_log'];
type Rows = Record<string, unknown>[];
const everything = (rows: (sql: string) => Rows): string =>
  JSON.stringify(TABLES.map((name) => rows(`SELECT * FROM ${name} ORDER BY rowid`)));
const stored = (p: PolicyTest): string => p.read((r) => everything((sql) => r.prepare(sql).all()));

test('mandate.commit: every kind of selection ends in one sheet', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;

  await t.test('one that the owner drew up', async () => {
    const offer = await lab.stage({
      add: [lab.thread('th-1'), lab.contact(NEW, { covers: ['first_contact'] })],
    });
    assert.deepEqual([offer.why, offer.baseRevision, offer.terms.length], ['new', 0, 2]);
    const waits = await lab.all();
    assert.deepEqual([waits.mandates.length, waits.waiting.length], [0, 1]);
    const [done] = await lab.confirm(lab.sign(offer));
    assert.deepEqual([done?.revision, done?.state], [1, 'in_force']);
    const view = lab.view(done?.mandateId ?? '');
    assert.deepEqual(
      view.terms.map((x) => [x.state, x.grant.subject.kind, x.grant.covers]),
      [
        ['in_force', 'conversation', []],
        ['in_force', 'contact', ['first_contact']],
      ],
    );
    assert.equal(view.notAfter - p.clock.now(), 90 * DAY);
    const w = await lab.bound(view.mandateId);
    assert.equal(await lab.answer(w, lab.replyIn('th-1')), 'allow');
    assert.equal(await lab.answer(w, lab.mailTo(NEW)), 'allow');
    assert.equal(await lab.answer(w, lab.mailTo('else@unknown.example')), 'ask');
    await w.end();
  });

  await t.test('"From now on", and a second time: one sheet that lists both terms', async () => {
    const w = await p.atWork();
    const always = async (name: string): Promise<void> => {
      const { action, decision } = await p.propose(w.ctx, lab.replyIn(name));
      assert.equal(decision.answer, 'ask');
      p.decide(action?.id ?? '', 'always');
    };
    await always('th-7');
    const [first] = p.read((r) => lab.m.view(r)).filter((m) => m.everyday);
    assert.deepEqual([first?.version, first?.terms.length, first?.report], [1, 1, 'brief']);
    await always('th-8');
    const second = lab.view(first?.mandateId ?? '');
    assert.deepEqual([second.version, second.terms.length], [2, 2]);
    for (const name of ['th-7', 'th-8'])
      assert.equal(await lab.answer(w, lab.replyIn(name, 'Another text')), 'allow', name);
    // The first signature of the term stays, and the second sheet names it.
    assert.equal(second.terms.filter((x) => x.grant.mandateId === second.mandateId).length, 2);
    await w.end();
  });

  await t.test('what a bot asks for', async () => {
    const w = await p.atWork();
    const draft = {
      bot: 'primary',
      space: 'work',
      purpose: 'Answers Lee.',
      add: [lab.thread('th-9', { to: [LEE] })],
    };
    const from = {
      ...{ bot: 'primary', runId: w.run.id, threadId: w.run.threadId, source: 'It asked in a chat' },
      labels: p.labels.read(w.run.threadId).labels,
    };
    const ask = () => p.tx((t) => lab.m.propose(t, draft, from));
    const { cardId, pendingId } = ask();
    assert.deepEqual(ask(), { cardId, pendingId }, 'the same wish is there once');
    assert.equal(await lab.answer(w, lab.replyIn('th-9', 'x', [LEE])), 'ask', 'a wish allows nothing');
    const { waiting } = await lab.all();
    const offer = waiting.find((x) => x.pendingId === pendingId) ?? assert.fail('it waits');
    assert.deepEqual([offer.sheet.purposeBy, offer.sheet.source], ['bot', 'It asked in a chat']);
    await lab.confirm(lab.sign(offer));
    assert.equal(p.cards('mandate').find((c) => c.id === cardId)?.state, 'resolved');
    await w.end();
  });

  await t.test('more of one that is there names what changes', async () => {
    const id = await lab.made({ add: [lab.thread('th-20')] });
    const offer = await lab.stage({
      ...{ mandateId: id, balance: { modelDayMicro: 9_000_000, modelMonthMicro: 90_000_000 } },
      add: [lab.thread('th-21')],
    });
    assert.deepEqual(offer.changes.map((c) => c.field).sort(), [
      'balance.modelDayMicro',
      'balance.modelMonthMicro',
      'term',
    ]);
    // Only what is new needs a signature of its own.
    assert.deepEqual(offer.terms.map((x) => x.digest === undefined).sort(), [false, true]);
    const [done] = await lab.confirm(lab.sign(offer));
    assert.deepEqual([done?.mandateId, done?.revision], [id, 2]);
    assert.equal(lab.view(id).balance.modelDayMicro, 9_000_000);
  });

  await t.test(
    'one that is taken off and put back says exactly that, and its count of the day goes on',
    async () => {
      const id = await lab.made({ add: [lab.thread('th-25', { perDay: 3, coversTainted: true })] });
      const old = lab.view(id).terms[0]?.grant.grantId ?? '';
      await lab.shrink(id, { terms: [{ grantId: old, perDay: 2 }] });
      const w = await lab.bound(id);
      assert.equal((await p.act(w.ctx, lab.replyIn('th-25'))).action?.state, 'confirmed');
      const offer = await lab.stage({ mandateId: id, remove: [old], add: [lab.thread('th-25')] });
      const [term, ...rest] = offer.terms;
      assert.deepEqual([rest.length, term?.grant.coversTainted, term?.usedToday], [0, false, 1]);
      // It is one that changes, not one that goes and another that comes.
      assert.deepEqual(
        offer.changes.map((c) => [c.field, c.from !== null, c.to !== null]),
        [['term', true, true]],
      );
      await lab.confirm(lab.sign(offer));
      const now = lab.view(id).terms;
      assert.deepEqual(
        now.map((x) => [x.grant.coversTainted, x.usedToday, x.leftToday]),
        [[false, 1, 1]],
      );
      assert.equal((await p.act(w.ctx, lab.replyIn('th-25', 'Two'))).action?.state, 'confirmed');
      assert.equal(await lab.answer(w, lab.replyIn('th-25', 'Three')), 'ask');
      await w.end();
    },
  );

  await t.test('several under one gesture: all of them or none', async () => {
    const [one, two] = [
      await lab.stage({ purpose: 'The first of two.', add: [lab.thread('th-30')] }),
      await lab.stage({ purpose: 'The second of two.', add: [lab.thread('th-31')] }),
    ];
    const before = stored(p);
    const bad = lab.sign(two, { sheet: { purpose: 'Something else.' } });
    await assert.rejects(lab.confirm(lab.sign(one), bad), { code: 'approval_mismatch' });
    assert.equal(stored(p), before);
    assert.equal((await lab.confirm(lab.sign(one), lab.sign(two))).length, 2);
  });
});

test('mandate.commit: whatever is not what was shown writes nothing', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const add = [lab.thread('th-1'), lab.thread('th-2')];
  const offer = await lab.stage({ add });
  const good = lab.sign(offer);
  const other = await lab.stage({ purpose: 'Another one.', add });
  const theirs = lab.sign(other);
  const stranger = newSigner(p.phone.deviceId);
  const second = p.device('tablet');
  const [first, last] = good.terms;
  assert.ok(first !== undefined && last !== undefined);
  const sheet = JSON.parse(good.sheet.body) as { grants: string[] };
  const cases: [string, MandateSelection][] = [
    [
      'a signature that does not fit',
      { ...good, sheet: { ...good.sheet, signature: theirs.sheet.signature } },
    ],
    ['a key that nobody enrolled', lab.sign(offer, { by: stranger })],
    ['the sheet of another draft', { ...theirs, pendingId: offer.pendingId }],
    ['a draft that nobody made', { ...good, pendingId: p.newId('prp') }],
    ['its terms in another order', lab.sign(offer, { sheet: { grants: [...sheet.grants].reverse() } })],
    ['a digest of nothing', lab.sign(offer, { sheet: { grants: [sheet.grants[0] ?? '', 'a'.repeat(64)] } })],
    ['no terms', { ...good, terms: [] }],
    ['a term less', { ...good, terms: [first] }],
    ['the same term twice', { ...good, terms: [first, first] }],
    ['terms in another order than they stand', { ...good, terms: [last, first] }],
    [
      'a term of another device',
      { ...good, terms: [first, lab.sign(offer, { by: second }).terms[1] ?? last] },
    ],
    ['another purpose', lab.sign(offer, { sheet: { purpose: 'Anything at all.' } })],
    ['another bot', lab.sign(offer, { sheet: { bot: 'writer' } })],
    ['another space', lab.sign(offer, { sheet: { space: 'personal' } })],
    ['a later end', lab.sign(offer, { sheet: { notAfter: offer.sheet.notAfter + 1 } })],
    ['more days away', lab.sign(offer, { sheet: { awayDays: offer.sheet.awayDays + 1 } })],
    ['more money', lab.sign(offer, { sheet: { balance: { modelDayMicro: 5_000_001, modelMonthMicro: 1 } } })],
    ['a higher version', lab.sign(offer, { sheet: { version: 2 } })],
    ['a wider term', lab.sign(offer, { term: { covers: ['first_contact'] } })],
    ['a term that covers outside content', lab.sign(offer, { term: { coversTainted: true } })],
    ['a term of another mandate', lab.sign(offer, { term: { mandateId: p.newId('mnd') } })],
    ['a term for good', lab.sign(offer, { term: { notAfter: offer.sheet.notAfter + 900 * DAY } })],
    ['a signature that is over', lab.sign(offer, { sheet: { expiresAt: p.clock.now() - 1 } })],
    ['the choice of full access', { ...good, access: good.sheet }],
  ];
  const before = stored(p);
  for (const [what, selection] of cases) {
    await assert.rejects(lab.confirm(selection), { name: 'XinuError' }, what);
    assert.equal(stored(p), before, what);
  }
  await assert.rejects(lab.confirm(), { code: 'needs_approval' });

  await t.test('less than what was shown is the right of the owner', async () => {
    const less = { awayDays: 1, notAfter: offer.sheet.notAfter - DAY };
    const [done] = await lab.confirm(lab.sign(offer, { sheet: less }));
    const { awayDays, notAfter } = lab.view(done?.mandateId ?? '');
    assert.deepEqual({ awayDays, notAfter }, less);
  });
  await t.test('the same one again', async () => {
    const now = stored(p);
    await assert.rejects(lab.confirm(good), { name: 'XinuError' });
    assert.equal(stored(p), now);
  });
});

test('mandate.commit: what stood around a wish decides what it may offer', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const w = await p.atWork();
  const outside = { spaces: [], private: true, untrusted: true, privateSources: ['mail:box'] };
  const wish = (labels: typeof outside, name: string) =>
    p.tx((t) =>
      lab.m.propose(
        t,
        {
          ...{ bot: 'primary', space: 'work', purpose: `Answers in ${name}.` },
          add: [
            lab.thread(name, { coversTainted: true }),
            { ...lab.contact(SAM), subject: { kind: 'wrote_first', account: p.mail }, coversTainted: true },
          ],
        },
        { ...{ bot: 'primary', runId: w.run.id, threadId: w.run.threadId, source: 'A wish' }, labels },
      ),
    );
  wish(outside, 'th-1');
  const [offer] = (await lab.all()).waiting;
  assert.ok(offer !== undefined);
  assert.equal(offer.untrusted, true, 'the owner is told');
  assert.deepEqual(
    offer.terms.map((x) => [x.grant.subject.kind, x.grant.coversTainted, x.switches]),
    [
      ['conversation', false, ['tainted']],
      ['wrote_first', true, ['tainted']],
    ],
    'only what answers strangers begins with it turned on',
  );
  // An edit keeps where the wish came from, and cannot add what that forbids.
  const edit = (coversDisclosure: boolean) =>
    lab.stage({ pendingId: offer.pendingId, add: [lab.thread('th-1', { coversDisclosure })] });
  await assert.rejects(edit(true), { code: 'invalid_argument' });
  assert.equal((await edit(false)).untrusted, true);
  await assert.rejects(lab.stage({ pendingId: offer.pendingId, bot: 'writer', add: [lab.thread('th-1')] }), {
    code: 'invalid_argument',
  });
  // The owner said no: the same run does not ask for it again.
  const { cardId } = wish(outside, 'th-2');
  p.tx((t) => {
    t.updateCard(cardId, { state: 'dismissed' });
    (lab.m as unknown as { putAway(t: Tx, id: string, by: string): void }).putAway(
      t,
      cardId,
      p.phone.deviceId,
    );
  });
  assert.throws(() => wish(outside, 'th-2'), { code: 'conflict' });
});

test('mandate.commit: a sheet has its bounds', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const refused = async (what: string, draft: Parameters<MandateLab['stage']>[0], code: string) =>
    assert.rejects(lab.stage(draft), { code }, what);
  const now = p.clock.now();
  await refused('no purpose', { purpose: ' ' }, 'invalid_argument');
  await refused('a purpose of two lines', { purpose: 'One\ntwo' }, 'invalid_argument');
  await refused('no term', { add: [] }, 'invalid_argument');
  await refused('more than a year', { notAfter: now + 366 * DAY }, 'invalid_argument');
  await refused('an end that has been', { notAfter: now - 1 }, 'invalid_argument');
  await refused('the same term twice', { add: [lab.thread('a'), lab.thread('a')] }, 'invalid_argument');
  await refused(
    'an account of nobody',
    { add: [lab.contact(SAM, { subject: { kind: 'wrote_first', account: 'acc_x' } })] },
    'not_found',
  );
  await refused('41 terms', { add: Array.from({ length: 41 }, (_, i) => lab.thread(`t-${i}`)) }, 'conflict');
  await refused('a tool that could be any', { add: [lab.thread('a', { tool: '*' })] }, 'invalid_argument');
  await refused(
    'a class that answers for exact people',
    {
      add: [
        lab.contact(SAM, {
          subject: { kind: 'domain', account: p.mail, domain: 'x.example' },
          covers: ['several_people'],
        }),
      ],
    },
    'invalid_argument',
  );
  const all = await lab.stage({ add: Array.from({ length: 40 }, (_, i) => lab.thread(`t-${i}`)) });
  assert.equal(all.terms.length, 40);
});

test('mandate.commit: a term that the helper checks itself lasts 30 days, and the sheet says so', async (t) => {
  const lab = await mandateLab(t, { wire: () => registerHelperGated('fixture_send', 'send', null) });
  const now = lab.p.clock.now();
  const [checked] = (await lab.stage({ add: [lab.thread('a')], notAfter: now + 90 * DAY })).terms;
  assert.equal(checked?.helperChecks, true);
  assert.equal(checked.grant.notAfter, now + 30 * DAY);
  const [other] = (await (await mandateLab(t)).stage({ add: [lab.thread('a')] })).terms;
  assert.equal(other?.helperChecks, undefined);
});

/**
 * What a kill leaves is what is in the files at that moment: the copy is opened as the next start would. `before` runs ahead
 * of every write of the transaction.
 */
function watched(t: Tx, before: () => void): Tx {
  const [append, putCard] = [t.append.bind(t), t.putCard.bind(t)];
  const [updateCard, prepare] = [t.updateCard.bind(t), t.prepare.bind(t)];
  const first =
    <A extends unknown[], R>(fn: (...a: A) => R) =>
    (...a: A): R => {
      before();
      return fn(...a);
    };
  return Object.assign(t, {
    append: first(append),
    putCard: first(putCard),
    updateCard: first(updateCard),
    prepare(sql: string) {
      const s = prepare(sql);
      return {
        get: (...a: Parameters<typeof s.get>) => s.get(...a),
        all: (...a: Parameters<typeof s.all>) => s.all(...a),
        run(...a: Parameters<typeof s.run>) {
          before();
          return s.run(...a);
        },
      };
    },
  });
}

test('mandate.commit: a kill at any write leaves all rows or none', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const scratch = mkdtempSync(join(tmpdir(), 'xinu-mandate-kill-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const [file, copy] = [p.f.dir.database, join(scratch, 'copy.db')];
  const left = (): string => {
    for (const end of ['', '-wal']) {
      rmSync(`${copy}${end}`, { force: true });
      if (existsSync(`${file}${end}`)) copyFileSync(`${file}${end}`, `${copy}${end}`);
    }
    rmSync(`${copy}-shm`, { force: true });
    const db = new DatabaseSync(copy);
    try {
      return everything((sql) => db.prepare(sql).all());
    } finally {
      db.close();
    }
  };
  let kills = 0;
  const through = (what: string, act: (t: Tx) => void): void => {
    const before = stored(p);
    assert.equal(left(), before, 'the copy says what the store says');
    p.tx((tx) => {
      act(
        watched(tx, () => {
          kills++;
          if (left() !== before) assert.fail(`${what}: something of it was left by a kill`);
        }),
      );
      kills++;
      assert.equal(left(), before, `${what}: before its commit`);
    });
    assert.notEqual(left(), before, `${what}: after its commit`);
    assert.equal(left(), stored(p));
  };
  const { deviceId } = p.phone;
  const offer = await lab.stage({ add: [1, 2, 3, 4, 11, 12, 13, 14].map((n) => lab.thread(`th-${n}`)) });
  const signed = lab.sign(offer);
  const id = offer.sheet.mandateId;
  through('a new sheet', (t) => lab.m.commit(t, signed, deviceId));
  const more = lab.sign(
    await lab.stage({ mandateId: id, add: [lab.thread('th-5'), lab.thread('th-1', { perDay: 3 })] }),
  );
  through('a sheet with more', (t) => lab.m.commit(t, more, deviceId));
  const less = {
    baseRevision: lab.view(id).revision,
    awayDays: 1,
    remove: [lab.view(id).terms[0]?.grant.grantId ?? ''],
  };
  through('less of it', (t) => lab.m.shrink(t, id, less, deviceId));
  p.clock.set(85 * DAY);
  p.tx((t) => (lab.m as unknown as { refresh(t: Tx): void }).refresh(t));
  const due = (await lab.all()).waiting.find((x) => x.why === 'renewal') ?? assert.fail('it is due');
  const again = lab.sign(due);
  through('its renewal', (t) => lab.m.commit(t, again, deviceId));
  const w = await lab.bound(id);
  const { action } = await p.propose(w.ctx, lab.replyIn('th-3'));
  assert.equal(action?.state, 'approved');
  through('its stop', (t) => lab.m.stop(t, id, deviceId));
  assert.ok(kills >= 100, `${kills} kills`);
});
