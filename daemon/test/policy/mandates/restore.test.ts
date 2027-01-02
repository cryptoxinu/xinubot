import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import type { GrantBody } from '@xinu/proto';
import { epochOf } from '../../../src/engine/rows.ts';
import { mint, putGrant } from '../../../src/policy/minting.ts';
import { purgeOwn } from '../../../src/store/purge.ts';
import type { PortMap } from '../../../src/host.ts';
import type { StoppedThing } from '../../../src/policy/mandates/restored.ts';
import { NOBODY } from '../../support/fake-ledger.ts';
import { DAY, type MandateLab, LEE, SAM, mandateLab, reserve, spend } from '../../support/mandate-lab.ts';
import { newNonce } from '../../support/signer.ts';
import { NO_LABELS } from '../../support/temp-store.ts';

const DOLLAR = 1_000_000;
const TABLES = ['mandates', 'grants', 'actions', 'usage', 'reservations', 'periods'];
const keep = (db: DatabaseSync, file: string): void => {
  db.prepare('VACUUM INTO ?').run(file);
};
/** The rows of the backup in place of those of now, as after a restore. */
const bringBack = (db: DatabaseSync, file: string): void => {
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare('ATTACH ? AS old').run(file);
  for (const name of TABLES) db.exec(`DELETE FROM ${name}; INSERT INTO ${name} SELECT * FROM old.${name}`);
  db.exec("UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'epoch'");
  db.exec('DETACH old');
};

