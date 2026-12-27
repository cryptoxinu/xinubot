import assert from 'node:assert/strict';
import { test } from 'node:test';
import { onPolicyConfirm } from '../../src/policy/registries.ts';
import type { CardContent } from '../../src/store/index.ts';
import { digest, question } from '../support/cards.ts';
import { rest } from '../support/engine-start.ts';
import { changesStart, confirm, itemOf, setting, stage, waiting } from '../support/policy-changes.ts';
import { other, ruleIds, write } from '../support/policy-table.ts';
import { reasonOf, settled } from '../support/race.ts';
import { sample } from '../support/routes.ts';
import { NO_LABELS } from '../support/temp-store.ts';

const MODE = 'primary.mode';
const HOST = 'mac_approval_on_host';

test('policy.mode_now: a run at work keeps "run everything" only as long as its signature counts', async (t) => {
  const { p, devices } = await changesStart(t);
  const lost = p.device('The lost phone');
  p.item('bot_permission', MODE, 'run_everything', lost);
  const w = await p.atWork({ mode: 'run_everything' });
  assert.equal((await p.judge(w.ctx, other())).answer, 'allow');
  const before = await p.propose(w.ctx, other());
  assert.equal(before.action?.authorisedBy, 'policy');

  devices.dropApproval(lost.deviceId, lost.keyId, lost.deviceId);
  assert.equal(p.run(w.run.id).mode, 'run_everything', 'what it was given stands as it was');
  assert.deepEqual(ruleIds(await p.judge(w.ctx, other())), ['mode.ask']);
  assert.notEqual(reasonOf(await settled(() => p.send(w.ctx, before.action?.id ?? ''))), null);
  assert.deepEqual(p.service.done, [], 'the last word before the act says so, too');

  await p.crash();
  assert.equal((await p.judge(w.ctx, other())).answer, 'ask', 'also after a start');
  // The owner signs it with the phone that they have.
  p.item('bot_permission', MODE, 'run_everything');
  assert.equal((await p.judge(w.ctx, other())).answer, 'allow');
});

test('policy.mode_now: what the owner takes from a bot, the runs that it began lose at once', async (t) => {
  const { p } = await changesStart(t);
  const w = await p.atWork({ mode: 'run_everything' });
  const child = p.child(w.run.id);
  p.tx((x) => x.prepare("UPDATE runs SET bot = 'research' WHERE id = ?").run([child]));
  p.item('bot_permission', 'research.mode', 'run_everything');
  const below = { run: p.run(child) };
  assert.equal((await p.judge(below, write())).answer, 'allow');
  p.item('bot_permission', MODE, 'read_only');
  assert.deepEqual(ruleIds(await p.judge(below, write())), ['mode.read_only']);
});

test('policy.device_gone: what a removed device began goes on, and asks the owner on another one', async (t) => {
  const { p, devices } = await changesStart(t);
  p.item('bot_permission', MODE, 'run_everything');
  const lost = p.device('The lost phone');
  const w = await p.atWork({ mode: 'run_everything', device: lost.deviceId });
  const child = { run: p.run(p.child(w.run.id)) };
  for (const at of [w.ctx, child]) assert.equal((await p.judge(at, other())).answer, 'allow');
  const before = await p.propose(w.ctx, other());

  devices.revoke(lost.deviceId);
  for (const at of [w.ctx, child]) assert.deepEqual(ruleIds(await p.judge(at, other())), ['device_gone']);
  assert.notEqual(reasonOf(await settled(() => p.send(w.ctx, before.action?.id ?? ''))), null);
  assert.deepEqual(p.service.done, []);
  assert.equal(p.run(w.run.id).state, 'running', 'it goes on');
  assert.equal((await p.judge(w.ctx, write())).answer, 'allow', 'and works in its own place');

  const { action } = await p.propose(w.ctx, other());
  assert.match(String(p.card(action?.id ?? '').body.rule), /was removed/);
  p.decide(action?.id ?? '', 'once');
  await p.send(w.ctx, action?.id ?? '');
  assert.equal(p.service.done.length, 1);
  await w.end();
  const next = await p.atWork({ mode: 'run_everything' });
  assert.equal((await p.judge(next.ctx, other())).answer, 'allow', 'a run of another device is as before');
});

test('policy.device_gone: an answer from a removed device counts as its word', async (t) => {
  const { p, devices } = await changesStart(t);
  p.item('bot_permission', MODE, 'run_everything');
  const lost = p.device('The lost phone');
  const answered = async (card: CardContent) => {
    const w = await p.atWork({ mode: 'run_everything' });
    const createdBy = card.kind === 'redact_review' ? 'bot' : 'engine';
    const of = { threadId: w.run.threadId, runId: w.run.id, createdBy, labels: NO_LABELS } as const;
    const id = p.tx((x) => x.putCard({ ...of, ...card }));
    p.tx((x) => x.updateCard(id, { state: 'resolved', resolvedBy: lost.deviceId }));
    assert.equal((await p.judge(w.ctx, other())).answer, 'allow', card.kind);
    return w;
  };
  const draft: CardContent = { kind: 'draft', body: sample('DraftCard') };
  const review: CardContent = {
    kind: 'redact_review',
    body: {
      ...{ jobId: `fjb_${'0'.repeat(26)}`, name: 'plan.pdf', digest: 'a'.repeat(64) },
      ...{ pages: [], places: [] },
    },
  };
  // What it did to a card that asks nothing steers nothing.
  const all = [
    ...[await answered(question()), await answered(draft), await answered(review)],
    await answered(digest()),
  ];
  devices.revoke(lost.deviceId);
  assert.deepEqual(await Promise.all(all.map(async (w) => (await p.judge(w.ctx, other())).answer)), [
    'ask',
    'ask',
    'ask',
    'allow',
  ]);
});

test('policy.host_approval: the keys of that Mac go also when the phone that signed the setting is gone', async (t) => {
  const { p, devices } = await changesStart(t);
  const mac = devices.enrol(p.phone, 'The host', { hostInstalled: true });
  devices.signIn(mac);
  await confirm(p, await stage(p, setting('allow', HOST)));
  assert.equal(p.port('hostApproval').allowed(), true);
  devices.revoke(p.phone.deviceId);
  assert.equal(p.port('hostApproval').allowed(), false);
  await p.crash();
  await rest();
  assert.equal(p.health().find((h) => h.module === 'policy')?.state, 'ready');
  const row = p.read((r) => r.prepare('SELECT state FROM approval_keys WHERE key_id = ?').get([mac.keyId]));
  assert.equal(row?.['state'], 'retired');
});

test('policy.folder_lapses: a wish that was shown before a folder was confirmed is asked for anew', async (t) => {
  const { p } = await changesStart(t, () => {
    onPolicyConfirm('folder', '', () => undefined);
  });
  const old = await stage(p, setting('block'));
  const folder = await stage(p, { kind: 'folder', path: '/work/project', access: 'read', space: 'work' });
  const folderId = p.read((r) =>
    String(
      r
        .prepare("SELECT json_extract(source, '$.item.folderId') AS id FROM proposals WHERE id = ?")
        .get([folder.pendingId])?.['id'],
    ),
  );
  await p.signedRoute('POST /policy/confirm', {
    ...{ kind: 'folder', folderId, path: '/work/project', access: 'read', space: 'work' },
  });
  assert.deepEqual(waiting(p), []);
  const next = await stage(p, setting('block'));
  assert.notEqual(next.pendingId, old.pendingId);
  await confirm(p, next);
  assert.equal(itemOf(p, '*/*/fixture_send.send'), '"block"');
});
