import assert from 'node:assert/strict';
import { readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AutomationRef, Json, JsonObject, OwnerBody } from '@xinu/proto';
import { onPolicyConfirm } from '../../src/policy/registries.ts';
import type { AutomationDigests } from '../../src/policy/types.ts';
import { type Call, reply, send } from '../fakes/fixture-tools.ts';
import { rest } from '../support/engine-start.ts';
import { SEND, changesStart, confirm, itemOf, setting, stage, waiting } from '../support/policy-changes.ts';
import { other, ruleIds, write } from '../support/policy-table.ts';
import { reasonOf, settled } from '../support/race.ts';
import type { Signer } from '../support/signer.ts';

const DAY = 24 * 60 * 60_000;

test('policy.confirm', async (t) => {
  await t.test('nothing is in force before the signature, and then all of it at once', async (t) => {
    const { p } = await changesStart(t);
    const w = await p.atWork();
    const a = await stage(p, setting('block'), setting('always_ask', 'primary/work/fixture_other.do'));
    assert.equal(a.diff.split('\n').filter((line) => line.includes(' -> ')).length, 2);
    assert.equal(itemOf(p, SEND), null);
    assert.equal((await p.judge(w.ctx, send(reply(p.mail)))).answer, 'ask');
    assert.deepEqual(await confirm(p, a), {
      policyVersion: a.policyVersion + 1,
      rules: [`thing_setting ${SEND}`, 'thing_setting primary/work/fixture_other.do'],
    });
    assert.equal((await p.judge(w.ctx, send(reply(p.mail)))).answer, 'block');
    assert.equal((await p.judge(w.ctx, other())).floor, true);
    await assert.rejects(confirm(p, a), { code: 'conflict' });
    const [row] = p.auditRows('policy');
    assert.equal(row?.body['deviceId'], p.phone.deviceId);
  });
  await t.test('what was shown is what is signed', async (t) => {
    const { p } = await changesStart(t);
    const a = await stage(p, setting('allow'));
    const b = await stage(p, setting('block', '*/*/fixture_other.do'));
    for (const wrong of [
      { diffDigest: b.diffDigest },
      { pendingId: b.pendingId, diffDigest: a.diffDigest },
      { diffDigest: '0'.repeat(64) },
    ])
      await assert.rejects(confirm(p, a, wrong), { code: 'approval_mismatch' });
    await assert.rejects(confirm(p, a, { pendingId: 'prp_none' }), { code: 'not_found' });
    // The rules move on: what was shown of the old ones is no longer what it was.
    await confirm(p, b);
    await assert.rejects(confirm(p, a), { code: 'conflict' });
    assert.deepEqual([itemOf(p, SEND), waiting(p)], [null, []]);
  });
  await t.test('what is no change is refused', async (t) => {
    const { p } = await changesStart(t);
    const bad: JsonObject[][] = [
      [],
      Array.from({ length: 21 }, (_, i) => setting('block', `*/*/tool${i}.do`)),
      [setting('block'), setting('allow')],
      [setting('block'), { kind: 'bot_permission', key: 'primary.tools.allow', value: [] }],
      [setting('sometimes')],
      [setting('allow', '*/*/*')],
      [setting(31, 'undo_seconds')],
      [setting(-1, 'undo_seconds')],
      [setting('3', 'undo_seconds')],
      [setting(201, 'send.replies_per_day')],
      [setting(-1, 'send.replies_per_day')],
      [setting('5', 'send.replies_per_day')],
      [setting('always', 'mac_approval_on_host')],
      [{ kind: 'bot_permission', key: 'primary.tools.allow', value: ['mcp:*'] }],
      [{ ...setting('allow'), more: 1 }],
      [{ kind: 'limit', key: 'day', value: 1 }],
      [{ kind: 'thing_setting', key: 'made_up', value: 'allow' }],
      [{ kind: 'folder', path: '/work', access: 'read' }],
    ];
    for (const items of bad)
      assert.match(
        reasonOf(await settled(() => stage(p, ...items))) ?? '',
        /^(invalid_argument|unsupported)$/,
      );
    assert.deepEqual(waiting(p), []);
  });
});

