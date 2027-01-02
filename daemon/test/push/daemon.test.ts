import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { HealthAnswer, SetupAnswer } from '@xinu/proto';
import { Installation, begin } from '../isolation/support/installation.ts';
import { factsOf, fakeTool } from '../support/tool-start.ts';
import { FakePush, PUSH_SECRET, PhoneBox } from '../support/fake-push.ts';
import { until } from '../support/scripted-client.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { catches, says } from '../vault/catch-lab.ts';

test('the started daemon tells a closed phone of an approval and of the answer, and takes the first away', async (t) => {
  const post = fakeTool(
    'post',
    { send: { effect: 'external_effect' } },
    {
      facts: () =>
        Promise.resolve(
          factsOf({ target: { to: 'the board' }, payload: new TextEncoder().encode('At noon') }),
        ),
    },
  );
  const turns: Turn[] = [
    { events: [{ tool_call: { name: 'post', args: { op: 'send', text: 'hi' } } }, { stop: 'tool_calls' }] },
    { events: [{ text: 'It is sent.' }, { stop: 'end' }] },
  ];
  const apple = await new FakePush().open(t);
  const d = await wholeDaemon(t, turns, {
    ...{ tools: [post], apple: apple.options },
    secrets: { 'push.apns': PUSH_SECRET },
  });
  const box = new PhoneBox();
  const setup = async (): Promise<string> =>
    ((await d.phone.call('GET', '/setup')) as unknown as SetupAnswer).rows
      .map((r) => `${r.name} ${r.state}`)
      .join(', ');
  // The other one that can approve is the one that signed the limits.
  const rest =
    'second_device done, access next, permissions done, host_ready later, backup later, accounts later, voices later';
  assert.equal(await setup(), `host done, pair done, limits done, model_key done, ask next, ${rest}`);
  await d.phone.change('POST', '/push/register', {
    ...{ kind: 'alert', token: 'the-phone', environment: 'production', topic: 'bot.xinu.test' },
    pushKey: box.pushKey,
  });
  const opened = () => Promise.all(apple.got.map((p) => box.open(d.phone.id, p.payload)));

  assert.equal(await d.ask(await d.thread(), 'Tell them.'), 'needs_owner', d.lines.slice(-8).join(''));
  await until(() => apple.alerts.length === 1);
  const [asks] = await opened();
  const [card] = d.rows("SELECT id, action_id FROM cards WHERE kind = 'approval'");
  assert.deepEqual(
    [asks?.kind, asks?.cardId, asks?.actionId, asks?.badge],
    [...['approval', card?.['id'], card?.['action_id'], 1]],
  );
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  await until(() => apple.alerts.length === 2 && apple.quiet.length === 1);
  const said = await opened();
  assert.deepEqual(
    said.filter((s) => s.kind === 'answer').map((s) => s.body),
    ['It is sent.'],
  );
  assert.deepEqual(said.find((s) => s.kind === 'withdraw')?.ids, [card?.['id']]);
  assert.equal(await setup(), `host done, pair done, limits done, model_key done, ask done, ${rest}`);

  const usage = await d.phone.call('GET', '/usage');
  assert.deepEqual(usage['askedMost'], { ruleId: 'mode.ask', count: 1, bot: 'primary', words: 'post, send' });
  // In a thread that only another device sees, it is not counted for this one.
  d.store.tx((tx) => tx.prepare("UPDATE threads SET private_to = 'dev_other'").run([]));
  assert.equal((await d.phone.call('GET', '/usage'))['askedMost'], undefined);
  const { items } = (await d.phone.call('GET', '/policy')) as unknown as { items: { words: string }[] };
  assert.ok(items.some((i) => i.words === 'In a day, all together: at most $100.00'));
});

test('a daemon that is killed in the middle of an answer tells the phone of it once, after it came back', async (t) => {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'xp-')));
  mkdirSync(join(parent, 'shared'));
  const i = new Installation(t, parent, 'A');
  t.after(async () => {
    await i.kill();
    rmSync(parent, { recursive: true, force: true });
  });
  await i.prepare();
  await begin(i);
  const thread = await i.thread('Cut short');
  i.phone.drop();
  i.model.script.add({ events: [{ text: 'half' }, { stall_ms: 1000 }, { text: 'whole' }, { stop: 'end' }] });
  const before = i.model.server.calls().length;
  await i.phone.send(thread, 'Say something long.');
  await until(() => i.model.server.calls().length > before);
  await i.kill();
  i.model.script.add({ events: [{ text: 'Here it is again.' }, { stop: 'end' }] });
  await i.start();
  await until(() => i.apple.alerts.length > 0);
  await i.stop();
  await i.start();
  await i.phone.sync();
  const said = await Promise.all(i.apple.alerts.map((p) => i.box.open(i.phone.id, p.payload)));
  assert.deepEqual(
    said.map((s) => [s.kind, s.body]),
    [['answer', 'Here it is again.']],
  );
});