test('mandate.restore: nothing from a backup counts before it is signed again', async (t) => {
  const lines: [string, string][] = [];
  const ledger = { ...NOBODY, stopped: (_: unknown, ...line: [string, string]) => void lines.push(line) };
  const lab = await mandateLab(t, {
    wire: (h) => h.provide('revocationLedger', ledger as unknown as PortMap['revocationLedger']),
  });
  const { p } = lab;
  const folder = mkdtempSync(join(tmpdir(), 'xinu-mandate-restore-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'backup.db');
  const balance = { modelDayMicro: DOLLAR, modelMonthMicro: 9 * DOLLAR };
  const make = (purpose: string, thread: string) =>
    lab.made({ purpose, balance, add: [lab.thread(thread, { perDay: 20 })] });
  const [stopped, reduced, kept] = [
    await make('A.', 'th-1'),
    await make('B.', 'th-2'),
    await make('C.', 'th-3'),
  ];
  await p.crash((db) => keep(db, file));

  // What happened after the backup, and what the devices know of it.
  await lab.stop(stopped);
  await lab.shrink(reduced, { awayDays: 1 });
  const w = await lab.bound(kept);
  spend(w.ctx, DOLLAR);
  for (let i = 0; i < 3; i++) await p.act(w.ctx, lab.replyIn('th-3', `Text ${i}`));
  await p.crash((db) => bringBack(db, file));
  assert.equal(lab.view(stopped).state, 'in_force', 'as the backup says');
  assert.deepEqual(
    lines.map(([thing, line]) => [thing, line.split(':')[0]]),
    [
      ['mandate', stopped],
      ['mandate_reduced', reduced],
    ],
  );
  const again = (...more: [string, string][]): void =>
    p.tx((t) => [...lines, ...more].forEach(([thing, line]) => lab.m.replay(t, thing as StoppedThing, line)));
  const epoch = p.read(epochOf);
  p.tx((t) => p.port('grants').suspendAll(t));
  // Twice, for a start that is cut off goes through them once more.
  const all = (): void =>
    again(
      ['mandate_reduced', `${kept}:1:${epoch - 1}`],
      ['mandate_reduced', `${kept}:9:${epoch}`],
      ['mandate', `${p.newId('mnd')}:${epoch - 1}`],
    );
  all();
  all();
  assert.equal(lines.length, 2, 'what the ledger says is not written there again');
  const states = [stopped, reduced, kept].map((id) => [lab.view(id).state, lab.view(id).why]);
  assert.deepEqual(states, [
    ['stopped', 'owner'],
    ['stopped', 'reduced_since'],
    ['suspended', 'restore'],
  ]);

  p.tx((t) => (lab.m as unknown as { refresh(t: unknown): void }).refresh(t));
  const { waiting } = await lab.all();
  assert.deepEqual(
    waiting.map((x) => [x.why, x.sheet.mandateId]),
    [['restore', kept]],
    'one selection lists what would come back',
  );
  await lab.confirm(lab.sign(waiting[0] ?? assert.fail()));
  assert.equal(lab.view(kept).state, 'in_force');
  // The limits of the system came from the backup too, and the owner signs them again.
  for (const key of ['day', 'run', 'month', 'unattended_day']) lab.limit(key, 100);
  // Nobody knows what the day has seen: its money and its counts are used up until somebody does.
  const work = await lab.bound(kept, { thread: p.thread() });
  assert.deepEqual([lab.view(kept).left.dayMicro, lab.view(kept).left.monthMicro], [0, 0]);
  assert.equal(reserve(work.ctx, 1).ok, false);
  assert.equal(lab.view(kept).terms[0]?.leftToday, 0);
  assert.equal(await lab.answer(work, lab.replyIn('th-3')), 'ask');
  p.tx((t) => lab.m.reconciled(t));
  assert.ok(lab.view(kept).left.monthMicro > 0);
  assert.equal(reserve(work.ctx, 1).ok, false, 'the day is over first');
  p.clock.set(DAY);
  const next = await lab.bound(kept, { thread: p.thread() });
  assert.equal(reserve(next.ctx, 1).ok, true);
  assert.equal(await lab.answer(next, lab.replyIn('th-3')), 'allow');
  // Signed since: a line from before the restore that comes late takes nothing back.
  again(['mandate', `${kept}:${epoch - 1}`]);
  assert.equal(lab.view(kept).state, 'in_force');
  // One of this epoch is a stop whose own transaction failed.
  again(['mandate', `${kept}:${epoch}`]);
  assert.equal(lab.view(kept).state, 'stopped');
});

/** A standing grant as it was signed before there were mandates, and as the migration leaves it. */
function oldGrant({ p }: MandateLab, thread: string, more: Partial<GrantBody>, uses: number): string {
  const now = p.clock.now();
  const body: GrantBody = {
    ...mint({
      ...{ grantId: p.newId('grt'), tool: 'fixture_send', operation: 'send', bot: 'primary', space: 'work' },
      subject: { kind: 'conversation', account: p.mail, conversation: thread, recipients: [SAM] },
      ...{ binding: 1, epoch: p.read(epochOf), notAfter: now + 60 * DAY },
    }),
    ...{ deviceId: p.phone.deviceId, nonce: newNonce(), issuedAt: now },
    ...more,
  };
  p.tx((t) => {
    putGrant(t, p.port('audit'), p.phone.authority('grant', body), body, now);
    t.prepare(
      "UPDATE grants SET state = 'suspended', state_reason = 'no_mandate', uses = ? WHERE id = ?",
    ).run([...[uses, body.grantId]]);
  });
  return body.grantId;
}
const refresh = ({ p, m }: MandateLab): void =>
  p.tx((t) => (m as unknown as { refresh(t: unknown): void }).refresh(t));

test('migrate.adopt: what was signed before comes onto one sheet, with what it allowed or less', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const ids = [
    oldGrant(lab, 'th-1', { maxUses: 5 }, 2),
    oldGrant(lab, 'th-2', { coversTainted: true }, 7),
    oldGrant(lab, 'th-3', { maxUses: 1 }, 1),
  ];
  const w = await p.atWork();
  assert.equal(await lab.answer(w, lab.replyIn('th-1')), 'ask', 'alone it allows nothing');
  refresh(lab);
  refresh(lab);
  assert.equal(p.cards('mandate').length, 1);
  const [offer, ...others] = (await lab.all()).waiting;
  assert.ok(offer !== undefined && others.length === 0);
  assert.deepEqual(
    [
      offer.why,
      offer.sheet.everyday,
      offer.terms.map((x) => [x.grant.maxUses, x.grant.covers, x.grant.coversTainted]),
    ],
    [
      'adoption',
      true,
      [
        [3, [], false],
        [undefined, [], true],
      ],
    ],
    'three uses are left of the first, and none of the last',
  );
  const bytes = () =>
    p.read((r) => r.prepare('SELECT id, body, signature FROM grants WHERE id IN (?, ?, ?)').all(ids));
  const before = JSON.stringify(bytes());
  await lab.confirm(lab.sign(offer));
  assert.equal(JSON.stringify(bytes()), before, 'what was signed then is not touched');
  assert.equal(await lab.answer(w, lab.replyIn('th-1')), 'allow');
  p.known(p.mail, LEE);
  assert.equal(await lab.answer(w, lab.replyIn('th-1', 'x', [SAM, LEE])), 'ask', 'and no more than it said');
  for (const i of [1, 2, 3]) await p.act(w.ctx, lab.replyIn('th-1', `Text ${i}`));
  assert.equal(await lab.answer(w, lab.replyIn('th-1', 'Text 4')), 'ask', 'its three uses');
  refresh(lab);
  assert.equal(p.cards('mandate').filter((c) => c.state === 'open').length, 0);
});

test('migrate.adopt: put away, it is not offered again; of a bot that is gone it never is', async (t: TestContext) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  oldGrant(lab, 'th-1', {}, 0);
  oldGrant(lab, 'th-1', { bot: 'nobody-now' }, 0);
  refresh(lab);
  const [offer, ...others] = (await lab.all()).waiting;
  assert.deepEqual([offer?.sheet.bot, others.length], ['primary', 0]);
  const [card] = p.cards('mandate');
  p.tx((t) => {
    (lab.m as unknown as { putAway(t: unknown, id: string, by: string): void }).putAway(
      ...([t, card?.id ?? '', p.phone.deviceId] as const),
    );
    t.updateCard(card?.id ?? '', { state: 'dismissed' });
  });
  refresh(lab);
  assert.deepEqual([(await lab.all()).waiting.length, p.cards('mandate').length], [0, 1]);
  assert.equal((await lab.all()).mandates.length, 0);
});