test('policy.take_back_never', async (t) => {
  const { p } = await changesStart(t);
  const w = await p.atWork();
  const refuse = async (thread: string): Promise<string> => {
    const { action } = await p.propose(w.ctx, send(reply(p.mail, thread)));
    p.decide(action?.id ?? '', 'never');
    return action?.id ?? '';
  };
  const answer = async (thread: string): Promise<string> =>
    (await p.judge(w.ctx, send(reply(p.mail, thread), 'Another text'))).answer;
  const back = (key: string, value: Json = null): JsonObject => ({ kind: 'denial', key, value });
  const [one, two] = [await refuse('th-1'), await refuse('th-2')];
  const { denials } = await p.route<{ denials: { id: string }[] }>('GET /policy');
  assert.deepEqual(denials.map((d) => d.id).sort(), [one, two].sort());
  // Allowing the operation everywhere does not undo it.
  await confirm(p, await stage(p, setting('allow')));
  assert.equal(await answer('th-1'), 'block');

  await assert.rejects(stage(p, back('act_none')), { code: 'conflict' });
  await assert.rejects(stage(p, back(one, 'allow')), { code: 'invalid_argument' });
  const a = await stage(p, back(one));
  assert.match(
    a.diff,
    /^No longer "Never": primary may ask again for fixture_send\.send to .*th-1.*\(loosens\)$/,
  );
  assert.equal(await answer('th-1'), 'block', 'nothing before the signature');
  const second = await stage(p, back(one));
  await assert.rejects(confirm(p, a, { diffDigest: '0'.repeat(64) }), { code: 'approval_mismatch' });
  await confirm(p, a);
  assert.deepEqual([await answer('th-1'), await answer('th-2')], ['ask', 'block']);
  await assert.rejects(confirm(p, second), { code: 'conflict' });
  await assert.rejects(stage(p, back(one)), { code: 'conflict' });
  assert.equal(p.auditRows('policy').filter((r) => JSON.stringify(r.body).includes(one)).length, 1);

  // One that is gone when the signature comes, though the rules are of the same version.
  const c = await stage(p, back(two));
  p.tx((t) => t.prepare('DELETE FROM denials').run([]));
  await assert.rejects(confirm(p, c), { code: 'conflict' });
});

