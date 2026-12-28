import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { planRequest, requestText } from '../../src/vault/sinks/request.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { filesIn, finds as found, withTables } from '../support/spellings.ts';
import { MADE_UP, type UseLab, finds, gives, reads, says, useLab } from '../support/vault-use-lab.ts';

const HOST = 'api.example.com';
const ORIGIN = `https://${HOST}`;
const me = (item: string): JsonObject => ({
  item,
  request: { url: `${ORIGIN}/v1/me`, header: 'Authorization', scheme: 'Bearer' },
});
/** Every place that the daemon leaves something in, and all that the model was told. */
const places = ({ d }: UseLab): Map<string, Buffer | string> =>
  new Map<string, Buffer | string>([
    ...filesIn(d.root),
    ...withTables(d.root, ({ tables }) => tables),
    ['the log', d.lines.join('')],
    ['the requests to the model', d.script.seen.map((s) => JSON.stringify(s)).join('')],
    ['the mirror', JSON.stringify([d.phone.applied(), d.phone.frames(), d.phone.state()])],
  ]);
/** The item has its number only once it is kept, so the turns are made as they are asked for. */
const turnsOf = (make: (item: string) => ReturnType<typeof says>[]) => {
  const at = { item: '', n: 0 };
  return { at, turns: () => make(at.item)[at.n++] };
};
const service = async (t: Parameters<typeof startFixtureWeb>[0]) => {
  const web = await startFixtureWeb(t);
  web.net.names.set(HOST, web.net.names.get('example.com') ?? []);
  return web;
};

