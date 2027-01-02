import assert from 'node:assert/strict';
import { chmodSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ModelSignIn } from '@xinu/proto';
import { modelsModule } from '../../src/models/module.ts';
import { modelOnSocket, ownFolder } from '../support/model-socket.ts';
import { SECRETS } from '../support/secrets.ts';
import { doors, picker, price } from '../support/three-models.ts';
import { fixed, main, says, sign } from '../support/two-models.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const provider = 'claude-proxy';
const open = async (d: WholeDaemon, address: string, withoutKey = false): Promise<ModelSignIn> => {
  const made = await d.phone.change('POST', '/models/doors/claude-proxy', {
    label: 'My proxy',
    address,
    withoutKey,
  });
  return made['signIn'] as unknown as ModelSignIn;
};

test('proxy: a hosted owner cannot open the door or use a restored socket, even for discovery', async (t) => {
  const d = await wholeDaemon(t, [], {
    hosted: { operatorName: 'Robin' },
    // Use the production rule here. The usual harness treats loopback as a remote vendor.
    swap: (m) => (m.name === 'models' ? modelsModule() : m),
  });
  assert.ok(!(await doors(d)).doors.some((w) => w.id === provider));
  const socket = join(ownFolder(t), 'model.sock');
  const server = await modelOnSocket(t, socket, d.server, 'anthropic');
  for (const address of [socket, 'https://localhost/v1', 'https://proxy.example/v1'])
    await assert.rejects(open(d, address), { code: 'not_found' });
  const id = (await doors(d)).signIns[0]?.id ?? assert.fail();
  const before = d.server.requests.length;
  for (const place of [{ socket }, { baseUrl: d.server.baseUrl('anthropic') }]) {
    d.store.tx((tx) => {
      const value = { slug: provider, wire: 'anthropic', ...place, auth: 'none' };
      const config = JSON.stringify({ provider: value });
      tx.prepare('UPDATE accounts SET config = ? WHERE id = ?').run([config, id]);
    });
    await d.host.port('modelFacts').look(id);
    assert.deepEqual(d.host.port('modelControl').models(id), []);
  }
  assert.equal(d.server.requests.length, before);
  assert.equal(server.opened(), 0);
});

test('proxy: an HTTPS address needs its own key and a private socket may omit it', async (t) => {
  const d = await wholeDaemon(t, []);
  const https = await open(d, 'https://localhost:9443/v1');
  assert.equal(https.state, 'needs_key');
  assert.equal(https.address, 'localhost:9443');
  assert.equal(https.keyName, `provider.${provider}.${https.id}`);
  const dir = ownFolder(t);
  const socket = join(dir, 'model.sock');
  const server = await modelOnSocket(t, socket, d.server, 'anthropic');
  chmodSync(dir, 0o750);
  await assert.rejects(open(d, socket, true), { code: 'provider_not_allowed' });
  assert.equal(server.opened(), 0);
  chmodSync(dir, 0o700);
  d.server.catalogue = { says: { data: [{ id: 'claude-latest' }] } };
  const made = await open(d, socket, true);
  assert.equal(made.keyName, undefined);
  assert.equal(made.address, socket);
  assert.equal(made.state, 'works');
  assert.ok(server.opened() > 0);
  const listing = d.server.requests.find((r) => r.headers.host === 'localhost') ?? assert.fail();
  assert.equal(listing.headers['x-api-key'], undefined);
  assert.equal(listing.headers['anthropic-version'], '2023-06-01');
  const profile = d.host.port('modelFacts').signIn(made.id);
  assert.ok(profile !== null && !('fault' in profile) && profile.kind === 'endpoint');
  assert.equal(profile.wire, 'anthropic');
  assert.equal(profile.auth, 'none');
  const [listed] = d.host.port('modelControl').models(made.id);
  assert.equal(listed?.model, 'claude-latest');
  assert.deepEqual(listed?.assumed, ['contextTokens', 'maxOutputTokens']);
  assert.equal(listed?.priced, false);
  assert.notEqual(profile.provider, provider, 'the HTTPS address holds the first slug');
});

test('proxy: signed socket, live catalogue, pinned bot and redacted native request', async (t) => {
  const d = await wholeDaemon(t, [says('fake')]);
  await d.host.need('bots');
  const socket = join(ownFolder(t), 'model.sock');
  const server = await modelOnSocket(t, socket, d.server, 'anthropic');
  const model = 'claude-new';
  d.script.script.models.push({
    provider: 'fake',
    model,
    contextTokens: 200_000,
    capabilities: ['cache', 'reasoning'],
    efforts: ['low', 'high', 'max'],
  });
  const { id: profile, keyName } = await open(d, socket);
  assert.ok(keyName);
  const hand = (value: string) => d.phone.change('POST', `/secrets/${keyName}`, { value });
  const token = ['sk', 'ant', 'oat01', 'test'].join('-');
  for (const value of [token, `  ${token} `]) await assert.rejects(hand(value), { code: 'invalid_argument' });
  assert.equal(server.opened(), 0, 'a subscription token never reaches the proxy');
  await hand('proxy-test-key');
  const ref = { provider, profile, model };
  const models = d.host.port('modelControl').models(profile);
  const levels = models.find((m) => m.model === model)?.efforts;
  assert.deepEqual(levels, ['low', 'high', 'max']);
  price(d, model, 1, 5, provider);
  const id = await d.thread();
  const choose = (choice: ReturnType<typeof fixed>) =>
    d.phone.change('POST', '/models/choice', { role: 'talk', scope: 'thread', id, choice });
  await assert.rejects(choose(fixed(ref)), { code: 'provider_not_allowed' });
  await d.phone.change('POST', '/models/allow', {
    profile,
    spaces: ['personal'],
    models: [model],
    every: false,
    trainsNot: true,
  });
  await sign(d);
  await d.phone.change('POST', '/models/agent', { bot: 'primary', only: ref });
  await assert.rejects(choose(fixed(main)), { code: 'provider_not_allowed' });
  await assert.rejects(choose({ mode: 'automatic', refs: [], effort: 'low' }), { code: 'invalid_argument' });
  await assert.rejects(choose({ ...fixed(ref), effort: 'medium' }), { code: 'invalid_argument' });
  await choose({ ...fixed(ref), effort: 'max' });
  const shown = await picker(d, `scope=thread&id=${id}`);
  const row = shown.groups.flatMap((g) => g.models).find((m) => m.ref.profile === profile && m.isChosen);
  assert.deepEqual(row?.efforts, levels);
  assert.equal(row?.effort, 'max');
  const canary = SECRETS.find((x) => x.name === 'Anthropic') ?? assert.fail();
  assert.equal(await d.ask(id, `A private note: ${canary.text}`), 'succeeded');
  const call = d.server.calls().at(-1) ?? assert.fail();
  assert.equal(call.wire, 'anthropic');
  assert.equal(call.headers['x-api-key'], 'proxy-test-key');
  assert.equal(d.script.seen.at(-1)?.effort, 'max');
  assert.ok(!call.body.includes(canary.secret));
  assert.ok(!d.lines.join('').includes('proxy-test-key'));
  assert.deepEqual(d.host.port('ownModels')(), []);
  d.script.check();
});
