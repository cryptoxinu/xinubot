import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { newKey } from '@xinu/proto/keys';
import { loopback } from '../../src/gateway/loopback.ts';
import { gatewayModule } from '../../src/gateway/module.ts';
import { acknowledged } from '../../src/gateway/ports.ts';
import type { Host } from '../../src/host.ts';
import { reply, send } from '../fakes/fixture-tools.ts';
import { putCard } from '../support/cards.ts';
import { rest } from '../support/engine-start.ts';
import { FakePairingHost, identityOf } from '../support/fake-gateway.ts';
import { shipped } from '../support/shipped.ts';
import { paired } from '../support/paired.ts';
import { policyStart } from '../support/policy-start.ts';
import { ScriptedClients, until } from '../support/scripted-client.ts';

test('joined.order: who uses a part comes after it', async (t) => {
  const { g } = await paired(t);
  const names = shipped({ dir: g.dir, redactor: g.f.redactor }).map((m) => m.module.name);
  assert.deepEqual(names, [
    ...['store', 'up', 'restore', 'helper', 'installation', 'host', 'models', 'model-control', 'agent-loop'],
    ...['claude-plan', 'codex-plan', 'antigravity-plan', 'bots', 'task-rules'],
    ...[
      'core-tools',
      'core-shell',
      'nodes',
      'house',
      'skills',
      'documents',
      'file-jobs',
      'meetings',
      'compose',
      'pictures',
      'trackers',
      'money',
      'capture',
      'sheet-links',
      'systems',
      'task-lookup',
      'tasks',
      'task-routines',
      'web',
      'transcripts',
      'browser',
      'credentials',
      'credentials_codes',
      'vault_use',
      'checkout',
      'errands',
      'calls',
      'call-stops',
      'voices',
      'outbound',
      'computers',
      'lent',
      'connections',
      'cloud-files',
      'mcp',
      'extensions',
      'protection',
      'mail',
      'more-connections',
      'telegram',
      'apple-messages',
      'apple-notes',
      'calendar-contacts',
      'github-notices',
      'slack',
      'x',
      'lookups',
      'policy',
      'tries',
      'unlock',
      'health-days',
      'access',
      'silence',
      'attention-rules',
      'engine',
      'ledger',
      'purge',
      'memory',
      'wiki',
      'find',
      'delegation',
      'backup',
      'export',
      'mac',
      'desk-work',
      'scheduler',
      'triggers',
      'answering',
      'houseRules',
      'attention',
      'finders',
      'ways',
      'vault',
      'views',
      'second-opinion',
      'retention',
      'update',
      'shipped',
      'try',
      'features',
      'gateway',
      'push',
    ],
  ]);
});

test('joined.flood: a tap on the summary shows what waited behind it', async (t) => {
  const identity = identityOf(newKey());
  const listener = loopback({ port: 0 });
  const p = await policyStart(t, {
    wire(h: Host) {
      h.provide('identity', identity);
      h.provide('pairingHost', new FakePairingHost(() => h));
    },
    signed: 'by the gateway',
    more: [gatewayModule({ listener, release: false })],
  });
  const stop = await p.port('gateway').listen();
  try {
    const phone = await new ScriptedClients(t, { port: listener.port, clock: p.clock })
      .device('phone')
      .pair(p.port('pairing').begin().qr);
    p.known(p.mail, 'sam@known.example');
    const w = await p.atWork();
    const asks = [];
    for (let i = 0; i < 12; i++)
      asks.push(await p.propose(w.ctx, send(reply(p.mail, `thread-${i}`), `Text ${i}`)));
    assert.equal(p.cards('approval').length, 10);
    const flood = (): ReturnType<typeof p.cards>[number] | undefined =>
      p.cards('notice').find((c) => c.body['code'] === 'approval_flood');
    const notice = flood();
    assert.ok(notice !== undefined);
    await w.end({
      ...{ state: 'needs_owner', needs: 'approval', ref: asks[10]?.action?.id ?? '' },
      until: p.clock.now() + 60_000,
    });

    await phone.answer(notice.id, { action: 'ack' });
    await rest();
    assert.equal(flood()?.state, 'resolved');
    assert.deepEqual(
      p.cards('approval').map((c) => c.body['actionId']),
      asks.map((a) => a.action?.id),
    );
    // Shown, and approved by nobody.
    assert.ok(asks.every((a) => p.action(a.action?.id ?? '').state === 'proposed'));
  } finally {
    await stop();
  }
});

test('joined.flood: the summary is acknowledged after a restart while paused', async (t) => {
  const { g, phone } = await paired(t, { realEngine: true });
  const notice = putCard(g, g.thread(), {
    kind: 'notice',
    body: { code: 'approval_flood', text: '1 more waits. OK shows it.', actions: ['ack'] },
  });
  await phone.change('POST', '/pause');
  await g.restart();
  assert.equal(g.rows("SELECT value FROM meta WHERE key = 'paused'")[0]?.['value'], '1');
  assert.equal(acknowledged.moduleOf('approval_flood'), 'policy');
  // It is ready, and not only answering as each core module does: its own work runs too (`whenPaused`).
  const policy = (): unknown => g.running.health().find((m) => m.module === 'policy')?.state;
  await until(() => policy() === 'ready', 'the policy');
  await phone.answer(notice, { action: 'ack' });
  const [card] = g.rows('SELECT state, resolved_by FROM cards WHERE id = ?', notice);
  assert.deepEqual(card, { state: 'resolved', resolved_by: phone.id });
});

test('joined.revoke: said again by the host after a restart, it is done once, and the audit log is whole', async (t) => {
  const { g, phone, add } = await paired(t, { realEngine: true });
  const mac = await add('mac');
  const at = g.clock.now();
  g.host.port('devices').revoke(mac.id, 'host');
  await g.clock.advance(5000);
  await g.restart();
  g.host.port('devices').revoke(mac.id, 'host');
  const devices = (await phone.call('GET', '/devices'))['devices'] as JsonObject[];
  const [gone] = devices.filter((d) => d['id'] === mac.id);
  assert.deepEqual([gone?.['state'], gone?.['revokedAt'], gone?.['canApprove']], ['revoked', at, false]);
  const kinds = g.rows('SELECT kind, body FROM audit_log ORDER BY n');
  assert.equal(kinds.filter((r) => r['kind'] === 'revoke' && String(r['body']).includes(mac.id)).length, 1);
  assert.ok(g.host.port('auditLog').verify().ok);
});

test('joined.decline: a device puts a waiting change away without an approval key', async (t) => {
  const { g, phone, add } = await paired(t, { realEngine: true });
  const stage = async (): Promise<string> => {
    const items = [{ kind: 'thing_setting', key: '*/*/mail.send', value: 'block' }];
    return (await phone.change('POST', '/policy/pending', { items }))['pendingId'] as string;
  };
  const waiting = async (): Promise<unknown[]> =>
    ((await phone.call('GET', '/policy'))['pending'] as JsonObject[]).map((p) => p['pendingId']);
  const id = await stage();
  assert.deepEqual(await waiting(), [id]);
  const cli = await add('cli');
  await cli.change('POST', `/policy/pending/${id}/decline`);
  assert.deepEqual(await waiting(), []);
  await assert.rejects(phone.change('POST', `/policy/pending/${id}/decline`));
  const rows = g.rows("SELECT body FROM audit_log WHERE kind = 'policy'");
  assert.equal(rows.filter((r) => String(r['body']).includes(cli.id)).length, 1);
});