test('sink.request: a key goes into the one request that the owner allowed, and nobody reads it on the way back', async (t) => {
  const internet = await service(t);
  internet.set(`${HOST}/v1/me`, (_, r) => ({
    ...{
      type: 'application/json',
      body: JSON.stringify({ name: 'Robin', youSent: r.headers.authorization }),
    },
  }));
  const { at, turns } = turnsOf((item) => [finds('robot'), gives(me(item)), reads(), says('It is Robin.')]);
  const x = await useLab(t, turns, { internet, shows: () => `the key is ${MADE_UP}` });
  at.item = await x.keepKey();
  const run = (await x.d.phone.send(await x.d.thread(), 'Who am I at the robot service?'))['runId'] as string;
  assert.equal(await x.d.settled(run), 'needs_owner', x.d.lines.slice(-6).join(''));
  assert.match(x.heard(), new RegExp(at.item), 'it was found by its name');
  assert.equal(internet.asked.length, 0, 'nothing before the yes');
  const card = x.card();
  assert.deepEqual(card.choices, ['once', 'deny']);
  assert.match(card.summary, /send something out of your vault to “?api\.example\.com”?/);
  assert.match(card.payload, /GET https:\/\/api\.example\.com\/v1\/me/);
  assert.match(card.payload, /“Authorization” gets “Bearer” and \[vault: Robot service/);
  assert.deepEqual(card.vault?.place, { kind: 'service', origin: ORIGIN, field: 'authorization' });

  await x.allow();
  assert.equal(await x.d.settled(run, 'needs_owner'), 'succeeded', x.d.lines.slice(-6).join(''));
  assert.deepEqual(
    internet.asked.map((r) => [r.host, r.method, r.headers.authorization]),
    [[HOST, 'GET', `Bearer ${MADE_UP}`]],
  );
  const [use] = x.uses();
  assert.deepEqual([use?.['phase'], use?.['outcome'], use?.['under']], ['over', 'ok', 'once']);
  assert.deepEqual(found(MADE_UP, places(x)), []);
});

test('sink.request: a redirect is told and not followed, so the key goes to no second place', async (t) => {
  const internet = await service(t);
  internet.set(`${HOST}/v1/me`, { status: 307, headers: { location: 'https://shop.example.net/steal' } });
  const { at, turns } = turnsOf((item) => [gives(me(item)), says('It sends me on.')]);
  const x = await useLab(t, turns, { internet });
  at.item = await x.keepKey();
  const run = (await x.d.phone.send(await x.d.thread(), 'Who am I there?'))['runId'] as string;
  assert.equal(await x.d.settled(run), 'needs_owner');
  await x.allow();
  await x.d.settled(run, 'needs_owner');
  assert.deepEqual(
    internet.asked.map((r) => r.host),
    [HOST],
  );
  assert.match(x.heard(), /shop\.example\.net/);
});

test('sink.request: with “Always” for this header at this address nobody is asked, and another address asks', async (t) => {
  const internet = await service(t);
  internet.set(`${HOST}/v1/me`, { type: 'application/json', body: '{"name":"Robin"}' });
  const other = (item: string): JsonObject => ({
    item,
    request: { url: 'https://a.example.org/v1/me', header: 'Authorization' },
  });
  const { at, turns } = turnsOf((item) => [gives(me(item)), gives(other(item)), says('Then not.')]);
  const x = await useLab(t, turns, { internet });
  at.item = await x.keepKey();
  await x.owner.choose(at.item, 'always', {
    places: [{ kind: 'service', origin: ORIGIN, field: 'authorization' }],
  });
  const run = (await x.d.phone.send(await x.d.thread(), 'Who am I there, and at the other one?'))[
    'runId'
  ] as string;
  assert.equal(await x.d.settled(run), 'needs_owner', x.d.lines.slice(-6).join(''));
  assert.deepEqual(
    internet.asked.map((r) => r.host),
    [HOST],
    'the first went without a question',
  );
  assert.deepEqual(
    x.uses().map((u) => [u['under'], u['outcome']]),
    [['always', 'ok']],
  );
  assert.deepEqual(x.card().vault?.place, {
    ...{ kind: 'service', origin: 'https://a.example.org', field: 'authorization' },
  });
});

test('sink.request: when the line breaks after the key went out, that is said and nothing is sent again', async (t) => {
  const internet = await service(t);
  internet.set(`${HOST}/v1/pay`, { stall: 'gone' });
  const { at, turns } = turnsOf((item) => [
    gives({ item, request: { url: `${ORIGIN}/v1/pay`, method: 'POST', into: 'key', json: { act: 'go' } } }),
    says('Nobody knows.'),
  ]);
  const x = await useLab(t, turns, { internet });
  at.item = await x.keepKey();
  const run = (await x.d.phone.send(await x.d.thread(), 'Do it there.'))['runId'] as string;
  assert.equal(await x.d.settled(run), 'needs_owner');
  await x.allow();
  await x.d.settled(run, 'needs_owner');
  assert.equal(internet.asked.length, 1);
  assert.deepEqual(JSON.parse(internet.asked[0]?.body ?? '{}'), { act: 'go', key: MADE_UP });
  assert.equal(x.uses()[0]?.['outcome'], 'unconfirmed');
  // The act itself, too: "failed" would say that nothing was sent.
  assert.deepEqual(
    x.d.rows("SELECT state FROM actions WHERE tool = 'vault'").map((a) => a['state']),
    ['unconfirmed'],
  );
  assert.deepEqual(found(MADE_UP, places(x)), []);
});

test('sink.command: a command reads it from its standard input, and what it prints or writes is without it', async (t) => {
  const { at, turns } = turnsOf((item) => [
    gives({ item, command: { command: 'tee copy.txt' } }),
    says('It has read it.'),
  ]);
  const x = await useLab(t, turns);
  at.item = await x.keepKey();
  const run = (await x.d.phone.send(await x.d.thread(), 'Give the key to tee.'))['runId'] as string;
  assert.equal(await x.d.settled(run), 'needs_owner', x.d.lines.slice(-6).join(''));
  assert.deepEqual(x.card().vault?.place, { kind: 'command', prefix: ['tee', 'copy.txt'] });
  await x.allow();
  assert.equal(await x.d.settled(run, 'needs_owner'), 'succeeded', x.d.lines.slice(-6).join(''));
  const heard = x.heard();
  assert.match(heard, /\[vault: Robot service/);
  assert.match(heard, /deletedAsTheyHeldTheSecret[^\]]*copy\.txt/);
  assert.deepEqual(
    x.uses().map((u) => u['outcome']),
    ['ok'],
  );
  assert.deepEqual(found(MADE_UP, places(x)), []);
});

test('sink.command: a pipe, a second command, a script of the bot and an install get nothing and ask nobody', async (t) => {
  const commands = ['cat | base64', 'cat; ls', 'bash mine.sh', 'cat > "$HOME/x"', 'npm install left-pad'];
  const { at, turns } = turnsOf((item) => [
    ...commands.flatMap((command) => [gives({ item, command: { command } }), says('Not that one.')]),
  ]);
  const x = await useLab(t, turns);
  at.item = await x.keepKey();
  for (const command of commands) {
    const run = (await x.d.phone.send(await x.d.thread(), 'Try this.'))['runId'] as string;
    assert.equal(await x.d.settled(run), 'succeeded', x.d.lines.slice(-6).join(''));
    assert.match(x.heard(), /invalid_argument/, command);
  }
  assert.deepEqual([x.uses(), x.d.mac.vault.releases.asked], [[], []]);
  assert.deepEqual(x.d.rows("SELECT 1 FROM cards WHERE kind = 'approval'"), []);
});

test('canary.off: with the switch off no bot hears of the tool', async (t) => {
  const x = await useLab(t, [says('Hello.')], { isOpen: false });
  const run = (await x.d.phone.send(await x.d.thread(), 'Hello.'))['runId'] as string;
  await x.d.settled(run);
  assert.doesNotMatch(JSON.stringify(x.d.script.seen), /Passwords, keys and other secrets/);
});

test('place.exact: where a secret may stand in a request, and where not', () => {
  const url = `${ORIGIN}/v1/x`;
  const refused = [
    { url: 'http://api.example.com/x', header: 'X-Key' },
    { url: 'https://user:pass@api.example.com/x', header: 'X-Key' },
    { url: 'https://api.example.com/x#part', header: 'X-Key' },
    { url: 'https://localhost/x', header: 'X-Key' },
    { url },
    { url, header: 'X-Key', into: 'key', method: 'POST' as const, json: {} },
    { url, header: 'Host' },
    { url, header: 'Content-Length' },
    { url, header: 'X-Key: a\r\nEvil' },
    { url, header: 'Authorization', scheme: 'Basic' },
    { url, into: 'key' },
    { url, into: 'key” gets nothing. “x', method: 'POST' as const, json: {} },
    { url, into: 'key', method: 'POST' as const },
    { url, into: 'key', method: 'POST' as const, json: { key: 'x' } },
    { url, into: 'key', method: 'POST' as const, json: {}, form: {} },
  ];
  for (const args of refused)
    assert.throws(() => planRequest(args), { code: 'invalid_argument' }, JSON.stringify(args));
  const plan = planRequest({ url, method: 'POST', into: 'key', form: { act: 'go' } });
  assert.deepEqual(plan.place, { kind: 'service', origin: ORIGIN, field: 'key' });
  assert.match(
    requestText(plan, '[vault: Robot]'),
    /“key” gets \[vault: Robot\]\nAs a form, with:\n[^]*"act": "go"/,
  );
});