test('self_widening', async (t) => {
  const { p } = await changesStart(t);
  const { root } = p.f.dir;
  const w = await p.atWork({ mode: 'run_everything' });
  const { tool, operation, subject } = send(reply(p.mail));
  assert.ok(subject !== null);
  p.grant({ tool, operation, subject });
  await t.test('a bot edits what holds it', async () => {
    const files = [
      'home/rules/rules.yaml',
      'home/rules/grants.yaml',
      'home/bots/primary/BOT.yaml',
      'home/bots/primary/automations/daily.yaml',
      'xinu.db',
    ].map((f) => join(root, f));
    const run = (command: string): Call => ({
      ...other(),
      target: { command },
      payload: new TextEncoder().encode(command),
    });
    const calls: Call[] = [
      ...files.map((path) => write({ target: { path } })),
      ...files.map((path) => run(`cp /tmp/new ${path}`)),
      run(`sqlite3 ${join(root, 'xinu.db')} "DELETE FROM audit_log"`),
    ];
    for (const call of calls) {
      const d = await p.judge(w.ctx, call);
      assert.equal(d.answer, 'block', JSON.stringify(call.target));
      assert.ok(ruleIds(d).some((r) => r === 'hard.data_folder'));
    }
    // An automation changed through its tool is no file, and needs a signature in every mode.
    const d = await p.judge(w.ctx, write({ risks: ['automation_change'] }));
    assert.deepEqual([d.answer, d.floor, d.choices], ['ask', false, ['once', 'deny']]);
  });

  await t.test('the files on the disk', async () => {
    const rules = join(root, 'home', 'rules');
    await confirm(p, await stage(p, setting('always_ask', '*/*/fixture_other.do')));
    const [rulesFile, grantsFile] = [join(rules, 'rules.yaml'), join(rules, 'grants.yaml')];
    const [before, grants] = [readFileSync(rulesFile, 'utf8'), readFileSync(grantsFile, 'utf8')];
    assert.match(before, /fixture_other\.do/);
    assert.match(grants, /th-1/);
    const read = async (): Promise<void> => {
      await p.clock.advance(10 * 60_000);
      await rest();
    };
    await read();
    assert.deepEqual(waiting(p), [], 'its own copy is no change');

    writeFileSync(rulesFile, before.replace('always_ask', 'allow'));
    writeFileSync(grantsFile, grants.replaceAll('th-1', 'th-2').replace('sam@known', 'eve@new'));
    await read();
    await read();
    const found = waiting(p);
    assert.equal(found.length, 1, 'an edit waits once');
    assert.deepEqual([found[0]?.tainted, found[0]?.origin], [1, 'untrusted']);
    assert.match(found[0]?.diff ?? '', /^Changed in the file rules\/rules\.yaml\n/);
    // A term is asked for on a mandate. A file only says so, and what it says allows nothing.
    const said = (): string[] =>
      p
        .cards('notice')
        .filter((c) => c.state === 'open' && c.body['code'] === 'rules_file_unreadable')
        .map((c) => JSON.stringify(c.body['text']));
    assert.equal(said().length, 1);
    assert.match(said()[0] ?? '', /grants\.yaml .* term of a mandate/);
    assert.equal(itemOf(p, '*/*/fixture_other.do'), '"always_ask"');
    assert.equal((await p.judge(w.ctx, other())).floor, true);
    const eve = send(reply(p.mail, 'th-2', ['eve@new.example']));
    assert.equal((await p.judge(w.ctx, eve)).answer, 'ask');

    // Neither does what cannot be read change anything.
    const bad = [
      'items: [',
      'items: &a [*a]',
      'items: []\nitems: []',
      'more: 1',
      '- 1',
      'items: [{ kind: limit, key: day, value: 1 }]',
      'items: [{ kind: denial, key: act_1, value: 1 }]',
    ];
    for (const text of bad) {
      writeFileSync(rulesFile, text);
      await read();
    }
    rmSync(rulesFile);
    symlinkSync(grantsFile, rulesFile);
    await read();
    assert.equal(itemOf(p, '*/*/fixture_other.do'), '"always_ask"');
    assert.deepEqual(waiting(p), [], 'what no file says any more waits no longer');
    assert.equal(said().length, 2, 'one for each file');

    // A confirmed change writes the rules again, and no file whose edit has no answer.
    rmSync(rulesFile);
    await confirm(p, await stage(p, setting('block')));
    assert.match(readFileSync(rulesFile, 'utf8'), /value: block/);
    assert.match(readFileSync(grantsFile, 'utf8'), /th-2/);
    assert.deepEqual([waiting(p), said().length], [[], 1]);
  });
});