test('a daemon that starts while paused begins with the notices at once, and not at the end of its first minute', async (t) => {
  const d = await wholeDaemon(t, []);
  await d.phone.change('POST', '/pause');
  const daemon = await d.asProcess();
  const from = performance.now();
  await daemon.logged('module.ready', { module: 'push' });
  assert.ok(performance.now() - from < 15_000, 'the trial of a new build waits for this');
  const { components } = (await d.phone.call('GET', '/health')) as unknown as HealthAnswer;
  assert.deepEqual(
    components.filter((c) => /gateway|push$/.test(c.component)).map((c) => c.state),
    ['ready', 'ready'],
  );
});

test('the key of a vendor that the phone hands over makes one sign-in, and a new key makes it whole again', async (t) => {
  const d = await wholeDaemon(t, []);
  const signIns = async (): Promise<string[]> => {
    const { profiles } = (await d.phone.call('GET', '/models/usage')) as unknown as {
      profiles: { provider: string; label: string; state: string }[];
    };
    return profiles.filter((p) => p.provider !== 'fake').map((p) => `${p.provider} ${p.label} ${p.state}`);
  };
  const give = (name: string): Promise<unknown> =>
    d.phone.change('POST', `/secrets/${name}`, { value: 'a-key-of-the-test' });
  assert.deepEqual(await signIns(), []);
  await give('provider.anthropic');
  assert.deepEqual(await signIns(), ['anthropic Claude key ok']);
  // From here on the vendor is the one on this machine, as another key is tried there before it takes the place of the first.
  d.store.tx((tx) =>
    tx
      .prepare(
        `UPDATE accounts SET state = 'needs_sign_in', config = json_set(config, '$.provider.baseUrl', ?)
         WHERE label = 'Claude key'`,
      )
      .run([d.server.baseUrl('anthropic')]),
  );
  await give('provider.anthropic');
  // One whose address nobody said cannot be asked, so its key alone makes nothing.
  await give('provider.somewhere-else');
  assert.deepEqual(await signIns(), ['anthropic Claude key ok']);
  assert.ok(!d.lines.join('').includes('a-key-of-the-test'));

  // What waits for the owner's signature is told in plain words too, and an address that is no company's stands in it.
  const called = `${new URL(d.server.baseUrl('anthropic')).host} (you call it Anthropic)`;
  const item = { kind: 'provider_entry', key: 'personal/anthropic' };
  const value = { slug: 'anthropic', kind: 'model', dataClasses: ['public', 'personal'], trains: 'no' };
  const models = [{ model: 'some-model', role: 'primary' }];
  await d.phone.change('POST', '/policy/pending', { items: [{ ...item, value: { ...value, models } }] });
  const { pending } = (await d.phone.call('GET', '/policy')) as unknown as { pending: { words: string[] }[] };
  assert.deepEqual(
    pending.map((p) => p.words),
    [
      [
        `${called} may answer in Personal, with Some Model. You confirm that ${called} does not train on what you send.`,
      ],
    ],
  );
});

test('the started daemon takes a notice away whose words went into the vault later, and leaves the others', async (t) => {
  const value = 'Heron#Lamp';
  const turns = [
    ...[says(`Good, ${value} it is.`), says('At noon.')],
    ...[catches(value), says('I put it into the vault.')],
  ];
  const apple = await new FakePush().open(t);
  const d = await wholeDaemon(t, turns, {
    apple: apple.options,
    secrets: { 'push.apns': PUSH_SECRET },
  });
  const box = new PhoneBox();
  await d.phone.change('POST', '/push/register', {
    ...{ kind: 'alert', token: 'the-phone', environment: 'production', topic: 'bot.xinu.test' },
    pushKey: box.pushKey,
  });
  const [told, other, third] = [await d.thread(), await d.thread(), await d.thread()];
  const said = `at the club they know me as ${value}`;
  for (const [i, [thread, text]] of (
    [
      [told, said],
      [other, 'when do they come?'],
      [third, said],
    ] as const
  ).entries()) {
    assert.equal(await d.ask(thread, text), 'succeeded', d.lines.slice(-8).join(''));
    await until(() => apple.alerts.length === i + 1);
  }
  await until(() => apple.quiet.length > 0);
  const all = await Promise.all(apple.got.map((p) => box.open(d.phone.id, p.payload)));
  assert.match(all[0]?.body ?? '', /Heron#Lamp/);
  assert.deepEqual(
    all.filter((m) => m.kind === 'withdraw').map((m) => m.ids),
    [[told]],
  );
});
