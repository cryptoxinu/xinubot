import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject, ModelDoorsAnswer, ModelSignIn } from '@xinu/proto';
import { claudePlanModule } from '../../../src/runtime/claude-plan/module.ts';
import {
  GOOD_CODE,
  ODD_CODE,
  PAGE,
  PLATFORM,
  askedOf,
  fromRegistry,
  pinnedClaude,
} from '../../support/claude-program.ts';
import { until } from '../../support/engine-start.ts';
import type { ScriptedDevice } from '../../support/scripted-client.ts';
import { letIn } from '../../support/strangers.ts';
import { type WholeDaemon, wholeDaemon } from '../../support/whole-daemon.ts';

const stepOf = async (by: ScriptedDevice): Promise<unknown> => {
  const { programs } = await by.call('GET', '/runtime/status');
  return (programs as JsonObject[]).find((p) => p['runtime'] === 'claude')?.['step'];
};
const act = async (d: WholeDaemon, id: string, what: string, code?: string): Promise<ModelSignIn> => {
  const body = { act: what, ...(code === undefined ? {} : { code }) };
  return (await d.phone.change('POST', `/models/sign-ins/${id}`, body))['signIn'] as unknown as ModelSignIn;
};
const signInsOf = async (d: WholeDaemon): Promise<ModelSignIn[]> =>
  ((await d.phone.call('GET', '/models/doors')) as unknown as ModelDoorsAnswer).signIns;

test('runtime.setup: from the phone alone the program is put in place, somebody signs in and out, and an update of its pin keeps the plan', async (t) => {
  let pins = await pinnedClaude(t);
  let fetched = 0;
  const fetchTarball = (url: string): Promise<Uint8Array> => {
    fetched += 1;
    return fromRegistry(url);
  };
  const swap: NonNullable<Parameters<typeof wholeDaemon>[2]>['swap'] = (m, root) =>
    m.name === 'claude-plan'
      ? claudePlanModule({ dataDir: root, platform: PLATFORM, pins, fetchTarball })
      : m;
  let d = await wholeDaemon(t, [], { swap });
  assert.equal(await stepOf(d.phone), 'not_installed');
  assert.equal(fetched, 0, 'nobody has asked for it');
  await assert.rejects(d.phone.call('POST', '/runtime/install/gemini'), { code: 'not_found' });

  // One tap: the program that is missing is put in place on the way to the page.
  const opened = await d.phone.change('POST', '/models/doors/claude-plan', {});
  const { id, state } = opened['signIn'] as unknown as ModelSignIn;
  assert.equal(state, 'signed_out');
  let now = await act(d, id, 'start');
  for (let i = 0; i < 100 && now.state === 'getting_ready'; i++)
    now = (await signInsOf(d)).find((s) => s.id === id) ?? assert.fail('it is gone');
  assert.deepEqual([now.state, now.verificationUrl, now.takesCode], ['waiting', PAGE, true]);
  assert.equal(await stepOf(d.phone), 'ready');
  assert.equal(fetched, 3);

  await assert.rejects(act(d, id, 'code'), { code: 'invalid_argument' });
  await assert.rejects(act(d, id, 'code', 'half-a-code'), { code: 'invalid_argument' });
  now = await act(d, id, 'code', ODD_CODE);
  assert.deepEqual(
    [now.state, now.text],
    ['waiting', 'That code did not fit. Copy all of it from the page once more'],
  );
  // A talk has asked for this sign-in, and another one for the account of something else.
  const threadId = await d.thread();
  const labels = { spaces: [], private: false, untrusted: false, privateSources: [] };
  const cards = d.store.tx((x) =>
    [id, 'acc_00000000000000000000000009'].map((accountId) =>
      x.putCard({
        kind: 'sign_in',
        threadId,
        createdBy: 'engine',
        labels,
        body: { accountId, reason: 'gone' },
      }),
    ),
  );
  now = await act(d, id, 'code', GOOD_CODE);
  assert.deepEqual(
    cards.map((card) => d.rows('SELECT state FROM cards WHERE id = ?', card)[0]?.['state']),
    ['superseded', 'open'],
    'nobody is asked any more, before anything has answered',
  );
  assert.deepEqual([now.state, now.text, now.email], ['works', 'Signed in', 'o…@example.test']);
  assert.ok((now.models ?? 0) > 0, 'its models stand in the dated list');
  for (const secret of [GOOD_CODE, ODD_CODE]) assert.equal(d.lines.join('').includes(secret), false);

  // The next version of Xinu Bot pins another one. Whoever has a plan is not asked to install anything.
  await d.stop();
  pins = { ...pins, version: '1.0.1' };
  d = await wholeDaemon(t, [], { root: d.root, swap });
  assert.notEqual(await stepOf(d.phone), 'not_installed');
  let step = await stepOf(d.phone);
  for (let i = 0; i < 100 && step === 'installing'; i++) step = await stepOf(d.phone);
  assert.equal(step, 'ready');
  assert.equal(fetched, 6);
  assert.equal((await signInsOf(d)).find((s) => s.id === id)?.state, 'works');

  const root = join(d.root, 'claude', 'logins');
  assert.equal((await act(d, id, 'sign_out')).state, 'signed_out');
  assert.equal(askedOf(root).at(-1), `auth logout ${id}`);
  assert.equal(existsSync(join(root, id)), false);

  // Who has signed out, or gave up at the page, has ordered nothing: the next pins are fetched for nobody.
  const update = async (version: string): Promise<void> => {
    await d.stop();
    pins = { ...pins, version };
    d = await wholeDaemon(t, [], { root: d.root, swap });
    await d.host.need('claude-plan');
  };
  const atThePage = async (): Promise<string> => {
    let { state: s } = await act(d, id, 'start');
    for (let i = 0; i < 100 && s === 'getting_ready'; i++)
      s = (await signInsOf(d)).find((x) => x.id === id)?.state ?? assert.fail('it is gone');
    return s;
  };
  await update('1.0.2');
  assert.deepEqual([await stepOf(d.phone), fetched], ['not_installed', 6]);
  assert.equal(await atThePage(), 'waiting');
  assert.equal(fetched, 9);
  await act(d, id, 'cancel');
  await update('1.0.3');
  assert.deepEqual([await stepOf(d.phone), fetched], ['not_installed', 9]);

  // Taken away while its page is open, nothing of it goes on.
  assert.equal(await atThePage(), 'waiting');
  await d.phone.change('DELETE', `/models/sign-ins/${id}`, {});
  await until('its folder is gone', () => !existsSync(join(root, id)));
  assert.deepEqual(
    (await signInsOf(d)).filter((s) => s.paid === 'plan'),
    [],
  );
});

test('runtime.stranger: a device that may not be the owner’s installs nothing and signs nobody in', async (t) => {
  const pins = await pinnedClaude(t);
  const d = await wholeDaemon(t, [], {
    swap: (m, root) =>
      m.name === 'claude-plan'
        ? claudePlanModule({ dataDir: root, platform: PLATFORM, pins, fetchTarball: fromRegistry })
        : m,
  });
  const mac = await letIn(d, d.phone);
  await assert.rejects(mac.call('POST', '/runtime/install/claude'), { code: 'policy_blocked' });
  await assert.rejects(mac.change('POST', '/models/doors/claude-plan', {}), { code: 'policy_blocked' });
  assert.equal(await stepOf(d.phone), 'not_installed');
});