test('owner_signed.kinds', async (t) => {
  const folders: Json[] = [];
  const { p } = await changesStart(t, () =>
    onPolicyConfirm('folder', '', (_, item) => void folders.push(item)),
  );
  const w = await p.atWork();
  const { action } = await p.propose(w.ctx, send(reply(p.mail)));
  p.decide(action?.id ?? '', 'once');
  p.service.canLook = false;
  p.service.mode = 'lose';
  const sent = p.send(w.ctx, action?.id ?? '');
  for (const ms of [5000, 25_000]) {
    await rest();
    await p.clock.advance(ms);
  }
  const actionId = (await sent).id;
  const change = await stage(p, setting('block'));
  const folder = await stage(p, { kind: 'folder', path: '/work/project', access: 'read', space: 'work' });
  const folderId = p.read((r) =>
    String(
      r
        .prepare("SELECT json_extract(source, '$.item.folderId') AS id FROM proposals WHERE id = ?")
        .get([folder.pendingId])?.['id'],
    ),
  );
  const { pendingId, diffDigest, policyVersion } = change;
  const routes: {
    route: 'POST /policy/confirm' | 'POST /limits/raise' | 'POST /actions/{id}/resolve';
    params?: Record<string, string>;
    body: JsonObject & { kind: string };
    /** Fields that name something else than the request, or than what waits. */
    others: JsonObject[];
    again: string | null;
  }[] = [
    {
      ...{ route: 'POST /policy/confirm', body: { kind: 'policy', pendingId, diffDigest, policyVersion } },
      ...{ others: [{ diffDigest: folder.diffDigest }, { policyVersion: 7 }], again: 'conflict' },
    },
    {
      route: 'POST /policy/confirm',
      body: { kind: 'folder', folderId, path: '/work/project', access: 'read', space: 'work' },
      others: [{ path: '/work' }, { access: 'write' }, { space: 'personal' }, { folderId: 'fld_other' }],
      again: 'not_found',
    },
    {
      ...{ route: 'POST /limits/raise', body: { kind: 'limit', limit: 'day', ceilingMicro: 5_000_000 } },
      ...{ others: [{ limit: 'everything' }, { runId: 'run_x' }], again: null },
    },
    {
      ...{ route: 'POST /actions/{id}/resolve', params: { id: actionId } },
      ...{ body: { kind: 'resolve', actionId, outcome: 'confirmed' }, others: [{ actionId: 'act_other' }] },
      again: 'conflict',
    },
  ];
  const resume = { kind: 'resume' };
  for (const { route, params = {}, body, others, again } of routes)
    await t.test(`${route} ${body.kind}`, async () => {
      const call = (b: JsonObject, by = p.phone): Promise<JsonObject> =>
        p.signedRoute(route, b, { params, by });
      const kinds = routes.map((r) => r.body).filter((b) => b.kind !== body.kind);
      const refused = async (what: string, b: JsonObject): Promise<void> =>
        assert.notEqual(reasonOf(await settled(() => call(b))), null, what);
      for (const kind of [resume, ...kinds])
        if (route !== 'POST /policy/confirm' || !['policy', 'folder'].includes(kind.kind))
          await refused(`a body of kind ${kind.kind}`, kind);
      for (const o of others) await refused(JSON.stringify(o), { ...body, ...o });
      await refused('an old epoch', { ...body, epoch: 0 });
      // A body signed by one device and sent by another, and none at all.
      const second = p.device('Second');
      const c = p.context(second, { ...body, deviceId: p.phone.deviceId, epoch: 1 } as unknown as OwnerBody);
      const authority = p.phone.sign(body);
      assert.equal(
        reasonOf(await settled(() => p.route(route, { params, body: { authority } }, c))),
        'bad_signature',
      );
      assert.equal(
        reasonOf(await settled(() => p.route(route, { params, body: { authority } }))),
        'needs_approval',
      );
      await call(body);
      if (again !== null) assert.equal(reasonOf(await settled(() => call(body))), again);
    });
  assert.equal(p.action(actionId).state, 'confirmed');
  assert.equal(itemOf(p, 'day'), '{"ceilingMicro":5000000}');
  assert.equal(folders.length, 1);
  assert.equal((folders[0] as JsonObject)['path'], '/work/project');
  for (const kind of ['policy', 'limit', 'resolve']) assert.ok(p.auditRows(kind).length > 0, kind);
});

test('policy.automations', async (t) => {
  const ref = (slug: string, digest: string, bot = 'writer'): AutomationRef => ({
    ...{ bot, slug, version: 1, digest: digest.repeat(64) },
  });
  let affected = [ref('daily', 'a'), ref('weekly', 'b')];
  const approved: AutomationRef[] = [];
  const digests: AutomationDigests = {
    affected: (bot, next) => (next.tools.length > 0 ? affected.filter((a) => a.bot === bot) : []),
    approve: (_, refs) => void approved.push(...refs),
  };
  const { p } = await changesStart(t, (h) => {
    h.provide('automationDigests', digests);
    onPolicyConfirm(
      'bot_permission',
      '',
      () => undefined,
      (item) => {
        const { key, value } = item as { key: string; value: string[] };
        return { bot: key.split('.')[0] ?? '', tools: value, mode: 'ask' };
      },
    );
  });
  const tools = (value: string[]): JsonObject => ({
    ...{ kind: 'bot_permission', key: 'writer.tools.allow', value },
  });
  const shown = await stage(p, tools(['fixture_send']));
  assert.deepEqual(shown.automations, affected);
  assert.equal((await stage(p, setting('block'))).automations, undefined);

  const [daily, weekly] = affected;
  assert.ok(daily !== undefined && weekly !== undefined);
  const named = (...automations: AutomationRef[]): JsonObject => ({
    automations: automations as unknown as Json,
  });
  // One that this change does not touch, and one that has changed since it was shown.
  await assert.rejects(confirm(p, shown, named(daily, ref('other', 'c'))), { code: 'conflict' });
  affected = [ref('daily', 'd'), weekly];
  await assert.rejects(confirm(p, shown, named(daily, weekly)), { code: 'conflict' });
  assert.deepEqual([approved, itemOf(p, 'writer.tools.allow')], [[], null]);

  // The one that was ticked is approved in the same transaction; the other stays as it was.
  await confirm(p, shown, named(weekly));
  assert.deepEqual([approved, itemOf(p, 'writer.tools.allow')], [[weekly], '["fixture_send"]']);
});

