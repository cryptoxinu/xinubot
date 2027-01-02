import assert from 'node:assert/strict';
import { chmodSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ModelSignIn } from '@xinu/proto';
import type { UseView } from '../../src/model-control/usage.ts';
import { modelsModule } from '../../src/models/module.ts';
import type { EndpointProfile } from '../../src/models/profiles.ts';
import { ProxyUsage, proxyWindow, tightest } from '../../src/models/proxy-usage.ts';
import { quotaIn } from '../../src/models/transport.ts';
import { contextPolicy } from '../../src/runtime/provider-check.ts';
import { NONE } from '../../src/tools/labels.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { modelOnSocket, ownFolder } from '../support/model-socket.ts';
import { SECRETS } from '../support/secrets.ts';
import { doors, picker, price } from '../support/three-models.ts';
import { fixed, main, says, sign } from '../support/two-models.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const provider = 'claude-proxy';
const open = async (
  d: WholeDaemon,
  address: string,
  withoutKey = false,
  label = 'My proxy',
): Promise<ModelSignIn> => {
  const made = await d.phone.change('POST', '/models/doors/claude-proxy', {
    label,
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
  for (const place of [
    { socket },
    { baseUrl: d.server.baseUrl('anthropic') },
    { baseUrl: 'https://proxy.example/v1', auth: 'api_key' },
  ]) {
    d.store.tx((tx) => {
      const value = { slug: provider, wire: 'anthropic', auth: 'none', ...place };
      const config = JSON.stringify({ provider: value });
      tx.prepare('UPDATE accounts SET config = ? WHERE id = ?').run([config, id]);
    });
    await d.host.port('modelFacts').look(id);
    await d.phone.call('GET', '/models/usage');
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
  let reads = 0;
  const server = await modelOnSocket(t, socket, d.server, 'anthropic', () => {
    reads++;
    return undefined;
  });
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
  const reset = d.host.clock.now() + 60_000;
  d.server.headers = {
    'anthropic-ratelimit-input-tokens-limit': '1000',
    'anthropic-ratelimit-input-tokens-remaining': '50',
    'anthropic-ratelimit-input-tokens-reset': new Date(reset).toISOString(),
    'x-ratelimit-limit-requests': '10',
    'x-ratelimit-remaining-requests': '9',
    'x-ratelimit-reset-requests': '5m',
  };
  assert.equal(await d.ask(id, `A private note: ${canary.text}`), 'succeeded');
  const usage = (await d.phone.call('GET', '/models/usage')) as unknown as UseView;
  const account = usage.profiles.find((p) => p.profile === profile)?.account;
  assert.equal(account?.role, 'active');
  assert.equal(account?.leftPct, 5);
  assert.equal(account?.resetsAt, reset);
  assert.equal(account?.status, 'near_limit');
  assert.deepEqual((await doors(d)).signIns.find((p) => p.id === profile)?.account, account);
  assert.equal(reads, 0, 'an ordinary answer already supplied the quota');
  const call = d.server.calls().at(-1) ?? assert.fail();
  assert.equal(call.wire, 'anthropic');
  assert.equal(call.headers['x-api-key'], 'proxy-test-key');
  assert.equal(d.script.seen.at(-1)?.effort, 'max');
  assert.ok(!call.body.includes(canary.secret));
  assert.ok(!d.lines.join('').includes('proxy-test-key'));
  assert.deepEqual(d.host.port('ownModels')(), []);
  d.script.check();
});

test('proxy: distinct private accounts share picker controls, never a permission or a bot pin', async (t) => {
  const d = await wholeDaemon(t, []);
  await d.host.need('bots');
  const dir = ownFolder(t);
  const model = 'claude-test';
  d.script.script.models.push({
    provider: 'fake',
    model,
    contextTokens: 200_000,
    capabilities: ['cache', 'reasoning'],
    efforts: ['low', 'high', 'max'],
  });
  let reads = 0;
  let usedPct = 25;
  const resetsAt = d.host.clock.now() + 3_600_000;
  const link = async (label: string, slug: string) => {
    const socket = join(dir, label + '.sock');
    await modelOnSocket(t, socket, d.server, 'anthropic', () => {
      reads++;
      return label === 'First' ? undefined : { usedPct, resetsAt, account: 'ignore-remote-identity' };
    });
    const { id } = await open(d, socket, true, label);
    price(d, model, 1, 5, slug);
    return { provider: slug, profile: id, model };
  };
  const first = await link('First', provider);
  const next = await link('Second', provider + '-2');
  const allow = async (profile: string) => {
    const asked = await d.phone.change('POST', '/models/allow', {
      profile,
      spaces: ['personal'],
      models: [model],
      every: false,
      trainsNot: true,
    });
    assert.equal(await sign(d), asked['pendingId']);
  };
  await allow(first.profile);
  const space = { role: 'talk', scope: 'space', id: 'personal' };
  const chosen = await d.phone.change('POST', '/models/choice', { ...space, choice: fixed(first) });
  assert.equal(await sign(d), chosen['pendingId']);
  assert.equal(reads, 0);
  const [page, usage] = await Promise.all([doors(d), d.phone.call('GET', '/models/usage')]);
  const group = page.accounts?.groups.find((g) => g.door === provider) ?? assert.fail();
  assert.equal(group.maySwitch, true);
  assert.deepEqual(new Set(group.accounts), new Set([first.profile, next.profile]));
  assert.equal(page.accounts?.switching, 'manual');
  assert.equal(page.signIns.find((s) => s.id === first.profile)?.account?.leftPct, undefined);
  assert.equal(page.signIns.find((s) => s.id === next.profile)?.account?.leftPct, 75);
  assert.ok(!JSON.stringify([page, usage, d.lines]).includes('ignore-remote-identity'));
  assert.equal(reads, 2, 'concurrent reads share the same lookup including a 404');
  const pick = () =>
    d.store.readTx((r) =>
      d.host.port('accountPool').pick(r, { provider, model }, contextPolicy(NONE, 'personal')),
    );
  d.later(1000);
  await d.phone.change('POST', '/models/automatic', { firstAccount: next.profile });
  assert.deepEqual(pick(), { ref: first }, 'the other address has no permission here');
  await allow(next.profile);
  assert.deepEqual(pick(), { ref: next });
  const health = { ...contextPolicy(NONE, 'personal'), health: true };
  const choices = d.host.port('modelControl').choices([first, next], health);
  assert.equal(choices.length, 2);
  assert.ok(choices.every((c) => c.skipped?.why === 'policy'));
  const active = async () => {
    const { signIns } = await doors(d);
    return signIns.find((s) => s.account?.role === 'active' && group.accounts.includes(s.id));
  };
  assert.equal((await active())?.label, 'Second');
  assert.match((await doors(d)).accounts?.summary ?? '', /Second \(active\): 75% left, full again/);
  assert.equal(reads, 2);
  const shown = await picker(d, 'scope=space&id=personal');
  const proxyGroup = shown.groups.find((g) => g.name === 'Claude proxy') ?? assert.fail();
  const rows = proxyGroup.models.filter((m) => m.ref.model === model);
  assert.deepEqual(new Set(rows.map((m) => m.signIn)), new Set(['First', 'Second']));
  assert.equal(rows.find((m) => m.answersNow)?.ref.profile, next.profile);

  usedPct = 100;
  d.later(301_000);
  assert.equal((await active())?.account?.status, 'exhausted');
  assert.equal(reads, 4);
  assert.ok('no' in pick(), 'Manual waits for the selected account');
  await d.phone.change('POST', '/models/automatic', { switching: 'automatic' });
  assert.deepEqual(pick(), { ref: first });
  assert.equal((await active())?.label, 'First');
  await d.phone.change('POST', '/models/agent', { bot: 'primary', only: first });
  usedPct = 20;
  d.later(301_000);
  assert.equal((await active())?.label, 'Second');
  const answering = async (space: string) => {
    const pinned = await picker(d, `scope=bot&id=primary&space=${space}`);
    assert.deepEqual(pinned.agent?.only, first);
    return pinned.groups.flatMap((g) => g.models.filter((m) => m.answersNow).map((m) => m.ref));
  };
  assert.deepEqual(await answering('personal'), [first]);
  assert.deepEqual(await answering('work'), [], 'the pin grants no permission in another space');
});

test('proxy: only bounded percentages and valid resets count, with no guess after a reset', () => {
  const now = Date.UTC(2026, 5, 1);
  const resetsAt = now + 3_600_000;
  const valid = { utilization: 93, resets_at: new Date(resetsAt).toISOString() };
  assert.deepEqual(proxyWindow({ five_hour: valid, seven_day: { utilization: 20 } }, now), {
    left: 7,
    of: 100,
    resetsAt,
  });
  const expired = { usedPct: 5, resetsAt: now };
  const invalid = [null, [], { usedPct: -1 }, { usedPct: 101 }, { usedPct: '50' }, expired];
  for (const v of invalid) assert.equal(proxyWindow(v, now), undefined);
  const headers = new Headers({
    'x-ratelimit-limit': '20',
    'x-ratelimit-remaining': '0',
    'x-ratelimit-reset': String(resetsAt / 1000),
    'anthropic-ratelimit-tokens-remaining': '9'.repeat(400),
  });
  const seen = quotaIn(headers, now) ?? assert.fail();
  assert.deepEqual(tightest(seen), { left: 0, of: 20, resetsAt });
  assert.equal(seen.tokens, undefined);
});

test('proxy: a limit expires at reset and no observation follows a replaced key', () => {
  const clock = new FakeClock();
  const cache = new ProxyUsage(clock);
  const p: EndpointProfile = {
    provider,
    profile: 'one',
    kind: 'endpoint',
    wire: 'anthropic',
    auth: 'api_key',
    keyName: 'proxy',
    baseUrl: 'https://proxy.example/v1',
    models: [],
    allowance: null,
    paused: false,
    signInLost: false,
    rev: 1,
    binding: 1,
  };
  const seenAt = clock.now();
  const resetsAt = seenAt + 60_000;
  cache.heard(p, { requests: { left: 0, of: 10, resetsAt }, seenAt });
  assert.equal(cache.until(p), resetsAt);
  assert.equal(cache.read({ ...p, binding: 2 }), null);
  clock.set(60_000);
  assert.equal(cache.until(p), undefined);
  const next = { ...p, binding: 2 };
  cache.heard(next, { tokens: { left: 25, of: 100, snapshot: true }, seenAt: clock.now() });
  cache.heard(p, { tokens: { left: 0, of: 100, snapshot: true }, seenAt: clock.now() });
  assert.equal(cache.read(next)?.tokens?.left, 25);
  clock.set(301_000);
  assert.equal(cache.read(next), null);
});
