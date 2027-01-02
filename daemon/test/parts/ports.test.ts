import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HealthAnswer } from '@xinu/proto';
import { jobs } from '../../src/engine/registry.ts';
import type { DaemonModule } from '../../src/host.ts';
import { PARTS } from '../../src/parts.ts';
import { xRow } from '../../src/connectors/x/index.ts';
import type { ToolContext } from '../../src/tools/types.ts';
import { accountRow, insert } from '../support/seed-rows.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

test('parts.ports: a part requires ports of core parts alone, wants those of the others, and has a name for the owner', async (t) => {
  const all: DaemonModule[] = [];
  const d = await wholeDaemon(t, [], {
    importer: true,
    swap(m) {
      all.push(m);
      return m;
    },
  });
  assert.deepEqual(d.host.without(), [], 'a whole start leaves nobody out');
  const isCore = new Map(all.map((m) => [m.name, m.core]));
  const ownerOf = (port: DaemonModule['requires'][number]): string | null => d.host.moduleOf('port', port);
  const wrong = all.flatMap((m) => [
    ...m.requires.flatMap((port) =>
      isCore.get(ownerOf(port) ?? '') === true
        ? []
        : [`${m.name} requires ${port}, but ${ownerOf(port) ?? 'nobody'} may be off: name it in wants`],
    ),
    ...(m.wants ?? []).flatMap((port) =>
      isCore.get(ownerOf(port) ?? '') === false
        ? []
        : [`${m.name} wants ${port} of ${ownerOf(port) ?? 'nobody'}: name it in requires`],
    ),
  ]);
  assert.deepEqual(wrong, []);
  assert.deepEqual(
    all.flatMap((m) => (m.core ? [] : [m.name])).sort(),
    Object.keys(PARTS).sort(),
    'the table of the parts names each that may be off, and no other',
  );
});

for (const missing of ['core-tools', 'documents'])
  test(`parts.compose: without ${missing} the daemon starts and the document tool names the missing part`, async (t) => {
    const d = await wholeDaemon(t, [], { missing });
    assert.equal(await d.host.need('compose'), 'ready');
    const tool = d.host
      .port('toolRegistry')
      .all()
      .find((x) => x.name === 'document');
    assert.ok(tool);
    const ctx = { space: 'personal' } as ToolContext;
    const args =
      missing === 'core-tools'
        ? { kind: 'letter', title: 'Letter' }
        : { kind: 'form', title: 'Form', file: 'form.pdf' };
    await assert.rejects(tool.run('start', args, ctx), {
      code: 'unsupported',
      message: missing === 'core-tools' ? /file access/ : /document editor/,
    });
    assert.deepEqual(d.rows('SELECT id FROM documents'), []);
  });

for (const missing of ['core-tools', 'web'])
  test(`parts.transcripts: without ${missing} the tool still starts and says which source is unavailable`, async (t) => {
    const d = await wholeDaemon(t, [], { missing });
    assert.equal(await d.host.need('transcripts'), 'ready');
    const tool = d.host
      .port('toolRegistry')
      .all()
      .find((x) => x.name === 'transcript');
    assert.ok(tool);
    const ctx = { space: 'personal' } as ToolContext;
    if (missing === 'web')
      await assert.rejects(tool.run('link', { url: 'https://example.org/talk' }, ctx), {
        code: 'unsupported',
        message: /web access/,
      });
    else
      await assert.rejects(tool.run('file', { file: 'talk.m4a' }, ctx), {
        code: 'unsupported',
        message: /file access/,
      });
  });

test('parts.texts: without outbound, Messages starts and Health says why sent texts cannot be checked', async (t) => {
  const d = await wholeDaemon(t, [], { missing: 'outbound' });
  assert.equal(await d.host.need('apple-messages'), 'ready');
  assert.ok(d.host.port('textCodes'));
  insert(d.store, 'accounts', [accountRow('acc_00000000000000000000000001', 'apple_messages', {})]);
  const job = jobs.get('texts.handoffs');
  assert.ok(job);
  await job.fn();
  const { components } = (await d.phone.call('GET', '/health')) as unknown as HealthAnswer;
  const row = components.find((c) => c.component === 'texts.handoffs');
  assert.equal(row?.state, 'degraded');
  assert.match(row?.detail ?? '', /Messages/);
});

for (const missing of ['connections', 'web', 'models'])
  test(`parts.x: without ${missing} X still starts and says what it cannot use`, async (t) => {
    const d = await wholeDaemon(t, [], { missing, clockOff: Date.UTC(2027, 0, 5) - Date.now() });
    assert.equal(await d.host.need('x'), 'ready');
    const { connector, meter } = d.host.port('x');
    if (missing === 'models') {
      assert.throws(() => meter.most({ op: 'who' }), { code: 'price_unknown', message: /what X charges/ });
    } else if (missing === 'web') {
      const c = { token: () => Promise.resolve('mock'), entry: () => undefined, claims: () => null };
      await assert.rejects(connector.api.who(c, null), { code: 'unsupported', message: /web access/ });
    } else {
      const id = 'acc_00000000000000000000000001';
      insert(d.store, 'accounts', [accountRow(id, 'x', { x: { id: '1', handle: 'sam' } })]);
      const account = d.store.readTx((r) => xRow(r, id));
      await assert.rejects(
        connector.at(account, () => assert.fail()),
        {
          code: 'unsupported',
          message: /connected accounts/,
        },
      );
    }
  });