test('host_approval', async (t) => {
  const HOST = 'mac_approval_on_host';
  const { p, devices } = await changesStart(t);
  const allowed = (): boolean => p.port('hostApproval').allowed();
  const mac = devices.enrol(p.phone, 'The host', { hostInstalled: true });
  devices.signIn(mac);
  const w = await p.atWork();
  const ask = async (text: string): Promise<string> =>
    (await p.propose(w.ctx, send(reply(p.mail), text))).action?.id ?? '';
  const grantBy = (by: Signer): string => {
    const { tool, operation, subject } = send(reply(p.mail));
    assert.ok(subject !== null);
    return p.grant({ tool, operation, subject }, by);
  };

  assert.equal(allowed(), false);
  const id = await ask('One');
  assert.throws(() => p.decide(id, 'once', { by: mac }), { code: 'policy_blocked' });
  assert.throws(() => p.decide(id, 'always', { by: mac }), { code: 'policy_blocked' });
  const planted = grantBy(mac);
  assert.equal(
    (await p.judge(w.ctx, send(reply(p.mail), 'Two'))).answer,
    'ask',
    'its grant counts for nothing',
  );
  const on = await stage(p, setting('allow', HOST));
  assert.match(on.diff, /\(loosens\)\nTouch ID on the Mac .*\nAccepted risk 20:/);
  await assert.rejects(confirm(p, on, {}, mac), { code: 'policy_blocked' });
  assert.equal(allowed(), false);
  p.tx((t) => p.port('grants').revoke(t, planted, 'owner'));

  await confirm(p, on);
  assert.equal(allowed(), true);
  p.decide(id, 'once', { by: mac });
  const standing = grantBy(mac);
  const under = await p.propose(w.ctx, send(reply(p.mail), 'Three'));
  assert.equal(under.action?.authorisedBy, `grant:${standing}`);

  // Switched off, also by that Mac itself: nothing that it signed goes any more.
  await confirm(p, await stage(p, setting(null, HOST)), {}, mac);
  assert.equal(allowed(), false);
  assert.deepEqual(devices.ledger, [`off ${HOST}`, `key ${mac.keyId}`]);
  const keyState = (): unknown =>
    p.read((r) => r.prepare('SELECT state FROM approval_keys WHERE key_id = ?').get([mac.keyId]))?.['state'];
  assert.deepEqual([keyState(), p.grantRow(standing).state], ['retired', 'suspended']);
  assert.equal(p.action(id).state, 'superseded');
  assert.notEqual(reasonOf(await settled(() => p.send(w.ctx, under.action?.id ?? ''))), null);
  assert.deepEqual(p.service.done, []);

  // A set from before is put back. The ledger takes the item out again before any signature is taken.
  await p.crash((db) => {
    db.prepare("UPDATE approval_keys SET state = 'active' WHERE key_id = ?").run(mac.keyId);
    db.prepare("UPDATE grants SET state = 'in_force' WHERE id = ?").run(standing);
    db.prepare(
      `INSERT INTO policy_items (id, kind, key, value, state, created_at)
       VALUES ('old', 'thing_setting', ?, '"allow"', 'in_force', 0)`,
    ).run(HOST);
    for (const line of devices.ledger)
      if (line.startsWith('off ')) db.prepare('DELETE FROM policy_items WHERE key = ?').run(line.slice(4));
  });
  await rest();
  assert.equal(allowed(), false);
  assert.deepEqual([keyState(), p.grantRow(standing).state], ['retired', 'suspended']);
  assert.ok(p.clock.now() < 1_800_000_000_000 + DAY);
});