test('migrate.adopt: what was put away on an old card stays away, and a purge of that card holds up nothing', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const away = oldGrant(lab, 'th-1', {}, 0);
  const [card, threadId] = [p.newId('crd'), p.thread()];
  p.tx((tx) => {
    const row = tx.prepare('SELECT body FROM grants WHERE id = ?').get([away]);
    const grants = [{ replaces: away, body: JSON.parse(String(row?.['body'])) as GrantBody }];
    tx.putCard({
      ...{ id: card, kind: 'grant_renewal', threadId, createdBy: 'engine', labels: NO_LABELS },
      body: { grants, dueAt: 1 },
    });
    // As `POST /cards/{id}/answer` leaves a card that the owner puts away.
    tx.updateCard(card, { state: 'resolved', resolvedBy: p.phone.deviceId });
  });
  refresh(lab);
  assert.equal((await lab.all()).waiting.length, 0, 'the owner has put it away');
  p.tx((tx) => purgeOwn(tx, 'cards', [card], 'tmb_01JZ0000000000000000000001'));
  oldGrant(lab, 'th-2', {}, 0);
  p.tx((tx) => (lab.m as unknown as { upkeep(t: unknown): void }).upkeep(tx));
  const [offer, ...others] = (await lab.all()).waiting;
  assert.ok(offer !== undefined && others.length === 0);
  assert.match(JSON.stringify(offer.terms), /"th-2"/);
});

test('mandate.renewal: what the owner takes away stays away, whichever of two devices comes first', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  let ops = 0;
  const revoke = (id: string) =>
    p.route('POST /grants/{id}/revoke', { params: { id }, body: { clientOpId: `revoke-${++ops}-000000` } });
  const inForce = () =>
    p.read((r) => r.prepare("SELECT count(*) AS n FROM grants WHERE state = 'in_force'").get())?.['n'];
  /** Runs `fn` in a daemon that dies each time before it draws the sheets again. */
  const undrawn = async (fn: () => Promise<unknown>): Promise<void> => {
    // They are drawn after the commit, and once more after the answer.
    const m = lab.m as unknown as { refresh?: () => void; upkeep?: () => void };
    m.refresh = m.upkeep = () => {
      throw new Error('it died before this');
    };
    await fn();
    delete m.refresh;
    delete m.upkeep;
  };

  // One from before there were mandates: the sheet is signed, and then the other device ends what it would renew.
  const old = oldGrant(lab, 'th-1', {}, 0);
  refresh(lab);
  const late = lab.sign((await lab.all()).waiting[0] ?? assert.fail());
  await undrawn(() => revoke(old));
  await assert.rejects(lab.confirm(late), { code: 'approval_mismatch' });
  assert.deepEqual([inForce(), (await lab.all()).mandates.length], [0, 0]);

  // A term of a mandate: its end has changed the revision, so the sheet is an old one.
  const id = await lab.made();
  p.clock.set(84 * DAY);
  refresh(lab);
  const again = (await lab.all()).waiting.find((x) => x.sheet.mandateId === id);
  const stale = lab.sign(again ?? assert.fail());
  const term = lab.view(id).terms[0]?.grant.grantId ?? assert.fail();
  await undrawn(() => revoke(term));
  await assert.rejects(lab.confirm(stale), { code: 'conflict' });
  assert.equal(inForce(), 0);

  // The other way round: the sheet comes first, and the other device still shows what it has replaced.
  const next = oldGrant(lab, 'th-2', {}, 0);
  refresh(lab);
  const offers = (await lab.all()).waiting.filter((x) => x.terms.some((y) => y.replaces === next));
  await lab.confirm(lab.sign(offers[0] ?? assert.fail()));
  assert.equal(inForce(), 1);
  await revoke(next);
  assert.equal(inForce(), 0, 'what took its place ends too');
});
