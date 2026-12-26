import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { GrantBody, MandateDraft } from '@xinu/proto';
import { putMeta } from '../../../src/backup/claim.ts';
import { epochOf } from '../../../src/engine/rows.ts';
import { mint, putGrant } from '../../../src/policy/minting.ts';
import { DAY, type MandateLab, SAM, mandateLab, reserve } from '../../support/mandate-lab.ts';
import { newNonce } from '../../support/signer.ts';

const upkeep = ({ p, m }: MandateLab): void =>
  p.tx((t) => (m as unknown as { upkeep(t: unknown): void }).upkeep(t));
const open = ({ p }: MandateLab): { id: string; body: Record<string, unknown> }[] =>
  p.cards('mandate').filter((c) => c.state === 'open');
/** The owner taps "Not now", as the route of a card does. */
const notNow = (lab: MandateLab, cardId: string): void =>
  lab.p.tx((t) => {
    (lab.m as unknown as { putAway(t: unknown, id: string, by: string): void }).putAway(
      ...([t, cardId, lab.p.phone.deviceId] as const),
    );
    t.updateCard(cardId, { state: 'dismissed' });
  });
const texts = ({ p }: MandateLab, code: string): string[] =>
  p
    .cards('notice')
    .filter((c) => c.body['code'] === code)
    .map((c) => c.body['text'] as string);

test('mandate.over: at its end the work stops, the owner hears of it, and it waits for a new signature', async (t) => {
  const stopped: string[] = [];
  const lab = await mandateLab(t, {
    wire: (h) => h.extend('mandates', (m) => m.onStop((_, id) => void stopped.push(id))),
  });
  const { p } = lab;
  const id = await lab.made({ notAfter: p.clock.now() + 9 * DAY });
  const w = await lab.bound(id);
  const waits = await p.propose(w.ctx, lab.replyIn('th-8'));
  p.clock.set(3 * DAY);
  upkeep(lab);
  assert.equal(open(lab).length, 1, 'it is offered a week before');
  notNow(lab, open(lab)[0]?.id ?? '');
  upkeep(lab);
  assert.equal(open(lab).length, 0);

  p.clock.set(6 * DAY);
  upkeep(lab);
  assert.deepEqual([lab.view(id).state, lab.view(id).why], ['suspended', 'time']);
  assert.deepEqual(stopped, [id]);
  assert.equal(p.action(waits.action?.id ?? '').state, 'superseded');
  assert.equal(lab.m.inForce(id), false);
  const [said, ...others] = texts(lab, 'mandate_over');
  assert.match(said ?? '', /“Answers Sam about lunch\.”.*stopped/);
  assert.equal(others.length, 0);
  // It was put away when it still had days left. Now that it stands still, it is offered once more.
  const [card] = open(lab);
  const [offer, ...rest] = (await lab.all()).waiting;
  assert.deepEqual([offer?.sheet.mandateId, rest.length, card === undefined], [id, 0, false]);
  assert.ok((offer?.sheet.notAfter ?? 0) > p.clock.now() + 80 * DAY);
  upkeep(lab);
  assert.equal(texts(lab, 'mandate_over').length, 1, 'said once');
  await lab.confirm(lab.sign(offer ?? assert.fail()));
  assert.equal(lab.view(id).state, 'in_force');
  const next = await lab.bound(id, { thread: p.thread() });
  assert.equal(reserve(next.ctx, 1).ok, true);
  assert.equal(await lab.answer(next, lab.replyIn('th-1')), 'allow');
});

test('mandate.over: "Not now" after its end ends it for good', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const id = await lab.made({ notAfter: p.clock.now() + DAY });
  p.clock.set(2 * DAY);
  upkeep(lab);
  notNow(lab, open(lab)[0]?.id ?? assert.fail('it is offered'));
  assert.deepEqual([lab.view(id).state, lab.view(id).why], ['ended', 'time']);
  assert.deepEqual(lab.view(id).terms, []);
  upkeep(lab);
  assert.equal(open(lab).length, 0);
});

/** A sheet that another device signed, which is removed then. */
async function signedByOther(
  t: TestContext,
  draft: Partial<MandateDraft> = {},
): Promise<{ lab: MandateLab; id: string }> {
  const lab = await mandateLab(t);
  const { p, devices } = lab;
  const mac = devices.enrol(p.phone, 'A device');
  devices.signIn(mac);
  const offer = await lab.stage({ notAfter: p.clock.now() + 364 * DAY, ...draft });
  const body = { clientOpId: 'mac-000000000001', selections: [lab.sign(offer, { by: mac })] };
  await p.route('POST /mandates/confirm', { body }, p.context(mac));
  devices.revoke(mac.deviceId);
  upkeep(lab);
  return { lab, id: offer.sheet.mandateId };
}

test('mandate.signer: what a removed device signed is offered alone, and says who signed it', async (t) => {
  const { lab, id } = await signedByOther(t);
  const { p } = lab;
  const removedAt = p.clock.now();
  const other = await lab.made({ purpose: 'Ends soon.', notAfter: p.clock.now() + 2 * DAY });
  upkeep(lab);
  const { waiting } = await lab.all();
  const of = (mandateId: string) => waiting.find((x) => x.sheet.mandateId === mandateId) ?? assert.fail();
  assert.deepEqual([of(id).why, of(id).signer], ['signer', { device: 'A device', removedAt }]);
  assert.deepEqual([of(other).why, of(other).signer], ['renewal', undefined]);
  assert.equal(open(lab).length, 2, 'a card of its own');
  // Nobody keeps the long time that the lost device had given it.
  assert.ok(of(id).sheet.notAfter <= p.clock.now() + 90 * DAY);
  await assert.rejects(lab.confirm(lab.sign(of(id)), lab.sign(of(other))), { code: 'invalid_argument' });
  assert.equal(lab.view(id).state, 'suspended');
  await lab.confirm(lab.sign(of(id)));
  assert.equal(lab.view(id).state, 'in_force');
});

test('mandate.signer: a restore, which revokes every device, says nothing of who signed', async (t) => {
  const { lab, id } = await signedByOther(t);
  const { p } = lab;
  const at = p.read((r) => r.prepare('SELECT max(revoked_at) AS at FROM devices').get()?.['at']);
  p.tx((x) => {
    putMeta(x, 'restored_from', JSON.stringify([{ kind: 'restore', set: 's', startedAt: 1, at }]), 1);
    x.prepare("UPDATE mandates SET state_reason = 'restore' WHERE id = ?").run([id]);
  });
  upkeep(lab);
  const { waiting } = await lab.all();
  assert.deepEqual(
    waiting.map((x) => [x.sheet.mandateId, x.why, x.signer]),
    [[id, 'restore', undefined]],
  );
  assert.equal(open(lab).length, 1);
});

test('mandate.signer: "Not now" ends it', async (t) => {
  const { lab, id } = await signedByOther(t);
  notNow(lab, open(lab)[0]?.id ?? assert.fail('it is offered'));
  assert.deepEqual([lab.view(id).state, lab.view(id).why], ['ended', 'signer_revoked']);
});

test('mandate.signer: "From now on" takes nothing over from it', async (t) => {
  const { lab } = await signedByOther(t, {
    ...{ everyday: true, awayDays: 30 },
    add: [{ tool: 'fixture_other', operation: 'do', subject: { kind: 'job', bot: 'primary', name: 'news' } }],
  });
  const { p } = lab;
  const w = await p.atWork();
  const { action } = await p.propose(w.ctx, lab.replyIn('th-5'));
  assert.equal(p.card(action?.id ?? '').body.choices.includes('always'), false);
});

/** A standing grant from before there were mandates. */
function oldGrant({ p }: MandateLab, thread: string, notAfter: number): string {
  const now = p.clock.now();
  const body: GrantBody = {
    ...mint({
      ...{ grantId: p.newId('grt'), tool: 'fixture_send', operation: 'send', bot: 'primary', space: 'work' },
      subject: { kind: 'conversation', account: p.mail, conversation: thread, recipients: [SAM] },
      ...{ binding: 1, epoch: p.read(epochOf), notAfter },
    }),
    ...{ deviceId: p.phone.deviceId, nonce: newNonce(), issuedAt: now },
  };
  p.tx((t) => {
    putGrant(t, p.port('audit'), p.phone.authority('grant', body), body, now);
    t.prepare("UPDATE grants SET state = 'suspended', state_reason = 'no_mandate' WHERE id = ?").run([
      body.grantId,
    ]);
  });
  return body.grantId;
}

test('migrate.adopt: what had run out by itself is not offered', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  oldGrant(lab, 'th-1', p.clock.now() + DAY);
  oldGrant(lab, 'th-2', p.clock.now() + 60 * DAY);
  p.clock.set(2 * DAY);
  upkeep(lab);
  const [offer] = (await lab.all()).waiting;
  const threads = offer?.terms.map((x) => (x.grant.subject as { conversation?: string }).conversation);
  assert.deepEqual(threads, ['th-2']);
});
